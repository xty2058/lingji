import { rmSync } from 'node:fs';
import { registry, identify, type VersionRegistry } from '../metrics/registry.ts';
// 商品成片的任务流程：建任务 → 用户确认规格和费用 → 提交 → 轮询 → 下载存盘。
//
// 视频很贵，所以：
// 1. 用户确认之前不调用视频模型。
// 2. 提交只发一次。发出后结果不明（超时、断连）时不重发，而是凭我们自己的编号去查：
//    查到在生成就接着等，查到成功就取回，上游明确说没有这个任务才允许重新提交。
// 3. 每一步落盘。服务重启后点继续只会查询，不会重新提交。
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { classify } from '../detail/errors.ts';
import type { VideoModel } from './provider.ts';
import type { VideoRun, VideoSettings } from './types.ts';

const MAX_SOURCE_IMAGES = 5;
const DURATIONS = [15, 30, 60];
const RATIOS = ['9:16', '1:1', '16:9'];
const RESOLUTIONS = ['720p', '1080p'];

export function validSettings(settings: Partial<Record<keyof VideoSettings, unknown>>): settings is VideoSettings {
  return DURATIONS.includes(settings.duration as number) && RATIOS.includes(settings.ratio as string) && RESOLUTIONS.includes(settings.resolution as string);
}

export interface CreateArgs {
  chatId: string | null;
  reference?: VideoRun['reference'];
  confirmedSettings?: VideoSettings;
  visitorId: string;
  toolCallId: string;
  input: { title: string; description: string };
  ratio?: string;
  loadSourceImages: () => Promise<Buffer[]>;
}

export interface Options { pollMs?: number; deadlineMs?: number }

export class VideoService {
  private metrics: VersionRegistry;
  private register(run: VideoRun, at: string) {
    if (run.file) {
      const title = run.input.title.replace(/\s/g,'').toLowerCase();
      const group = title && JSON.stringify([run.reference ? 'similar' : 'chat',run.reference?.inspirationId ?? run.chatId,title]);
      identify(this.metrics,run,'product-video',run.createdAt || at,0,undefined,undefined,group);
    }
  }

  #dir: string;
  #model: VideoModel;
  #pollMs: number;
  #deadlineMs: number;
  #runs = new Map<string, VideoRun>();
  #byKey = new Map<string, string>();
  #workers = new Map<string, Promise<void>>();
  #creating = new Map<string, Promise<VideoRun>>();
  #thumbJobs = new Map<string, Promise<Buffer>>();

  constructor(dataDir: string, model: VideoModel, options: Options = {}) {
    this.metrics = registry(dataDir);
    this.#dir = join(dataDir, 'video-runs');
    this.#model = model;
    this.#pollMs = options.pollMs ?? 5000;
    this.#deadlineMs = options.deadlineMs ?? 30 * 60_000;
    mkdirSync(this.#dir, { recursive: true });
    for (const id of readdirSync(this.#dir)) {
      let run: VideoRun;
      try { run = JSON.parse(readFileSync(join(this.#dir, id, 'run.json'), 'utf8')); } catch { continue; }
      // 服务是重启过来的：之前在跑的任务断了。已发出的提交可能已被受理，标成结果不明，之后只查询
      this.register(run, run.createdAt);
      if (run.status === 'RUNNING') {
        run.status = 'INTERRUPTED';
        if (run.request?.state === 'running') run.request.state = 'uncertain';
        run.error = { code: 'INTERRUPTED', message: '服务重启打断了这个任务。点继续会先查询生成结果，不会重复提交。' };
        this.#write(run);
      }
      this.#runs.set(run.id, run);
      this.#byKey.set(`${run.chatId}\n${run.toolCallId}`, run.id);
    }
  }

  #runDir(run: VideoRun) { return join(this.#dir, run.id); }
  #write(run: VideoRun) {
    run.updatedAt = new Date().toISOString();
    const file = join(this.#runDir(run), 'run.json');
    writeFileSync(file + '.tmp', JSON.stringify(run, null, 1));
    renameSync(file + '.tmp', file);
    this.register(run, run.updatedAt);
  }

  get(chatId: string | null, toolCallId: string): VideoRun | undefined {
    const id = this.#byKey.get(`${chatId}\n${toolCallId}`);
    return id ? this.#runs.get(id) : undefined;
  }
  standalone(id: string, visitorId: string) {
    const run = this.#runs.get(id);
    return run?.chatId === null && run.visitorId === visitorId ? run : undefined;
  }
  listByVisitor(visitorId: string): VideoRun[] {
    return [...this.#runs.values()].filter((r) => r.visitorId === visitorId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async idle(run: VideoRun) { await this.#workers.get(run.id); }

  /** 同一次工具调用只建一个任务。 */
  async create(args: CreateArgs): Promise<VideoRun> {
    const key = `${args.chatId}\n${args.toolCallId}`;
    const existing = this.get(args.chatId, args.toolCallId);
    if (existing) return existing;
    const pending = this.#creating.get(key);
    if (pending) return pending;
    const promise = this.#create(args).finally(() => this.#creating.delete(key));
    this.#creating.set(key, promise);
    return promise;
  }

  async #create(args: CreateArgs): Promise<VideoRun> {
    const now = new Date().toISOString();
    const run: VideoRun = {
      id: randomUUID(), chatId: args.chatId, visitorId: args.visitorId, toolCallId: args.toolCallId,
      reference: args.reference, status: 'WAITING_CONFIRM', mock: this.#model.mock, input: args.input,
      settings: { duration: 15, ratio: RATIOS.includes(args.ratio ?? '') ? (args.ratio as VideoSettings['ratio']) : '9:16', resolution: '720p' },
      sourceImages: [], submitCount: 0, createdAt: now, updatedAt: now,
    };
    mkdirSync(this.#runDir(run), { recursive: true });
    let sources: Buffer[] = [];
    try { sources = await args.loadSourceImages(); } catch { /* 取不到按没有处理 */ }
    for (const source of sources.slice(0, MAX_SOURCE_IMAGES)) {
      try {
        const png = await sharp(source, { limitInputPixels: 40_000_000 }).rotate().resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
        const name = `source-${run.sourceImages.length}.png`;
        writeFileSync(join(this.#runDir(run), name), png);
        run.sourceImages.push(name);
      } catch { /* 不是有效图片，跳过 */ }
    }
    if (run.sourceImages.length === 0) {
      if (args.reference) {
        rmSync(this.#runDir(run), {recursive:true,force:true});
        throw Object.assign(new Error('商品图无法使用，请换一张不超过 4000 万像素的图片'), {status:400});
      }
      run.status = 'FAILED';
      run.error = { code: 'NO_PRODUCT_IMAGE', message: '没有找到商品图。请在对话里上传商品图后，再让我生成视频。' };
    }
    this.#runs.set(run.id, run);
    this.#byKey.set(`${run.chatId}\n${run.toolCallId}`, run.id);
    if (args.confirmedSettings && run.status === 'WAITING_CONFIRM') this.confirm(run, args.confirmedSettings);
    else this.#write(run);
    return run;
  }

  /** 用户确认规格。确认之后才会调用视频模型。 */
  confirm(run: VideoRun, settings: Partial<Record<keyof VideoSettings, unknown>>) {
    if (run.status !== 'WAITING_CONFIRM') throw userError('这个任务不在等待确认的状态');
    if (!validSettings(settings)) throw userError('视频规格不合法');
    run.settings = { duration: settings.duration as VideoSettings['duration'], ratio: settings.ratio as VideoSettings['ratio'], resolution: settings.resolution as VideoSettings['resolution'] };
    this.#start(run);
  }

  /** 继续：有已发出的提交就只查询；确定没有产出的才重新提交。 */
  resume(run: VideoRun) {
    if (run.status !== 'FAILED' && run.status !== 'INTERRUPTED') throw userError('这个任务现在不能继续');
    if (run.sourceImages.length === 0) throw userError('这个任务没有商品图，请重新上传商品图发起');
    this.#start(run);
  }

  cancel(run: VideoRun) {
    // 已经提交给上游的任务停不下来，所以只允许在确认之前取消
    if (run.status !== 'WAITING_CONFIRM') throw userError('视频已经开始生成，无法取消');
    run.status = 'CANCELED';
    this.#write(run);
  }

  // ---------- 文件 ----------

  videoPath(run: VideoRun): { path: string; size: number } | null {
    if (!run.file) return null;
    const path = join(this.#runDir(run), run.file);
    try { return { path, size: statSync(path).size }; } catch { return null; }
  }
  sourceFile(run: VideoRun, index: number): Buffer | null {
    const file = run.sourceImages[index];
    if (!file) return null;
    try { return readFileSync(join(this.#runDir(run), file)); } catch { return null; }
  }
  sourceImages(run: VideoRun): Buffer[] {
    return run.sourceImages.flatMap((_, i) => { const data = this.sourceFile(run, i); return data ? [data] : []; });
  }
  async sourceThumbnail(run: VideoRun, index: number): Promise<Buffer | null> {
    const file = run.sourceImages[index];
    if (!file) return null;
    const cached = join(this.#runDir(run), `thumb-${file}.webp`);
    try { return readFileSync(cached); } catch { /* 还没生成 */ }
    const key = `${run.id}/${file}`;
    let job = this.#thumbJobs.get(key);
    if (!job) {
      job = (async () => {
        const data = await sharp(join(this.#runDir(run), file)).resize({ width: 480, height: 720, fit: 'inside', withoutEnlargement: true }).webp({ quality: 78 }).toBuffer();
        writeFileSync(cached, data);
        return data;
      })().finally(() => this.#thumbJobs.delete(key));
      this.#thumbJobs.set(key, job);
    }
    try { return await job; } catch { return null; }
  }

  // ---------- 后台推进 ----------

  #start(run: VideoRun) {
    if (this.#workers.has(run.id)) return;
    run.status = 'RUNNING';
    run.error = undefined;
    this.#write(run);
    const worker = this.#drive(run)
      .catch((err) => {
        console.error(`[video] 任务 ${run.id} 出现未处理的错误：${(err as Error)?.name}`);
        run.status = 'INTERRUPTED';
        run.error = { code: 'RUN_INTERNAL_ERROR', message: '处理过程中出现内部错误。点继续会先查询生成结果，不会重复提交。' };
      })
      .finally(() => { this.#workers.delete(run.id); this.#write(run); });
    this.#workers.set(run.id, worker);
  }

  async #drive(run: VideoRun) {
    // 没有提交过，或者上一次提交确定没有产出：发起提交
    if (!run.request || run.request.state === 'rejected') {
      const request = { requestId: randomUUID(), state: 'running' as const, at: new Date().toISOString() };
      run.request = request;
      run.submitCount += 1;
      // 先落盘"已发出"，再真正发请求
      this.#write(run);
      try {
        const images = run.sourceImages.map((name) => readFileSync(join(this.#runDir(run), name)));
        const { taskId } = await this.#model.submit({ requestId: request.requestId, title: run.input.title, description: run.input.description, images, settings: run.settings });
        run.request.taskId = taskId;
        run.request.state = 'accepted';
        this.#write(run);
      } catch (err) {
        const info = classify(err);
        if (info.definite) {
          run.request.state = 'rejected';
          run.status = 'FAILED';
          run.error = { code: info.code, message: `${info.message}这次提交没有产出，不会计费。` };
          return;
        }
        // 结果不明：不重发，往下走去查询
        run.request.state = 'uncertain';
        this.#write(run);
      }
    }

    const request = run.request;
    const deadline = Date.now() + this.#deadlineMs;
    let errors = 0;
    for (;;) {
      let result;
      try { result = await this.#model.query({ taskId: request.taskId, requestId: request.requestId }); errors = 0; } catch (err) {
        errors += 1;
        if (errors >= 5) {
          const info = classify(err);
          run.status = 'INTERRUPTED';
          run.error = { code: 'QUERY_FAILED', message: `查询生成结果失败（${info.message}）点继续会重新查询，不会重复提交。` };
          return;
        }
        await sleep(this.#pollMs);
        continue;
      }
      if (result.state === 'succeeded') {
        run.file = 'video.mp4';
        writeFileSync(join(this.#runDir(run), run.file), result.data);
        run.durationSec = result.durationSec ?? run.settings.duration;
        run.billedUnits = result.billedUnits;
        request.state = 'accepted';
        run.status = 'COMPLETED';
        return;
      }
      if (result.state === 'failed') {
        request.state = 'rejected';
        run.status = 'FAILED';
        run.error = { code: 'MODEL_REFUSAL', message: `视频没有生成成功（${result.message}）。可能触发了内容审核，可以调整商品图或描述后重试。` };
        return;
      }
      if (result.state === 'not_found' && request.state === 'uncertain') {
        // 上游没有这个任务：当初的提交没有送达，重试不会重复计费
        request.state = 'rejected';
        run.status = 'FAILED';
        run.error = { code: 'NOT_DELIVERED', message: '提交没有送达视频服务，没有产生费用。可以直接重试。' };
        return;
      }
      if (Date.now() > deadline) {
        run.status = 'INTERRUPTED';
        run.error = { code: 'STILL_PROCESSING', message: '视频还在生成，等待时间已经很长。稍后点继续会接着查询，不会重复提交。' };
        return;
      }
      await sleep(this.#pollMs);
    }
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function userError(message: string) { return Object.assign(new Error(message), { status: 409 }); }
