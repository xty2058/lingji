import sharp from 'sharp';
import { setTimeout as delay } from 'node:timers/promises';
import { KlingImage, createModels, download, post } from '../detail/models.ts';
import { ModelFormatError, ModelHttpError, ModelRefusalError } from '../detail/errors.ts';
import { MockVideo } from '../video/provider.ts';
import { browser, edits, type Run, type Tool, type Score } from './types.ts';
import { draftPrompt, upscalePrompt, imagePrompt, scorePrompt, backgroundPrompt, tryOnPrompt } from './prompts.ts';
import { demo } from './demo.ts';

import { deleteObject, MediaUploadError } from '../media/oss.ts';
import { mediaConfigured, type PublicMedia } from './public-media.ts';
const models = createModels(false);
const editKey = () => process.env.IMAGE_EDIT_API_KEY || process.env.ASR_API_KEY;
const editBase = () =>
  (process.env.IMAGE_EDIT_BASE_URL || 'https://dashscope.aliyuncs.com').replace(/\/+$/, '');
const klingBase = () => (process.env.IMAGE_BASE_URL || 'https://api-beijing.klingai.com').replace(/\/+$/, '');
const imageTryOn = () => !/^kling-v/.test(process.env.IMAGE_MODEL || 'kling-4.0');
export function tryOnRoute(): 'solution' | 'image' { return mediaConfigured() ? 'solution' : 'image'; }
export function configured(tool: Tool) {
  // 服饰上身：配了公网图片地址就走专用试穿接口，否则用 Kling Image 4.0 双参考图出图（旧版 Image 3.0/2.1 只能带 1 张参考图，不行）
  if (tool === 'try-on') return process.env.IMAGE_API_STYLE === 'kling' && !!process.env.IMAGE_API_KEY && (mediaConfigured() || imageTryOn());
  if (browser.has(tool)) return true;
  if (tool === 'image-test') return !!process.env.TEXT_API_KEY;
  if (edits.has(tool)) return !!editKey();
  if (['pose-variation', 'garment-detail', 'change-background'].includes(tool) && process.env.IMAGE_API_STYLE !== 'kling')
    return !!(process.env.IMAGE_MODEL && process.env.IMAGE_BASE_URL && process.env.IMAGE_API_KEY);
  return process.env.IMAGE_API_STYLE === 'kling' && !!process.env.IMAGE_API_KEY;
}
interface Context {
  run: Run;
  job: Run['jobs'][number];
  images: Buffer[];
  resume: boolean;
  media?: Pick<PublicMedia, 'publishMedia'>;
  save(): void;
}
type Product = { data: Buffer; video?: boolean } | { result: Score };
type Adapter = (ctx: Context) => Promise<Product>;
function refused(code: unknown, msg?: string) {
  const translated: Record<string, string> = {
    DataInspectionFailed: '图片或描述未通过内容审核',
    IPInfringementSuspect: '素材疑似侵权',
  };
  return new ModelRefusalError(translated[String(code)] || msg || '供应商拒绝处理');
}
async function jsonRequest(url: string, key: string, body?: unknown) {
  const res = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: 'Bearer ' + key,
      ...(body ? { 'Content-Type': 'application/json', 'X-DashScope-Async': 'enable' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60_000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status < 500 && ['DataInspectionFailed', 'IPInfringementSuspect'].includes(data?.code))
      throw refused(data.code);
    throw new ModelHttpError(res.status, data?.code, data?.message);
  }
  if (!data) throw new ModelFormatError('响应格式错误');
  return data;
}
function editBody({ run, images }: Context) {
  const base_image_url = `data:${run.inputs[0].mime};base64,${images[0].toString('base64')}`;
  const p = run.params;
  const expand = run.tool === 'expand';
  const scales = Object.fromEntries(['top', 'bottom', 'left', 'right'].map((k) => [k + '_scale', p[k]]));
  return {
    model: 'wanx2.1-imageedit',
    input: {
      base_image_url,
      function: expand ? 'expand' : 'remove_watermark',
      prompt: expand ? p.prompt || '延展画面，保持原有风格' : '去除图像中的文字',
    },
    parameters: { n: 1, ...(expand ? scales : {}) },
  };
}
async function asyncMedia(ctx: Context): Promise<Product> {
  const { run, job, images, resume, save } = ctx;
  const video = run.tool === 'image-to-video';
  const kling = video || run.tool === 'try-on';
  const base = kling ? klingBase() : editBase();
  const key = kling ? process.env.IMAGE_API_KEY! : editKey()!;
  const path = kling
    ? video
      ? '/v1/videos/image2video'
      : '/solutions/virtual_try_on'
    : '/api/v1/services/aigc/image2image/image-synthesis';
  const releases = new Map<string, () => Promise<boolean>>();
  async function release() {
    if (!job.ossKeys?.length) return;
    await Promise.all(job.ossKeys.map(key => releases.get(key)?.() ?? deleteObject(key)));
    delete job.ossKeys;
    save();
  }
  async function publishInputs() {
    const contents = [];
    try {
      for (const i of [1, 0]) {
        const media = await ctx.media!.publishMedia(images[i], run.inputs[i].mime === 'image/bmp' ? 'image/png' : run.inputs[i].mime);
        if (media.key && media.release) {
          (job.ossKeys ??= []).push(media.key);
          releases.set(media.key, media.release);
          save();
        }
        contents.push({type: i ? 'product_image' : 'person_image', url: media.url});
      }
    } catch (err) {
      await release();
      throw err instanceof MediaUploadError ? err : new MediaUploadError('试穿图片发布失败');
    }
    return contents;
  }
  if (!resume) {
    let created;
    if (kling) {
      const body = video
        ? {
            model_name: process.env.I2V_MODEL || 'kling-v2-6',
            image: images[0].toString('base64'),
            external_task_id: job.requestId,
            prompt: run.params.prompt ?? '',
            duration: String(run.params.duration),
          }
        : {
            contents: await publishInputs(),
            settings: Object.fromEntries(['keep_face','keep_pose','keep_background'].map(k => [k,run.params[k] ?? true])),
            options: {external_task_id: job.requestId, watermark: {enabled:false}},
          };
      created = await post(
        base + path,
        key,
        JSON.stringify(body),
        60_000,
      ).catch(async err => {
        if (!video && err instanceof ModelHttpError) {
          if (err.status >= 400 && err.status < 500) await release();
          throw new ModelHttpError(err.status);
        }
        throw err;
      });
      if (created?.code !== undefined && Number(created.code) !== 0) {
        await release();
        throw refused(created.code, video ? created.message : undefined);
      }
    } else {
      created = await jsonRequest(base + path, key, editBody(ctx));
      if (created.code) throw refused(created.code, created.message);
    }
    job.taskId = kling ? created?.data?.task_id : created?.output?.task_id;
    if (!job.taskId) throw new ModelFormatError('供应商未返回任务号');
    save();
  }
  const id = encodeURIComponent(job.taskId || job.requestId);
  const tryOn = run.tool === 'try-on';
  const url = tryOn ? base + '/solutions?' + (job.taskId ? 'task_ids=' : 'external_task_ids=') + id : base + (kling ? path + '/' : '/api/v1/tasks/') + id;
  const deadline = Date.now() + 15 * 60_000;
  let failures = 0;
  do {
    let out;
    try {
      const response = await jsonRequest(url, key);
      out = kling ? response.data : response.output;
      if (tryOn && Array.isArray(out)) out = out[0];
      if (!(tryOn ? out?.status : out?.task_status)) throw new ModelFormatError('查询响应缺少任务状态');
      failures = 0;
    } catch (error) {
      if (Date.now() >= deadline) break;
      if (++failures >= 4) throw tryOn && error instanceof ModelHttpError ? new ModelHttpError(error.status) : error;
      await delay(2000);
      continue;
    }
    const status = String(tryOn ? out.status : out.task_status).toUpperCase();
    if (status === 'SUCCEEDED' || status === 'SUCCEED') {
      await release();
      if (tryOn && Array.isArray(out.billing)) {
        job.billedUnits = out.billing.filter((b:any) => b?.charge_type === 'unit').reduce((sum:number,b:any) => sum + (Number(b.amount) || 0), 0);
        save();
      }
      const items = tryOn ? out.outputs?.filter((o:any) => o?.type === 'image') : kling ? (video ? out.task_result?.videos : out.task_result?.images) : out.results;
      const item = items?.find((i: any) => typeof i?.url === 'string' && i.url.trim());
      if (item) return { data: await download(item.url), video };
      throw new LostResultError('上游已无法取回这次结果');
    }
    if (!kling && status === 'UNKNOWN') throw new LostResultError('上游已无法取回这次结果');
    if (['FAILED', 'CANCELED', 'CANCELLED'].includes(status)) {
      await release();
      throw refused(out.code, tryOn ? undefined : out.message || out.task_status_msg);
    }
    if (!['PENDING', 'RUNNING', 'SUBMITTED', 'PROCESSING'].includes(status)) throw new Error('任务状态未知');
    await delay(2000);
  } while (Date.now() < deadline);
  throw new PollTimeoutError('等待超时，点继续可再次查询，不会重复提交');
}
async function variation({ run, job, images, resume, save }: Context): Promise<Product> {
  if (resume) {
    const recovered = await models.image.recover?.(job.requestId, 60_000, job.taskId);
    if (recovered?.state === 'succeeded') return { data: recovered.data };
    if (recovered?.state === 'not_found' && job.taskId) throw new LostResultError('上游已无法取回这次结果');
    if (recovered?.state === 'failed' || recovered?.state === 'not_found')
      throw refused('', recovered.state === 'failed' ? recovered.message : '查无此任务');
    throw new Error('尚未查到结果');
  }
  return {
    data: await models.image.generate({
      prompt: run.tool === 'try-on' ? tryOnPrompt(run.params) : run.tool === 'change-background' ? backgroundPrompt(String(run.params.prompt ?? '')) : imagePrompt(run.tool === 'pose-variation', job.label),
      references: await Promise.all(images.map((image) => sharp(image).png().toBuffer())),
      size: run.tool === 'try-on' ? await sizeOf(images[0]) : '1024x1024',
      requestId: job.requestId,
      onAccepted(taskId) {
        job.taskId = taskId;
        save();
      },
      timeoutMs: 600_000,
    }),
  };
}
/** 按模特图的宽高选出图尺寸，让试穿结果和原图同一画幅。 */
async function sizeOf(image: Buffer) {
  const m = await sharp(image).metadata();
  return m.width && m.height ? `${m.width}x${m.height}` : '1024x1024';
}
const texts = (v: unknown) => Array.isArray(v) && v.every((s) => typeof s === 'string');
async function imageTest({ run, images }: Context): Promise<Product> {
  let raw = '';
  try {
    const data = await models.text.structured({
      onRaw: value => { raw = value.slice(0,2000); },
      task: 'image_test',
      system: scorePrompt,
      input: run.params,
      images: await Promise.all(images.map((i) => sharp(i).png().toBuffer())),
      timeoutMs: 90_000,
    });
    return { result: normalizeScore(data, images.length) };
  } catch (error) {
    if (error instanceof ModelFormatError) console.warn('[bff] 测图结果无效',run.id,raw);
    throw error;
  }
}
export function normalizeScore(value: unknown, count: number): Score {
  const data = value as Score;
  if (Array.isArray(data?.items)) {
    data.items = data.items.slice(0,count);
    const oneBased = data.items.length > 0 && data.items.every(i => Number.isInteger(i?.index) && i.index >= 1 && i.index <= count);
    for (const item of data.items) {
      if (!item || typeof item !== 'object') continue;
      if (oneBased) item.index--;
      if (typeof item.score === 'string' && String(item.score).trim()) item.score = Number(item.score);
    }
    if (oneBased && Number.isInteger(data.recommended)) data.recommended = (data.recommended as number) - 1;
    if (data.recommended === undefined && data.items.length && data.items.every(i => i && Number.isFinite(i.score)))
      data.recommended = data.items.reduce((best,item) => item.score > best.score ? item : best).index;
  }
  // 模型认为没有一张合适（例如图片与商品不符）时会给 null：这是有效结论，照常展示总结
  const noPick = data?.recommended === null;
  if (
    !data ||
    (!noPick && (!Number.isInteger(data.recommended) || data.recommended! < 0 || data.recommended! >= count)) ||
    typeof data.summary !== 'string' ||
    !Array.isArray(data.items) ||
    data.items.length !== count ||
    new Set(data.items.map((i) => i?.index)).size !== count ||
    data.items.some(
      (i) =>
        !i ||
        !Number.isInteger(i.index) ||
        i.index < 0 ||
        i.index >= count ||
        !Number.isFinite(i.score) ||
        i.score < 0 ||
        i.score > 100 ||
        !texts(i.strengths) ||
        !texts(i.issues),
    )
  )
    throw new ModelFormatError('测图结果无效');
  return data;
}
const materialImage = new KlingImage(true);
async function klingMaterial({run, job, images, save, resume}: Context): Promise<Product> {
  const onBilling = (units:number) => {job.billedUnits = units; save();};
  if (resume) {
    const found = await materialImage.recover(job.requestId, 60_000, job.taskId, onBilling);
    if (found.state === 'succeeded') return {data:found.data};
    if (found.state === 'not_found' && job.taskId) throw new LostResultError('上游已无法取回这次结果');
    if (found.state === 'failed' || found.state === 'not_found') throw refused('', found.state === 'failed' ? found.message : '查无此任务');
    throw new PollTimeoutError('尚未查到结果');
  }
  const draft = run.tool === 'detail-draft';
  return {data:await materialImage.generate({
    prompt:draft ? draftPrompt(run.params) : upscalePrompt, references:images,
    referenceIds:draft ? images.map((_,i)=>i ? 'product'+(i+1) : 'product') : ['src'],
    resolution:String(run.params.resolution ?? (draft ? '1k' : '2k')), aspectRatio:'auto',
    longImageLength:draft ? String(run.params.length ?? 'short') : undefined,
    size:'', requestId:job.requestId, timeoutMs:900_000, onBilling,
    onAccepted(id){job.taskId=id;save();}
  })};
}
const adapters: Partial<Record<Tool, Adapter>> = {
  expand: asyncMedia,
  upscale: klingMaterial,
  'detail-draft': klingMaterial,
  'remove-watermark': asyncMedia,
  'change-background': variation,
  'try-on': (ctx) => {
    // 这次改动之前提交的试穿任务没有记录路线，它们走的都是专用接口：继续查询时沿用
    if (!ctx.run.route) { ctx.run.route = ctx.resume ? 'solution' : tryOnRoute(); ctx.save(); }
    return ctx.run.route === 'solution' ? asyncMedia(ctx) : variation(ctx);
  },
  'image-to-video': asyncMedia,
  'pose-variation': variation,
  'garment-detail': variation,
  'image-test': imageTest,
};
export async function processJob(ctx: Context): Promise<Product> {
  if (!ctx.run.mock) return adapters[ctx.run.tool]!(ctx);
  if (ctx.run.tool === 'image-to-video') {
    const v = await new MockVideo().query({ requestId: ctx.job.requestId });
    if (v.state === 'succeeded') return { data: v.data, video: true };
    throw new Error('缺少演示视频');
  }
  if (ctx.run.tool === 'image-test')
    return {
      result: {
        recommended: 0,
        summary: 'AI 预估，非真实投放数据',
        items: ctx.images.map((_, index) => ({
          index,
          score: 89 - index * 3,
          strengths: ['主体清晰'],
          issues: ['可以强化卖点'],
        })),
      },
    };
  return { data: await demo(ctx.run, ctx.images[0], ctx.images) };
}
export async function suggest(image: Buffer, product: string, hints: string, mock: boolean) {
  if (mock) return ['主体醒目', '细节展示', '风格百搭'];
  const data: any = await models.text.structured({
    task: 'selling_points',
    system:
      '依据图片及用户提供的事实给出 2–4 条卖点，每条不超过 8 个字。返回 JSON 对象，points 为字符串数组。',
    input: { product, hints },
    images: [await sharp(image).png().toBuffer()],
    timeoutMs: 60_000,
  });
  if (
    !texts(data?.points) ||
    data.points.length < 2 ||
    data.points.length > 4 ||
    data.points.some((s: string) => !s.trim() || [...s].length > 8)
  )
    throw new ModelFormatError('卖点格式有误');
  return data.points as string[];
}
export class LostResultError extends Error {}
export class PollTimeoutError extends Error {}
const byRequestId: Partial<Record<Tool, boolean>> = {
  expand: false, upscale: true, 'detail-draft': true, 'remove-watermark': false, 'change-background': !!models.image.recover,
  'try-on': true, 'image-to-video': false, 'image-test': false,
  'pose-variation': !!models.image.recover, 'garment-detail': !!models.image.recover,
};
export function canQuery(run: Run, job: Run['jobs'][number]) {
  // 升级前的高清修复没有 resolution，历史任务号属于百炼。
  if (run.tool === 'upscale' && !run.params?.resolution) return false;
  return !!(job.started && !job.done && (job.taskId || byRequestId[run.tool]));
}
export function queryable(run: Run) {
  return run.jobs.some(job => canQuery(run, job));
}
