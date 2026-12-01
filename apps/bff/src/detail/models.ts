// 模型接入层：流程只依赖这里的两个接口，换供应商只改这个文件。
// 目前实现的是 OpenAI 兼容格式（多数供应商和中转都支持）。
//
// 重要约定：付费请求只发一次，这一层绝不自动重试。
// 超时或断连后上游可能已经生成并计费，是否重发由上层的请求账本和用户决定。
import sharp from 'sharp';
import { ResultDownloadError, ModelFormatError, ModelHttpError, ModelRefusalError, NotConfiguredError } from './errors.ts';

export type TextTask = 'draft_copy' | 'draft_check' | 'draft_transcribe' | 'draft_review' | 'plan' | 'direction' | 'image_review' | 'set_review' | 'clip_find' | 'inspiration' | 'image_test' | 'selling_points' | 'clip_terms';

export interface TextModel {
  /** 让模型按要求返回一个 JSON 对象。images 为要一起看的图片。 */
  structured(req: { temperature?: number; onRaw?: (raw:string) => void; task: TextTask; system: string; input: unknown; images?: Buffer[]; timeoutMs: number }): Promise<unknown>;
}

/** 凭请求编号向上游查到的结果。 */
export type Recovered =
  | { state: 'succeeded'; data: Buffer }
  | { state: 'failed'; message: string }   // 上游任务失败（例如内容审核），没有产出
  | { state: 'not_found' }                 // 上游没有这个任务：当初的请求没有送达，重发不会重复计费
  | { state: 'unknown' };                  // 还查不出结果

export interface ImageModel {
  /**
   * 生成一张图。references 为参考图（商品原图等）。
   * requestId 是这次请求的唯一编号；支持的供应商会把它带给上游，之后可以凭它查询结果。
   */
  generate(req: { prompt: string; references: Buffer[]; size: string; timeoutMs: number; requestId: string; resolution?: string; aspectRatio?: string; referenceIds?: string[]; longImageLength?: string; onBilling?(units:number):void; onAccepted?(taskId: string): void }): Promise<Buffer>;
  /** 可选：凭编号查询一次之前发出、但结果不明的请求。只查询，不会产生新的计费。 */
  recover?(requestId: string, timeoutMs: number, taskId?: string, onBilling?: (units:number)=>void): Promise<Recovered>;
}

export interface Models { text: TextModel; image: ImageModel; mock: boolean }

interface Endpoint { baseUrl: string; apiKey: string; model: string }

// 文本与看图模型默认用 DeepSeek：只填 TEXT_API_KEY 就能用。
// deepseek-flash 支持图片输入，见 https://api-docs.deepseek.com/zh-cn/guides/vision
const DEFAULTS: Record<string, string | undefined> = { TEXT_BASE_URL: 'https://api.deepseek.com', TEXT_MODEL: 'deepseek-flash' };

function endpoint(prefix: 'TEXT' | 'IMAGE', label: string): Endpoint {
  const read = (name: string) => process.env[name] || DEFAULTS[name];
  const baseUrl = read(`${prefix}_BASE_URL`);
  const apiKey = process.env[`${prefix}_API_KEY`];
  const model = read(`${prefix}_MODEL`);
  if (!baseUrl || !apiKey || !model) throw new NotConfiguredError(label);
  return { baseUrl: baseUrl.replace(/\/+$/, ''), apiKey, model };
}

export async function post(url: string, apiKey: string, body: string | FormData, timeoutMs: number): Promise<any> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, ...(typeof body === 'string' ? { 'Content-Type': 'application/json' } : {}) },
    body,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    // 读出供应商给的业务错误码和说明，方便判断是限流、余额还是权限问题
    const info: any = await res.json().catch(() => null);
    const code = info?.code ?? info?.error?.code;
    const message = info?.message ?? info?.error?.message;
    throw new ModelHttpError(res.status, typeof code === 'number' || typeof code === 'string' ? code : undefined, typeof message === 'string' ? message.slice(0, 160) : undefined);
  }
  try { return await res.json(); } catch { throw new ModelFormatError('模型服务返回的不是 JSON'); }
}

/** 从模型回复里取出 JSON 对象（兼容被 ```json 包起来的情况）。 */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const raw = (fenced ? fenced[1] : text).trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) throw new ModelFormatError('模型没有返回 JSON 对象');
  try { return JSON.parse(raw.slice(start, end + 1)); } catch { throw new ModelFormatError('模型返回的 JSON 无法解析'); }
}

class OpenAiCompatibleText implements TextModel {
  async structured(req: Parameters<TextModel['structured']>[0]): Promise<unknown> {
    const ep = endpoint('TEXT', '文本与看图模型');
    const content: any[] = [{ type: 'text', text: JSON.stringify(req.input) }];
    for (const image of req.images ?? []) {
      const format = (req.task === 'draft_transcribe' || req.task === 'draft_copy') ? (await sharp(image).metadata()).format : 'png';
      content.push({ type:'image_url', image_url:{ url:`data:image/${format};base64,${image.toString('base64')}` } });
    }
    const send = (temperature?: number) => post(`${ep.baseUrl}/chat/completions`, ep.apiKey, JSON.stringify({
      model: ep.model,
      ...(temperature === undefined ? {} : {temperature}),
      messages: [{ role: 'system', content: req.system }, { role: 'user', content }],
      response_format: { type: 'json_object' },
    }), req.timeoutMs);
    const data = await send(req.temperature).catch(error => {
      if (req.temperature === undefined || !(error instanceof ModelHttpError) || error.status !== 400 ||
          !/temperature/i.test([error.providerCode,error.providerMessage].join(' '))) throw error;
      console.warn('文本模型拒绝 temperature 参数，去掉该参数重试一次');
      return send();
    });
    const message = data?.choices?.[0]?.message;
    if (message?.refusal) throw new ModelRefusalError();
    if (data?.choices?.[0]?.finish_reason === 'content_filter') throw new ModelRefusalError();
    req.onRaw?.(typeof message?.content === 'string' ? message.content : JSON.stringify(data));
    if (typeof message?.content !== 'string') throw new ModelFormatError('模型没有返回文本');
    return extractJson(message.content);
  }
}

class OpenAiCompatibleImage implements ImageModel {
  async generate(req: Parameters<ImageModel['generate']>[0]): Promise<Buffer> {
    const ep = endpoint('IMAGE', '图片生成模型');
    let data: any;
    // 传参考图有两种常见做法，由 IMAGE_API_STYLE 选择：
    //   edits（默认）—— OpenAI 的做法：有参考图时走 /images/edits，图片作为表单文件上传
    //   json        —— 火山方舟 Seedream、阿里百炼 Qwen-Image 等的做法：仍走 /images/generations，参考图放在 image 字段里
    // json 这一支是按供应商文档写的，还没有用真实密钥验证过，选定供应商后要实测。
    const style = process.env.IMAGE_API_STYLE === 'json' ? 'json' : 'edits';
    if (req.references.length > 0 && style === 'edits') {
      const form = new FormData();
      form.set('model', ep.model);
      form.set('prompt', req.prompt);
      form.set('size', req.size);
      req.references.forEach((image, i) => form.append('image[]', new Blob([new Uint8Array(image)], { type: 'image/png' }), `reference-${i}.png`));
      data = await post(`${ep.baseUrl}/images/edits`, ep.apiKey, form, req.timeoutMs);
    } else {
      const images = req.references.map((image) => `data:image/png;base64,${image.toString('base64')}`);
      data = await post(`${ep.baseUrl}/images/generations`, ep.apiKey, JSON.stringify({
        model: ep.model, prompt: req.prompt, size: req.size,
        ...(images.length > 0 ? { image: images, watermark: false } : {}),
      }), req.timeoutMs);
    }
    const item = data?.data?.[0];
    if (typeof item?.b64_json === 'string') return Buffer.from(item.b64_json, 'base64');
    if (typeof item?.url === 'string' && /^https:\/\//.test(item.url)) return await download(item.url);
    throw new ModelFormatError('模型没有返回图片');
  }
}

// ---------- 可灵 Kling Image 4.0 ----------
// 文档：https://klingai.com/document-api/api/image/4-0/image-generation
// 可灵是异步的：先建任务，再查询结果。建任务时带上我们自己的请求编号（external_task_id），
// 这样即使建任务的响应丢了，也能凭编号查到任务是否存在、结果如何，不必靠重发去试。

const KLING_RATIOS: Array<[string, number]> = [['1:1', 1], ['3:4', 3 / 4], ['2:3', 2 / 3], ['9:16', 9 / 16], ['4:3', 4 / 3], ['3:2', 3 / 2], ['16:9', 16 / 9]];

/** 把 "1024x1536" 这样的尺寸换成可灵支持的最接近的宽高比。 */
export function klingAspectRatio(size: string): string {
  const [w, h] = size.split('x').map(Number);
  const ratio = w > 0 && h > 0 ? w / h : 1;
  return KLING_RATIOS.reduce((best, item) => (Math.abs(Math.log(item[1] / ratio)) < Math.abs(Math.log(best[1] / ratio)) ? item : best))[0];
}

/**
 * 可灵有两套图片接口，由 IMAGE_MODEL 选择：
 *   kling-4.0（默认）—— Kling Image 4.0，新接口，最多 10 张参考图。需要「旗舰版」资源包。
 *   kling-v3 / kling-v2-1 —— Image 3.0 / 2.1，旧接口，只能带 1 张参考图，提示词最长 2500 字。「进阶版」资源包可用。
 */
interface KlingEndpoint { apiKey: string; model: string; legacy: boolean; baseUrl: string }
interface KlingTask { units?: number; status?: string; url?: string; message?: string; notFound: boolean }

export class KlingImage implements ImageModel {
  private readonly forceV4: boolean;
  constructor(forceV4 = false) { this.forceV4 = forceV4; }
  #endpoint(): KlingEndpoint {
    const apiKey = process.env.IMAGE_API_KEY;
    if (!apiKey) throw new NotConfiguredError('图片生成模型');
    const model = this.forceV4 ? 'kling-4.0' : process.env.IMAGE_MODEL || 'kling-4.0';
    return { apiKey, model, legacy: model !== 'kling-4.0', baseUrl: (process.env.IMAGE_BASE_URL || 'https://api-beijing.klingai.com').replace(/\/+$/, '') };
  }

  async generate(req: Parameters<ImageModel['generate']>[0]): Promise<Buffer> {
    const ep = this.#endpoint();
    const aspect_ratio = req.aspectRatio ?? klingAspectRatio(req.size);
    const resolution = req.resolution || process.env.IMAGE_RESOLUTION || '2k';
    // 参考图直接传 base64，不带 data: 前缀（可灵文档的要求）
    const refs = req.references.map((image) => image.toString('base64'));
    let created: any;
    if (ep.legacy) {
      created = await post(`${ep.baseUrl}/v1/images/generations`, ep.apiKey, JSON.stringify({
        model_name: ep.model, prompt: fitPrompt(req.prompt, 2500), n: 1, resolution, aspect_ratio,
        ...(refs.length > 0 ? { image: refs[0] } : {}),   // 旧接口只收一张：用第一张商品图
        external_task_id: req.requestId, watermark_info: { enabled: false },
      }), 60_000);
    } else {
      const ids = req.referenceIds ?? refs.map((_, i) => `ref${i + 1}`);
      const prompt = !req.referenceIds && ids.length > 0 ? `${req.prompt}\n参考图依次为：${ids.map((id) => `@${id}`).join('、')}。` : req.prompt;
      created = await post(`${ep.baseUrl}/${req.longImageLength ? 'long-image-generation' : 'image-generation'}/kling-4.0`, ep.apiKey, JSON.stringify({
        contents: [{ type: 'prompt', text: prompt }, ...refs.map((url, i) => ({ type: 'refer_image', url, id: ids[i] }))],
        settings: req.longImageLength ? { skill:'ecommerce', length:req.longImageLength, resolution } : req.referenceIds ? { resolution, aspect_ratio } : { result_type: 'single', n: 1, resolution, aspect_ratio },
        options: { external_task_id: req.requestId, ...(!req.referenceIds && {watermark_info: { enabled: false }}) },
      }), 60_000);
    }
    const taskId = created?.data?.id ?? created?.data?.task_id;
    if (created?.code !== 0 || !taskId) throw new ModelFormatError('可灵没有返回任务编号');
    req.onAccepted?.(String(taskId));
    const result = await this.#wait(ep, { taskId: String(taskId) }, req.timeoutMs, req.onBilling);
    if (result.state === 'succeeded') return result.data;
    if (result.state === 'failed') throw new ModelRefusalError(result.message);
    throw Object.assign(new Error('等待可灵出图超时'), { name: 'TimeoutError' });
  }

  async recover(requestId: string, timeoutMs: number, taskId?: string, onBilling?: (units:number)=>void): Promise<Recovered> {
    try { return await this.#wait(this.#endpoint(), taskId ? {taskId} : { externalId: requestId }, timeoutMs, onBilling); }
    catch { return { state: 'unknown' }; }
  }

  /** 查一次任务，把两套接口的返回整理成同一种形状。 */
  async #query(ep: KlingEndpoint, id: { taskId?: string; externalId?: string }): Promise<KlingTask> {
    const url = ep.legacy
      ? `${ep.baseUrl}/v1/images/generations/${encodeURIComponent(id.taskId ?? id.externalId!)}`
      : `${ep.baseUrl}/tasks?${id.taskId ? 'task_ids' : 'external_task_ids'}=${encodeURIComponent(id.taskId ?? id.externalId!)}`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${ep.apiKey}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(30_000) });
    const body: any = await res.json().catch(() => null);
    // 只有可灵明确说"没有这个任务"时才认定请求当初没有送达：
    // 旧接口实测返回业务码 1201、说明为 Task not found；新接口返回成功但列表为空（按文档，未实测）
    const saysNotFound = (body?.code === 1201 || body?.code === 1203) && /not found/i.test(String(body?.message ?? ''));
    if (saysNotFound || (!ep.legacy && body?.code === 0 && Array.isArray(body.data) && body.data.length === 0)) return { notFound: true };
    if (!res.ok || body?.code !== 0) throw new ModelHttpError(res.status, body?.code, typeof body?.message === 'string' ? body.message.slice(0, 160) : undefined);
    const task = Array.isArray(body.data) ? body.data[0] : body.data;
    const image = ep.legacy ? task?.task_result?.images?.[0] : (task?.outputs ?? []).find((o: any) => o?.type === 'image');
    const units = task?.billing?.filter((b:any) => b.charge_type === "unit").reduce((sum:number,b:any) => sum + Number(b.amount),0);
    return { units, status: ep.legacy ? task?.task_status : task?.status, url: image?.url, message: ep.legacy ? task?.task_status_msg : task?.message, notFound: false };
  }

  /** 查询任务直到有结果或超时。查询不计费，可以反复查。 */
  async #wait(ep: KlingEndpoint, id: { taskId?: string; externalId?: string }, timeoutMs: number, onBilling?: (units:number)=>void): Promise<Recovered> {
    const deadline = Date.now() + timeoutMs;
    let errors = 0;
    for (;;) {
      let task: KlingTask;
      try { task = await this.#query(ep, id); errors = 0; } catch (err) {
        // 查询偶尔失败不要紧，多试几次；一直失败就交回上层按"结果不明"处理
        errors += 1;
        if (errors >= 4 || Date.now() > deadline) throw err;
        await sleep(2000);
        continue;
      }
      if (typeof task.units === 'number' && Number.isFinite(task.units)) onBilling?.(task.units);
      if (task.notFound) return { state: 'not_found' };
      if (task.status === 'succeeded' || task.status === 'succeed') {
        if (this.forceV4 && !task.url) throw new ResultDownloadError();
        if (!task.url || !/^https:\/\//.test(task.url)) return { state: 'failed', message: '可灵任务成功但没有返回图片' };
        return { state: 'succeeded', data: await download(task.url) };
      }
      if (task.status === 'failed') return { state: 'failed', message: typeof task.message === 'string' ? task.message.slice(0, 200) : '可灵任务失败' };
      if (Date.now() > deadline) return { state: 'unknown' };
      await sleep(3000);
    }
  }
}

/** 提示词超长时保住结尾（结尾是图上文字的要求，最重要），从中间的画面描述里删。 */
export function fitPrompt(prompt: string, max: number): string {
  if (prompt.length <= max) return prompt;
  const tail = prompt.slice(-Math.min(1200, Math.floor(max * 0.6)));
  return `${prompt.slice(0, max - tail.length - 1)}\n${tail}`;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 下载结果图。这一步只是取回已经生成好的图，不会再次计费，所以可以重试。 */
export async function download(url: string): Promise<Buffer> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new ModelHttpError(res.status);
      return Buffer.from(await res.arrayBuffer());
    } catch {
      if (attempt < 2) await sleep(800 * (attempt + 1));
    }
  }
  throw new ResultDownloadError();
}

// ---------- 演示模式 ----------
// 不调用任何外部服务，用固定的规划和占位图把整条流程跑通，方便在没有模型密钥时检查界面和流程。

const escapeXml = (s: string) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);

class MockText implements TextModel {
  async structured(req: Parameters<TextModel['structured']>[0]): Promise<unknown> {
    await new Promise((r) => setTimeout(r, 600));
    const input = req.input as any;
    if (req.task === 'plan') {
      const answered = input.answers && Object.keys(input.answers).length > 0;
      const titles = ['首图：一眼看懂是什么', '核心卖点', '使用场景', '材质与细节', '规格参数', '购买保障'];
      return {
        productName: input.request?.product || '示例商品', category: '演示类目',
        facts: ['（演示模式）这里会列出从商品图和你的描述里识别到的事实'],
        missingFields: input.allowQuestions && !answered ? [
          { field: 'audience', question: '这款商品主要卖给谁？', suggestions: ['上班族', '学生', '送礼人群'] },
          { field: 'spec', question: '有没有需要写进参数表的规格？', suggestions: ['暂无，按图片展示', '容量 500ml', '尺寸见包装'] },
        ] : [],
        sections: titles.map((title, i) => ({ kind: i === 0 ? 'HERO' : 'DETAIL', title, objective: `（演示）${title}这一屏要解决的购买疑问`, copy: `${title}\n（演示文案）真实运行时由模型根据商品资料撰写` })),
      };
    }
    if (req.task === 'direction') {
      return {
        concept: '（演示）干净明亮的棚拍风格', palette: ['#19abff', '#ffffff', '#1f2329'], typography: '黑体，标题加粗',
        sections: (input.plan.sections as any[]).map((s, i) => ({ sectionIndex: i, prompt: `（演示提示词）${s.title}：商品居中，柔和侧光，浅色背景，留出标题区域。`, textBlocks: String(s.copy).split('\n') })),
      };
    }
    if (req.task === 'clip_find') {
      // 演示：每隔一段挑一个片段，标题取自那一行
      const rows = String(input.transcript ?? '').split('\n').map((r) => r.split('|'));
      const clips = [];
      for (let i = 3; i + 6 < rows.length && clips.length < (input.maxClips ?? 6); i += 11) {
        clips.push({ start_line: Number(rows[i][0]), end_line: Number(rows[i + 6][0]), title: String(rows[i][2]).slice(0, 15), kind: ['卖点', '价格', '演示', '催单'][clips.length % 4], product: '保温杯', reason: '（演示）真实运行时由模型说明理由', score: 90 - clips.length * 7 });
      }
      return { clips };
    }
    if (req.task === 'image_review') return { passed: true, issues: [] };
    return { passed: true, issues: [] };
  }
}

class MockImage implements ImageModel {
  async generate(req: Parameters<ImageModel['generate']>[0]): Promise<Buffer> {
    await new Promise((r) => setTimeout(r, 900));
    const [w, h] = req.size.split('x').map(Number);
    const title = escapeXml(req.prompt.replace(/\s+/g, ' ').slice(0, 22));
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
      <rect width="100%" height="100%" fill="#eaf6ff"/>
      <rect x="40" y="40" width="${w - 80}" height="${h - 80}" rx="32" fill="none" stroke="#19abff" stroke-width="6" stroke-dasharray="24 16"/>
      <text x="50%" y="46%" text-anchor="middle" font-size="64" font-family="PingFang SC, sans-serif" fill="#19abff">演示占位图</text>
      <text x="50%" y="54%" text-anchor="middle" font-size="32" font-family="PingFang SC, sans-serif" fill="#5c6b7a">${title}</text>
    </svg>`;
    return await sharp(Buffer.from(svg)).png().toBuffer();
  }
}

export function createMockText(): TextModel { return new MockText(); }

export function createModels(mock = process.env.DETAIL_MOCK === '1'): Models {
  if (mock) return { text: new MockText(), image: new MockImage(), mock: true };
  const image = process.env.IMAGE_API_STYLE === 'kling' ? new KlingImage() : new OpenAiCompatibleImage();
  return { text: new OpenAiCompatibleText(), image, mock: false };
}
