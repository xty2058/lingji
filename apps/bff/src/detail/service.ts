import { registry, identify, type VersionRegistry } from '../metrics/registry.ts';
// 智能商详的任务流程：规划 → 追问 → 分镜 → 用户确认 → 出图 → 单张质检 → 整套质检。
//
// 三条不能破的规矩（做法参考 MxPage）：
// 1. 每个付费请求先记账再发出。结果不明的请求（超时、断连、5xx）不会自动重发，必须用户明确同意。
// 2. 每一步做完立刻落盘。服务重启后任务可以接着跑，已经生成的图不会重做。
// 3. 一张图失败不影响其他图；重试只重试那一张。
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { zipSync } from 'fflate';
import { classify, type Classified } from './errors.ts';
import type { Models } from './models.ts';
import {
  DIRECTION_SYSTEM, IMAGE_REVIEW_SYSTEM, MAX_PAGES, PLAN_SYSTEM, SET_REVIEW_SYSTEM,
  imagePrompt, normalizeDirection, normalizeImageReview, normalizePlan, normalizeSetReview, toPages,
} from './prompts.ts';
import type { DetailRun, EditProposal, ImageProgress, Page, RunError, RunInput, Stage } from './types.ts';

const TEXT_TIMEOUT_MS = 180_000;
const REVIEW_TIMEOUT_MS = 60_000;
const IMAGE_TIMEOUT_MS = 240_000;
const BATCH = 2;                 // 详情图每批同时出几张
const MAX_SOURCE_IMAGES = 4;
const LONG_IMAGE_WIDTH = 1024;

/** 请求失败。携带分类结果，不携带原始错误（原始错误里可能有密钥）。 */
class RequestFailed extends Error {
  info: Classified;
  constructor(info: Classified) { super(info.code); this.info = info; }
}
/** 上次请求结果未确认，且用户没有授权重发。 */
class NeedsAuthorization extends Error {
  key: string;
  constructor(key: string) { super(key); this.key = key; }
}
class Canceled extends Error {}

export interface CreateArgs {
  chatId: string;
  visitorId: string;
  toolCallId: string;
  input: RunInput;
  /** 取商品原图。只有真正要新建任务时才会调用。 */
  loadSourceImages: () => Promise<Buffer[]>;
}

export interface Options {
  sizes?: { hero: string; detail: string };
}

export class DetailService {
  private metrics: VersionRegistry;
  private register(run: DetailRun, at: string) {
    if (run.images.some(image => image.file)) {
      const revision = run.images.reduce((n, image) => n + Math.max(0, image.version - 1) + Number(!!image.file && !!image.retriedMissingImage), 0);
      const product = (run.plan?.productName || run.input.product || '').replace(/\s/g,'').toLowerCase();
      const group = product && JSON.stringify([run.chatId,product]);
      identify(this.metrics, run, 'product-detail', run.createdAt || at, revision, undefined, undefined, group);
    }
  }

  #dir: string;
  #models: Models;
  #sizes: { hero: string; detail: string };
  #runs = new Map<string, DetailRun>();
  #byKey = new Map<string, string>();       // chatId + toolCallId → runId
  #workers = new Map<string, Promise<void>>();
  #creating = new Map<string, Promise<DetailRun>>();
  #cancelRequested = new Set<string>();
  #thumbJobs = new Map<string, Promise<Buffer>>();

  constructor(dataDir: string, models: Models, options: Options = {}) {
    this.metrics = registry(dataDir);
    this.#dir = join(dataDir, 'detail-runs');
    this.#models = models;
    this.#sizes = options.sizes ?? { hero: '1024x1024', detail: '1024x1536' };
    mkdirSync(this.#dir, { recursive: true });
    this.#load();
  }

  // ---------- 存取 ----------

  #load() {
    for (const id of readdirSync(this.#dir)) {
      let run: DetailRun;
      try { run = JSON.parse(readFileSync(join(this.#dir, id, 'run.json'), 'utf8')); } catch { continue; }
      // 服务是重启过来的：上次还在跑的任务已经断了。
      // 当时在途的请求可能已经被上游处理并计费，所以标成"结果不明"，不自动重发。
      this.register(run, run.createdAt);
      if (run.status === 'RUNNING') {
        run.status = 'INTERRUPTED';
        for (const record of Object.values(run.requests)) {
          if (record.state === 'running') { record.state = 'uncertain'; record.error = { code: 'INTERRUPTED', message: '服务重启时这次请求还没有返回，结果不确定。' }; }
        }
        for (const image of run.images) {
          if (image.state === 'generating') { image.state = 'uncertain'; image.error = { code: 'INTERRUPTED', message: '服务重启时这张图还在生成，结果不确定。' }; }
        }
        this.#write(run);
      }
      this.#runs.set(run.id, run);
      this.#byKey.set(`${run.chatId}\n${run.toolCallId}`, run.id);
    }
  }

  #runDir(run: DetailRun) { return join(this.#dir, run.id); }

  #write(run: DetailRun) {
    run.updatedAt = new Date().toISOString();
    const file = join(this.#runDir(run), 'run.json');
    writeFileSync(file + '.tmp', JSON.stringify(run, null, 1));
    renameSync(file + '.tmp', file);
    this.register(run, run.updatedAt);
  }

  /** 只返回属于这个会话的任务。 */
  get(chatId: string, toolCallId: string): DetailRun | undefined {
    const id = this.#byKey.get(`${chatId}\n${toolCallId}`);
    return id ? this.#runs.get(id) : undefined;
  }

  listByVisitor(visitorId: string): DetailRun[] {
    return [...this.#runs.values()].filter((r) => r.visitorId === visitorId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** 等后台把能做的都做完（测试用）。 */
  async idle(run: DetailRun) { await this.#workers.get(run.id); }

  // ---------- 用户动作 ----------

  /** 同一次工具调用只建一个任务：重复调用直接返回已有的那个。 */
  async create(args: CreateArgs): Promise<DetailRun> {
    const key = `${args.chatId}\n${args.toolCallId}`;
    const existing = this.get(args.chatId, args.toolCallId);
    if (existing) return existing;
    const pending = this.#creating.get(key);
    if (pending) return pending;
    const promise = this.#create(args).finally(() => this.#creating.delete(key));
    this.#creating.set(key, promise);
    return promise;
  }

  async #create(args: CreateArgs): Promise<DetailRun> {
    const now = new Date().toISOString();
    const run: DetailRun = {
      id: randomUUID(), chatId: args.chatId, visitorId: args.visitorId, toolCallId: args.toolCallId,
      status: 'RUNNING', stage: 'PLAN', mock: this.#models.mock, input: args.input,
      sourceImages: [], images: [], requests: {}, retryAuthorized: [], createdAt: now, updatedAt: now,
    };
    mkdirSync(this.#runDir(run), { recursive: true });
    let sources: Buffer[] = [];
    try { sources = await args.loadSourceImages(); } catch { /* 取不到按没有处理 */ }
    for (const [i, source] of sources.slice(0, MAX_SOURCE_IMAGES).entries()) {
      try {
        // 统一转成 PNG 并限制尺寸；顺带确认它确实是一张图
        const png = await sharp(source, { limitInputPixels: 40_000_000 }).rotate().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
        const name = `source-${i}.png`;
        writeFileSync(join(this.#runDir(run), name), png);
        run.sourceImages.push(name);
      } catch { /* 不是有效图片，跳过 */ }
    }
    this.#runs.set(run.id, run);
    this.#byKey.set(`${run.chatId}\n${run.toolCallId}`, run.id);
    if (run.sourceImages.length === 0) {
      run.status = 'FAILED';
      run.error = { code: 'NO_PRODUCT_IMAGE', message: '没有找到商品图。请在对话里上传商品图后，再让我生成详情图。', stage: 'PLAN' };
      this.#write(run);
      return run;
    }
    this.#write(run);
    this.#start(run);
    return run;
  }

  /** 回答追问。answers 为空对象表示"按现有信息继续"。 */
  answer(run: DetailRun, answers: Record<string, string>) {
    if (run.status !== 'WAITING_INPUT' || !run.plan) throw userError('当前不需要补充信息');
    const clean: Record<string, string> = {};
    for (const field of run.plan.missingFields) {
      const value = typeof answers[field.field] === 'string' ? answers[field.field].trim().slice(0, 300) : '';
      if (value) clean[field.field] = value;
    }
    run.answers = clean;
    this.#write(run);
    this.#start(run);
  }

  /** 用户确认（并可能修改了）每一张的提示词和图上文字。确认之后才开始出图。 */
  approve(run: DetailRun, pages: Array<{ prompt?: unknown; copy?: unknown }>) {
    if (run.status !== 'WAITING_PROMPTS' || !run.pages) throw userError('当前没有待确认的分镜');
    if (!Array.isArray(pages) || pages.length !== run.pages.length) throw userError('提交的张数和分镜不一致');
    const next: Page[] = run.pages.map((page, i) => {
      const prompt = typeof pages[i]?.prompt === 'string' ? (pages[i].prompt as string).trim().slice(0, 4000) : '';
      if (!prompt) throw userError(`第 ${i + 1} 张的画面描述不能为空`);
      const copy = (Array.isArray(pages[i]?.copy) ? (pages[i].copy as unknown[]) : []).map((t) => (typeof t === 'string' ? t.trim().slice(0, 40) : '')).filter(Boolean).slice(0, 10);
      return { ...page, prompt, copy };
    });
    run.pages = next;
    run.promptsApprovedAt = new Date().toISOString();
    run.images = next.map(() => ({ state: 'pending', version: 0 }));
    this.#write(run);
    this.#start(run);
  }

  /**
   * 继续一个停下来的任务。
   * retry 里列出的图会重新请求（可能再次计费），这是用户明确点了按钮才会带上的。
   * 没列出的、结果不明的图不会重发。
   */
  resume(run: DetailRun, retry: number[]) {
    if (['RUNNING', 'WAITING_INPUT', 'WAITING_PROMPTS'].includes(run.status)) throw userError('任务正在进行中');
    if (run.sourceImages.length === 0) throw userError('这个任务没有商品图，请重新上传商品图发起');
    const keys = new Set(run.retryAuthorized);
    for (const index of retry) {
      if (Number.isInteger(index) && index >= 0 && index < run.images.length) {
        keys.add(`GENERATE:${index}`);
        if (!run.images[index].file && run.images.some(image => image.file)) run.images[index].retriedMissingImage = true;
      }
    }
    // 规划和分镜这两步是整个任务的前提，用户点"继续"就视为同意重发
    if (!run.plan) keys.add('PLAN');
    else if (run.answers && Object.keys(run.answers).length > 0 && run.requests['PLAN_REVISE']?.state !== 'completed') keys.add('PLAN_REVISE');
    else if (!run.artDirection) keys.add('ART_DIRECTION');
    run.retryAuthorized = [...keys];
    run.error = undefined;
    this.#write(run);
    this.#start(run);
  }

  /** Agent 提出修改某一张。只记下来，不执行。同一张的新建议会顶掉旧的。 */
  proposeEdit(run: DetailRun, page: number, change: { copy?: unknown; prompt?: unknown }): EditProposal {
    if (!run.pages || !run.promptsApprovedAt) throw userError('这个任务还在确认分镜的阶段，用户可以直接在任务卡片里修改每一张的文字和画面描述');
    if (run.status === 'RUNNING') throw userError('任务正在生成中，等它结束后再提出修改');
    if (!Number.isInteger(page) || page < 0 || page >= run.pages.length) throw userError(`这个任务一共 ${run.pages.length} 张图，没有第 ${page + 1} 张`);
    const copy = typeof change.copy === 'string' ? change.copy.split('\n').map((t) => t.trim().slice(0, 40)).filter(Boolean).slice(0, 10) : undefined;
    const prompt = typeof change.prompt === 'string' && change.prompt.trim() ? change.prompt.trim().slice(0, 4000) : undefined;
    if (!copy?.length && !prompt) throw userError('没有说明要改成什么：请给出新的图上文字或新的画面描述');
    const proposal: EditProposal = { id: randomUUID(), page, ...(copy?.length ? { copy } : {}), ...(prompt ? { prompt } : {}), createdAt: new Date().toISOString() };
    run.proposals = [...(run.proposals ?? []).filter((p) => p.page !== page), proposal];
    this.#write(run);
    return proposal;
  }

  /** 用户确认了一条修改：更新这一张的内容并重新生成它（只重做这一张）。 */
  applyProposal(run: DetailRun, id: unknown) {
    const proposal = run.proposals?.find((p) => p.id === id);
    if (!proposal || !run.pages) throw userError('这条修改已经不存在了');
    if (['RUNNING', 'WAITING_INPUT', 'WAITING_PROMPTS'].includes(run.status)) throw userError('任务正在进行中，稍后再确认');
    const current = run.pages[proposal.page];
    run.pages[proposal.page] = { ...current, ...(proposal.copy ? { copy: proposal.copy } : {}), ...(proposal.prompt ? { prompt: proposal.prompt } : {}) };
    run.proposals = run.proposals!.filter((p) => p.id !== id);
    this.resume(run, [proposal.page]);
  }

  dismissProposal(run: DetailRun, id: unknown) {
    run.proposals = (run.proposals ?? []).filter((p) => p.id !== id);
    this.#write(run);
  }

  /** 给别的功能当素材用：读取这个任务的商品原图。 */
  sourceImages(run: DetailRun): Buffer[] {
    return run.sourceImages.flatMap((_, i) => { const data = this.sourceFile(run, i); return data ? [data] : []; });
  }

  cancel(run: DetailRun) {
    if (run.status === 'RUNNING') { this.#cancelRequested.add(run.id); return; }
    if (run.status === 'WAITING_INPUT' || run.status === 'WAITING_PROMPTS') { run.status = 'CANCELED'; this.#write(run); }
  }

  // ---------- 文件 ----------

  imageFile(run: DetailRun, index: number): Buffer | null {
    const file = run.images[index]?.file;
    if (!file) return null;
    try { return readFileSync(join(this.#runDir(run), file)); } catch { return null; }
  }

  /** 把详情图（不含首图）按顺序拼成一张长图。 */
  async longImage(run: DetailRun): Promise<Buffer | null> {
    const parts: Buffer[] = [];
    for (const [i, page] of (run.pages ?? []).entries()) {
      if (page.kind === 'HERO') continue;
      const file = this.imageFile(run, i);
      if (!file) return null;
      parts.push(file);
    }
    if (parts.length === 0) return null;
    const overlays: Array<{ input: Buffer; top: number; left: number }> = [];
    let height = 0;
    for (const part of parts) {
      const { data, info } = await sharp(part).resize({ width: LONG_IMAGE_WIDTH }).png().toBuffer({ resolveWithObject: true });
      overlays.push({ input: data, top: height, left: 0 });
      height += info.height;
    }
    return await sharp({ create: { width: LONG_IMAGE_WIDTH, height, channels: 3, background: '#ffffff' } }).composite(overlays).jpeg({ quality: 90 }).toBuffer();
  }

  sourceFile(run: DetailRun, index: number): Buffer | null {
    const file = run.sourceImages[index];
    if (!file) return null;
    try { return readFileSync(join(this.#runDir(run), file)); } catch { return null; }
  }

  /**
   * 列表用的小图。第一次访问时生成并存盘，之后直接读（做法参考 MxPage）。
   * kind 为 image 时取生成图，为 source 时取商品原图。
   */
  async thumbnail(run: DetailRun, kind: 'image' | 'source', index: number): Promise<Buffer | null> {
    const file = kind === 'image' ? run.images[index]?.file : run.sourceImages[index];
    if (!file) return null;
    const cached = join(this.#runDir(run), `thumb-${file}.webp`);
    try { return readFileSync(cached); } catch { /* 还没生成 */ }
    const key = `${run.id}/${file}`;
    let job = this.#thumbJobs.get(key);
    if (!job) {
      job = (async () => {
        const data = await sharp(join(this.#runDir(run), file)).resize({ width: 480, height: 720, fit: 'inside', withoutEnlargement: true }).webp({ quality: 78 }).toBuffer();
        writeFileSync(cached + '.tmp', data);
        renameSync(cached + '.tmp', cached);
        return data;
      })().finally(() => this.#thumbJobs.delete(key));
      this.#thumbJobs.set(key, job);
    }
    try { return await job; } catch { return null; }
  }

  /** 把一套图打成压缩包：每张详情图，加上拼好的长图。 */
  async zip(run: DetailRun): Promise<Buffer | null> {
    const files: Record<string, Uint8Array> = {};
    for (const [i, page] of (run.pages ?? []).entries()) {
      const data = this.imageFile(run, i);
      if (data) files[`${String(i + 1).padStart(2, '0')}-${safeName(page.title)}.png`] = data;
    }
    if (Object.keys(files).length === 0) return null;
    const long = await this.longImage(run);
    if (long) files['详情长图.jpg'] = long;
    // 图片本身已经压缩过，只打包不再压缩
    return Buffer.from(zipSync(files, { level: 0 }));
  }

  // ---------- 后台推进 ----------

  #start(run: DetailRun) {
    if (this.#workers.has(run.id)) return;
    run.status = 'RUNNING';
    this.#write(run);
    const worker = this.#drive(run)
      .catch((err) => {
        // 走到这里说明是没预料到的错误。只记错误类型，不记内容。
        console.error(`[detail] 任务 ${run.id} 出现未处理的错误：${(err as Error)?.name}`);
        run.status = 'FAILED';
        run.error = { code: 'RUN_INTERNAL_ERROR', message: '处理过程中出现内部错误，已保留进度，可以点继续重试。', stage: run.stage };
      })
      .finally(() => {
        this.#workers.delete(run.id);
        this.#cancelRequested.delete(run.id);
        this.#write(run);
      });
    this.#workers.set(run.id, worker);
  }

  #checkCanceled(run: DetailRun) {
    if (this.#cancelRequested.has(run.id)) throw new Canceled();
  }

  #enter(run: DetailRun, stage: Stage) {
    this.#checkCanceled(run);
    run.stage = stage;
    this.#write(run);
  }

  /**
   * 发出一个付费请求，全程记账。
   * 之前发过且没有被明确拒绝的请求，没有用户授权就不再发。
   */
  async #once<T>(run: DetailRun, key: string, invoke: (requestId: string) => Promise<T>): Promise<T> {
    const previous = run.requests[key];
    const authorized = run.retryAuthorized.includes(key);
    if (previous && previous.state !== 'rejected' && !authorized) throw new NeedsAuthorization(key);
    run.retryAuthorized = run.retryAuthorized.filter((k) => k !== key);
    // 先落盘"已发出"，再真正发请求：这样即使进程在请求途中崩溃，重启后也知道这笔请求可能已经计费
    run.requests[key] = { state: 'running', requestId: randomUUID(), at: new Date().toISOString() };
    this.#write(run);
    try {
      const result = await invoke(run.requests[key].requestId);
      run.requests[key].state = 'completed';
      this.#write(run);
      return result;
    } catch (err) {
      const info = classify(err);
      run.requests[key].state = info.definite ? 'rejected' : 'uncertain';
      run.requests[key].error = { code: info.code, message: info.message };
      this.#write(run);
      throw new RequestFailed(info);
    }
  }

  #sources(run: DetailRun): Buffer[] {
    return run.sourceImages.map((name) => readFileSync(join(this.#runDir(run), name)));
  }

  async #drive(run: DetailRun) {
    try {
      await this.#planAndDirect(run);
      if (run.status !== 'RUNNING') return;   // 停下来等用户
      const stopped = await this.#generate(run);
      await this.#review(run, stopped);
      this.#finish(run, stopped);
    } catch (err) {
      if (err instanceof Canceled) { run.status = 'CANCELED'; return; }
      if (err instanceof RequestFailed) {
        run.status = 'FAILED';
        run.error = { code: err.info.code, message: err.info.message, stage: run.stage };
        return;
      }
      if (err instanceof NeedsAuthorization) {
        run.status = 'FAILED';
        run.error = { code: 'RETRY_NOT_AUTHORIZED', message: '上一次请求的结果没有确认，为避免重复计费已暂停。确认后可以继续。', stage: run.stage };
        return;
      }
      throw err;
    }
  }

  async #planAndDirect(run: DetailRun) {
    const { text } = this.#models;
    const request = { product: run.input.product, sellingPoints: run.input.sellingPoints, requirements: run.input.requirements };

    if (!run.plan) {
      this.#enter(run, 'PLAN');
      const raw = await this.#once(run, 'PLAN', () => text.structured({ task: 'plan', system: PLAN_SYSTEM, input: { request, allowQuestions: true, maxPages: MAX_PAGES }, images: this.#sources(run), timeoutMs: TEXT_TIMEOUT_MS }));
      run.plan = this.#normalize(run, 'PLAN', () => normalizePlan(raw, true));
      this.#write(run);
    }

    if (run.plan.missingFields.length > 0 && !run.answers) {
      run.stage = 'INPUT';
      run.status = 'WAITING_INPUT';
      return;
    }

    // 用户补充了资料：带着回答重新规划一次
    if (run.answers && Object.keys(run.answers).length > 0 && run.requests['PLAN_REVISE']?.state !== 'completed') {
      this.#enter(run, 'PLAN');
      const answers = run.plan.missingFields.filter((f) => run.answers![f.field]).map((f) => ({ question: f.question, answer: run.answers![f.field] }));
      const raw = await this.#once(run, 'PLAN_REVISE', () => text.structured({ task: 'plan', system: PLAN_SYSTEM, input: { request, answers, previousPlan: run.plan, allowQuestions: false, maxPages: MAX_PAGES }, images: this.#sources(run), timeoutMs: TEXT_TIMEOUT_MS }));
      const questions = run.plan.missingFields;
      run.plan = { ...this.#normalize(run, 'PLAN_REVISE', () => normalizePlan(raw, false)), missingFields: questions };
      this.#write(run);
    }

    if (!run.artDirection || !run.pages) {
      this.#enter(run, 'ART_DIRECTION');
      const plan = run.plan;
      const raw = await this.#once(run, 'ART_DIRECTION', () => text.structured({ task: 'direction', system: DIRECTION_SYSTEM, input: { plan: { ...plan, missingFields: undefined }, expectedSectionCount: plan.sections.length, userRequirements: run.input.requirements }, images: this.#sources(run), timeoutMs: TEXT_TIMEOUT_MS }));
      run.artDirection = this.#normalize(run, 'ART_DIRECTION', () => normalizeDirection(raw, plan));
      run.pages = toPages(plan, run.artDirection);
      this.#write(run);
    }

    if (!run.promptsApprovedAt) {
      run.stage = 'PROMPTS';
      run.status = 'WAITING_PROMPTS';
    }
  }

  /** 模型返回了内容但格式不对：这笔请求已经花掉了，记成结果不明，重发需要授权。 */
  #normalize<T>(run: DetailRun, key: string, fn: () => T): T {
    try { return fn(); } catch (err) {
      const info = classify(err);
      run.requests[key].state = 'uncertain';
      run.requests[key].error = { code: info.code, message: info.message };
      this.#write(run);
      throw new RequestFailed(info);
    }
  }

  /** 出图。返回值不为空表示中途遇到了"再试也没用"的错误（鉴权、额度、限流），已停止发新请求。 */
  async #generate(run: DetailRun): Promise<RunError | undefined> {
    this.#enter(run, 'GENERATE');
    const pages = run.pages!;
    const sources = this.#sources(run);
    let stopped: RunError | undefined;

    const one = async (index: number) => {
      const image = run.images[index];
      const key = `GENERATE:${index}`;
      const authorized = run.retryAuthorized.includes(key);
      const previous = run.requests[key];
      // 上次结果不明、用户也没要求重发：如果供应商支持凭编号查询，就先查一下那次请求到底怎样了。只查询，不产生新的计费。
      if (previous?.state === 'uncertain' && !authorized && this.#models.image.recover) {
        const found = await this.#models.image.recover(previous.requestId, IMAGE_TIMEOUT_MS);
        if (found.state === 'succeeded' && (await this.#saveImage(run, index, found.data))) {
          previous.state = 'completed';
          previous.error = undefined;
          this.#write(run);
          return;
        }
        if (found.state === 'failed') {
          previous.state = 'rejected';
          previous.error = { code: 'MODEL_REFUSAL', message: `模型没有完成这次生成（${found.message}）。` };
          image.state = 'rejected';
          image.error = previous.error;
          this.#write(run);
          return;
        }
        // 上游根本没有这个任务：当初没送达，可以放心重发
        if (found.state === 'not_found') previous.state = 'rejected';
      }
      // 已经出过图、或者上次结果仍然不明，且用户没有要求重发：原样保留
      if (previous && previous.state !== 'rejected' && !authorized) return;
      if (stopped) return;
      this.#checkCanceled(run);
      const hero = index > 0 ? this.imageFile(run, 0) : null;
      image.state = 'generating';
      image.error = undefined;
      try {
        const data = await this.#once(run, key, (requestId) => this.#models.image.generate({
          prompt: imagePrompt(pages[index], run.artDirection, !!hero),
          references: hero ? [...sources, hero] : sources,
          size: pages[index].kind === 'HERO' ? this.#sizes.hero : this.#sizes.detail,
          timeoutMs: IMAGE_TIMEOUT_MS,
          requestId,
        }));
        if (!(await this.#saveImage(run, index, data))) {
          run.requests[key].state = 'uncertain';
          run.requests[key].error = { code: 'MODEL_RESPONSE_INVALID', message: '模型返回的不是有效图片。' };
          image.state = 'uncertain';
          image.error = run.requests[key].error;
        }
      } catch (err) {
        if (!(err instanceof RequestFailed)) throw err;
        image.state = err.info.definite ? 'rejected' : 'uncertain';
        image.error = { code: err.info.code, message: err.info.message };
        if (err.info.fatal) stopped = { code: err.info.code, message: err.info.message, stage: 'GENERATE' };
      }
      this.#write(run);
    };

    // 先出首图（后面的详情图要拿它当风格参考），再两张两张地出详情图
    await one(0);
    for (let i = 1; i < pages.length && !stopped; i += BATCH) {
      this.#checkCanceled(run);
      await Promise.all(Array.from({ length: Math.min(BATCH, pages.length - i) }, (_, k) => one(i + k)));
    }
    return stopped;
  }

  /** 确认拿到的确实是图片，统一存成 PNG。不是有效图片时返回 false。 */
  async #saveImage(run: DetailRun, index: number, data: Buffer): Promise<boolean> {
    const png = await sharp(data, { limitInputPixels: 80_000_000 }).png().toBuffer().catch(() => null);
    if (!png) return false;
    const image = run.images[index];
    image.version += 1;
    image.file = `image-${index}-v${image.version}.png`;
    writeFileSync(join(this.#runDir(run), image.file), png);
    image.state = 'generated';
    image.error = undefined;
    image.review = undefined;
    run.setReview = undefined;   // 换了图，整套质检要重做
    return true;
  }

  /** 质检。质检自己出错不算任务失败：图已经生成了，只是没检查，会如实标出来。 */
  async #review(run: DetailRun, stopped: RunError | undefined) {
    if (stopped) return;
    const { text } = this.#models;
    const sources = this.#sources(run).slice(0, 2);
    const shrink = (data: Buffer) => sharp(data).resize({ width: 1024, height: 1536, fit: 'inside', withoutEnlargement: true }).png().toBuffer();

    this.#enter(run, 'IMAGE_REVIEW');
    for (const [index, image] of run.images.entries()) {
      if (image.state !== 'generated') continue;
      this.#checkCanceled(run);
      const data = this.imageFile(run, index);
      if (!data) continue;
      // 质检的账按"第几张的第几版"记：换了新图自然是一笔新的质检
      const key = `IMAGE_REVIEW:${index}:v${image.version}`;
      try {
        const raw = await this.#once(run, key, async () => text.structured({ task: 'image_review', system: IMAGE_REVIEW_SYSTEM, input: { title: run.pages![index].title, expectedCopy: run.pages![index].copy }, images: [await shrink(data), ...sources], timeoutMs: REVIEW_TIMEOUT_MS }));
        image.review = normalizeImageReview(raw);
        image.state = 'checked';
        this.#write(run);
      } catch (err) {
        if (err instanceof NeedsAuthorization) continue;
        if (!(err instanceof RequestFailed)) throw err;
        if (err.info.fatal) return;
      }
    }

    if (run.setReview || run.images.some((image) => !image.file)) return;
    this.#enter(run, 'SET_REVIEW');
    const key = `SET_REVIEW:${run.images.map((image) => image.version).join('.')}`;
    try {
      const all = await Promise.all(run.images.map((_, i) => shrink(this.imageFile(run, i)!)));
      const raw = await this.#once(run, key, () => text.structured({ task: 'set_review', system: SET_REVIEW_SYSTEM, input: { pages: run.pages!.map((p, i) => ({ index: i, title: p.title })) }, images: all, timeoutMs: TEXT_TIMEOUT_MS }));
      run.setReview = normalizeSetReview(raw, run.images.length);
      this.#write(run);
    } catch (err) {
      if (!(err instanceof RequestFailed) && !(err instanceof NeedsAuthorization)) throw err;
    }
  }

  #finish(run: DetailRun, stopped: RunError | undefined) {
    run.stage = 'DONE';
    const generated = run.images.filter((image) => image.file).length;
    if (stopped && generated === 0) { run.status = 'FAILED'; run.error = stopped; return; }
    const clean = (image: ImageProgress) => image.state === 'checked' && image.review?.passed === true;
    run.status = !stopped && run.images.every(clean) && run.setReview?.passed === true ? 'COMPLETED' : 'PARTIAL';
    run.error = stopped;
  }
}

/** 文件名里去掉不安全的字符。 */
function safeName(title: string): string {
  return title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || '详情图';
}

function userError(message: string) { return Object.assign(new Error(message), { status: 409 }); }
