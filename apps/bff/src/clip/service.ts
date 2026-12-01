import { registry, identify, type VersionRegistry } from '../metrics/registry.ts';
// 直播切片的任务流程。
//
// 花钱的两步是语音识别和大模型挑片段，都按"小块"进行并逐块落盘：
// - 一块做完就存下结果，任务中断后只补没做完的块，做完的不再花钱。
// - 请求发出后结果不明的块不会自动重发，要用户点继续才重试。
// - 一个片段裁剪失败不影响其他片段。
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { classify } from '../detail/errors.ts';
import type { TextModel } from '../detail/models.ts';
import { CLIP_SYSTEM, type AsrModel } from './asr.ts';
import { CHUNK_PAD_SEC, assignToChunk, buildAss, candidateLimit, dedupe, formatWindow, parsePicks, planChunks, planWindows, parseKeywords, applyTermFixes, TERMS_PROMPT } from './logic.ts';
import type { Media } from './media.ts';
import type { ClipRun, ClipStage, Line } from './types.ts';

const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.flv', '.webm', '.ts']);
const MIN_DURATION_SEC = 30;
const MAX_DURATION_SEC = 6 * 3600;
const ASR_TIMEOUT_MS = 180_000;
const FIND_TIMEOUT_MS = 180_000;

export interface ClipDeps { asr: AsrModel; text: TextModel; media: Media; mock: boolean }
export interface ClipOptions { partSize?: number; maxBytes?: number; concurrency?: number; font?: string; keepSourceDays?: number; keepUploadHours?: number }
export interface CreateArgs { chatId: string; visitorId: string; toolCallId: string; input: { criteria: string; requirements: string; keywords?: string[] } }

class Stop extends Error {}

export class ClipService {
  private metrics: VersionRegistry;
  private register(run: ClipRun, at: string) {
    for (const clip of run.clips) {
      if (clip.file) identify(this.metrics, run, 'live-clip', at, clip.revision ?? 0, clip.candidateId);
    }
  }

  #dir: string;
  #deps: ClipDeps;
  #partSize: number;
  #maxBytes: number;
  #concurrency: number;
  #font: string;
  #runs = new Map<string, ClipRun>();
  #byKey = new Map<string, string>();
  #workers = new Map<string, Promise<void>>();
  #finishing = new Set<string>();
  #keepSourceMs: number;
  #keepUploadMs: number;

  constructor(dataDir: string, deps: ClipDeps, options: ClipOptions = {}) {
    this.metrics = registry(dataDir);
    this.#dir = join(dataDir, 'clip-runs');
    this.#deps = deps;
    this.#partSize = options.partSize ?? 8 * 1024 * 1024;
    this.#maxBytes = options.maxBytes ?? 8 * 1024 * 1024 * 1024;
    this.#concurrency = options.concurrency ?? 2;
    this.#font = options.font ?? process.env.CLIP_FONT ?? 'Noto Sans CJK SC';
    // 录像原文件在任务最后一次有动静之后保留几天；没传完的上传保留几小时
    this.#keepSourceMs = (options.keepSourceDays ?? (Number(process.env.CLIP_SOURCE_KEEP_DAYS) || 7)) * 86_400_000;
    this.#keepUploadMs = (options.keepUploadHours ?? 24) * 3_600_000;
    mkdirSync(this.#dir, { recursive: true });
    for (const id of readdirSync(this.#dir)) {
      let run: ClipRun;
      try { run = JSON.parse(readFileSync(join(this.#dir, id, 'run.json'), 'utf8')); } catch { continue; }
      // 服务是重启过来的：在途的请求可能已经被处理并计费，标成结果不明，不自动重发
      this.register(run, run.createdAt);
      if (run.status === 'RUNNING') {
        run.status = 'INTERRUPTED';
        for (const c of run.chunks) if (c.state === 'running') { c.state = 'uncertain'; c.error = '服务重启时这一段还在识别，结果不确定。'; }
        for (const w of run.windows) if (w.state === 'running') { w.state = 'uncertain'; w.error = '服务重启时这一段还在分析，结果不确定。'; }
        for (const c of run.clips) if (c.state === 'rendering') c.state = 'pending';
        run.error = { code: 'INTERRUPTED', message: '服务重启打断了这个任务。已经完成的部分都保留着，点继续只会补做没完成的部分。' };
        this.#write(run);
      }
      this.#runs.set(run.id, run);
      this.#byKey.set(`${run.chatId}\n${run.toolCallId}`, run.id);
    }
  }

  // ---------- 存取 ----------

  #runDir(run: ClipRun) { return join(this.#dir, run.id); }
  #write(run: ClipRun) {
    run.updatedAt = new Date().toISOString();
    const file = join(this.#runDir(run), 'run.json');
    writeFileSync(file + '.tmp', JSON.stringify(run, null, 1));
    renameSync(file + '.tmp', file);
    this.register(run, run.updatedAt);
  }
  get(chatId: string, toolCallId: string): ClipRun | undefined {
    const id = this.#byKey.get(`${chatId}\n${toolCallId}`);
    return id ? this.#runs.get(id) : undefined;
  }
  listByVisitor(visitorId: string): ClipRun[] {
    return [...this.#runs.values()].filter((r) => r.visitorId === visitorId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async idle(run: ClipRun) { await this.#workers.get(run.id); }
  get partSize() { return this.#partSize; }

  lines(run: ClipRun): Line[] {
    try { return JSON.parse(readFileSync(join(this.#runDir(run), 'lines.json'), 'utf8')); } catch { return []; }
  }
  clipPath(run: ClipRun, candidateId: number): { path: string; size: number } | null {
    const clip = run.clips.find((c) => c.candidateId === candidateId && c.state === 'done');
    if (!clip?.file) return null;
    const path = join(this.#runDir(run), clip.file);
    try { return { path, size: statSync(path).size }; } catch { return null; }
  }

  /** 同一次工具调用只建一个任务。 */
  create(args: CreateArgs): ClipRun {
    const existing = this.get(args.chatId, args.toolCallId);
    if (existing) return existing;
    const now = new Date().toISOString();
    const run: ClipRun = {
      id: randomUUID(), chatId: args.chatId, visitorId: args.visitorId, toolCallId: args.toolCallId,
      status: 'WAITING_UPLOAD', stage: 'UPLOAD', mock: this.#deps.mock, input: args.input,
      chunks: [], lineCount: 0, windows: [], found: [], candidates: [], clips: [], retryAuthorized: false, createdAt: now, updatedAt: now,
    };
    mkdirSync(this.#runDir(run), { recursive: true });
    this.#runs.set(run.id, run);
    this.#byKey.set(`${run.chatId}\n${run.toolCallId}`, run.id);
    this.#write(run);
    return run;
  }

  // ---------- 分片上传 ----------

  /** 开始上传。同名同大小的文件再次开始时沿用已收到的分片（断点续传）。 */
  startUpload(run: ClipRun, name: unknown, size: unknown) {
    if (run.status !== 'WAITING_UPLOAD') throw userError('这个任务现在不能上传');
    const fileName = typeof name === 'string' ? name.replace(/[\\/\u0000-\u001f]/g, ' ').trim().slice(-120) : '';
    const bytes = Number(size);
    if (!VIDEO_EXT.has(extname(fileName).toLowerCase())) throw userError('只支持 mp4、mov、mkv、flv、webm 等视频文件');
    if (!Number.isInteger(bytes) || bytes <= 0) throw userError('文件大小不合法');
    if (bytes > this.#maxBytes) throw userError(`文件太大，最大支持 ${Math.floor(this.#maxBytes / 1024 / 1024 / 1024)}GB`);
    const partsDir = join(this.#runDir(run), 'parts');
    if (!run.upload || run.upload.name !== fileName || run.upload.size !== bytes) {
      rmSync(partsDir, { recursive: true, force: true });
      run.upload = { name: fileName, size: bytes, partSize: this.#partSize, partCount: Math.ceil(bytes / this.#partSize), received: [] };
    }
    mkdirSync(partsDir, { recursive: true });
    run.error = undefined;
    this.#write(run);
  }

  putPart(run: ClipRun, index: number, data: Buffer) {
    const upload = run.upload;
    if (run.status !== 'WAITING_UPLOAD' || !upload) throw userError('请先开始上传');
    if (!Number.isInteger(index) || index < 0 || index >= upload.partCount) throw userError('分片序号不合法');
    const expected = index === upload.partCount - 1 ? upload.size - upload.partSize * (upload.partCount - 1) : upload.partSize;
    if (data.length !== expected) throw userError('分片大小不对，请重传这一片');
    const file = join(this.#runDir(run), 'parts', `${index}.part`);
    writeFileSync(file + '.tmp', data);
    renameSync(file + '.tmp', file);   // 重传同一片直接覆盖
    if (!upload.received.includes(index)) { upload.received.push(index); this.#write(run); }
  }

  /** 合并分片并检查是不是一个带声音的视频。 */
  async finishUpload(run: ClipRun) {
    const upload = run.upload;
    if (run.status !== 'WAITING_UPLOAD' || !upload) throw userError('请先开始上传');
    if (upload.received.length !== upload.partCount) throw userError('还有分片没有传完');
    if (this.#finishing.has(run.id)) throw userError('正在处理上传的文件');
    this.#finishing.add(run.id);
    const dir = this.#runDir(run);
    const file = `source${extname(upload.name).toLowerCase()}`;
    try {
      const out = createWriteStream(join(dir, file));
      for (let i = 0; i < upload.partCount; i += 1) await pipeline(createReadStream(join(dir, 'parts', `${i}.part`)), out, { end: false });
      await new Promise<void>((resolve, reject) => { out.on('error', reject); out.end(resolve); });
      let info;
      try { info = await this.#deps.media.probe(join(dir, file)); } catch (err) { throw userError((err as Error).message); }
      if (info.durationSec < MIN_DURATION_SEC) throw userError('视频太短了，至少需要 30 秒');
      if (info.durationSec > MAX_DURATION_SEC) throw userError('视频太长了，最长支持 6 小时');
      rmSync(join(dir, 'parts'), { recursive: true, force: true });
      run.source = { file, name: upload.name, durationSec: Math.round(info.durationSec * 100) / 100, width: info.width, height: info.height };
      run.chunks = planChunks(info.durationSec).map((c) => ({ ...c, state: 'pending' as const }));
      run.status = 'WAITING_CONFIRM';
      run.error = undefined;
    } catch (err) {
      // 文件有问题：清掉重来
      rmSync(join(dir, file), { force: true });
      rmSync(join(dir, 'parts'), { recursive: true, force: true });
      run.upload = undefined;
      run.error = { code: 'BAD_SOURCE', message: `${(err as Error).message}。请换一个文件重新上传。` };
      throw err;
    } finally {
      this.#finishing.delete(run.id);
      this.#write(run);
    }
  }

  // ---------- 用户动作 ----------

  /** keywords：用户在卡片上确认或修改过的品牌名、商品名；不传时沿用创建时的。 */
  confirm(run: ClipRun, keywords?: unknown) {
    if (run.status !== 'WAITING_CONFIRM') throw userError('这个任务不在等待确认的状态');
    if (keywords !== undefined) run.input = { ...run.input, keywords: parseKeywords(keywords) };
    this.#needSource(run);
    this.#start(run);
  }

  /** 用户选好片段，开始裁剪。 */
  render(run: ClipRun, ids: unknown) {
    if (run.status !== 'WAITING_REVIEW') throw userError('现在不能生成片段');
    this.#needSource(run);
    const wanted = new Set((Array.isArray(ids) ? ids : []).map(Number));
    const chosen = run.candidates.filter((c) => wanted.has(c.id));
    if (chosen.length === 0) throw userError('请至少选一个片段');
    for (const c of run.candidates) c.selected = wanted.has(c.id);
    run.clips = chosen.map((c) => ({ candidateId: c.id, state: 'pending' as const }));
    this.#start(run);
  }

  /** 继续：只补做没完成的部分。结果不明的识别和分析请求会重发（可能再次计费）。 */
  resume(run: ClipRun) {
    if (!['FAILED', 'INTERRUPTED', 'PARTIAL'].includes(run.status) || !run.source) throw userError('这个任务现在不能继续');
    this.#needSource(run);
    run.retryAuthorized = true;
    for (const c of run.clips) if (c.state === 'failed') c.state = 'pending';
    this.#start(run);
  }

  /**
   * 调整一个片段的起止时间或标题。时间会对齐到完整的句子上。
   * 已经剪好的片段会重新剪辑（在自己的服务器上完成，不产生模型费用）。
   */
  adjust(run: ClipRun, id: unknown, change: { start?: unknown; end?: unknown; title?: unknown }) {
    if (!['WAITING_REVIEW', 'COMPLETED', 'PARTIAL'].includes(run.status)) throw userError(run.status === 'RUNNING' ? '任务正在处理中，等它结束后再调整' : '这个任务还没有挑出片段，暂时不能调整');
    const candidate = run.candidates.find((c) => c.id === Number(id));
    if (!candidate) throw userError(`没有编号为 ${id} 的片段，可用的编号是 ${run.candidates.map((c) => c.id).join('、')}`);
    const lines = this.lines(run);
    const wantStart = Number.isFinite(Number(change.start)) && change.start !== undefined && change.start !== null ? Number(change.start) : candidate.start;
    const wantEnd = Number.isFinite(Number(change.end)) && change.end !== undefined && change.end !== null ? Number(change.end) : candidate.end;
    if (wantEnd <= wantStart) throw userError('结束时间必须晚于开始时间');
    // 对齐到句子：从第一句"还没说完"的话开始，到最后一句"已经开始"的话结束
    const from = lines.findIndex((l) => l.end > wantStart + 0.05);
    let to = -1;
    for (let i = lines.length - 1; i >= 0; i -= 1) if (lines[i].start < wantEnd - 0.05) { to = i; break; }
    if (from < 0 || to < from) throw userError('这个时间范围里没有讲话内容');
    const start = lines[from].start;
    const end = lines[to].end;
    if (end - start < 5) throw userError('片段太短了，至少需要 5 秒');
    if (end - start > 180) throw userError('片段太长了，最长 180 秒');
    const title = typeof change.title === 'string' && change.title.trim() ? change.title.trim().slice(0, 30) : candidate.title;
    const titleChanged = title !== candidate.title;
    const timeChanged = start !== candidate.start || end !== candidate.end;
    if (timeChanged) this.#needSource(run);
    Object.assign(candidate, { start, end, fromLine: from, toLine: to, title });
    const clip = run.clips.find((c) => c.candidateId === candidate.id);
    if (clip && timeChanged) {
      clip.state = 'pending';
      clip.error = undefined;
      this.#start(run);
    } else {
      if (clip?.file && titleChanged) clip.revision = (clip.revision ?? 0) + 1;
      this.#write(run);
    }
    return { candidate, rerendering: !!clip && timeChanged };
  }

  cancel(run: ClipRun) {
    if (!['WAITING_UPLOAD', 'WAITING_CONFIRM', 'WAITING_REVIEW'].includes(run.status)) throw userError('任务正在处理中，无法取消');
    run.status = 'CANCELED';
    // 取消的任务不再需要录像，马上清掉
    this.#removeSource(run);
    this.#removeParts(run);
    this.#write(run);
  }

  // ---------- 清理 ----------

  #needSource(run: ClipRun) {
    if (run.source?.removedAt) throw userError('GONE');
  }

  /** 删掉录像原文件和抽出来的临时音频，返回腾出的字节数。短片、字幕、逐字稿都保留。 */
  #removeSource(run: ClipRun): number {
    if (!run.source || run.source.removedAt) return 0;
    const dir = this.#runDir(run);
    let freed = 0;
    for (const name of [run.source.file, ...readdirSync(dir).filter((f) => /^audio-\d+\.mp3$/.test(f))]) {
      try { freed += statSync(join(dir, name)).size; } catch { /* 已经不在了 */ }
      rmSync(join(dir, name), { force: true });
    }
    run.source.removedAt = new Date().toISOString();
    return freed;
  }

  #removeParts(run: ClipRun): number {
    const parts = join(this.#runDir(run), 'parts');
    let freed = 0;
    try { for (const f of readdirSync(parts)) freed += statSync(join(parts, f)).size; } catch { return 0; }
    rmSync(parts, { recursive: true, force: true });
    if (run.status === 'WAITING_UPLOAD') run.upload = undefined;
    return freed;
  }

  /** 录像原文件预计什么时候清理。已清理或没有录像时返回 null。 */
  sourceExpiresAt(run: ClipRun): string | null {
    if (!run.source || run.source.removedAt) return null;
    return new Date(Date.parse(run.updatedAt) + this.#keepSourceMs).toISOString();
  }

  /**
   * 定时清理：录像几个 GB 一个，不清磁盘会满。
   * - 任务最后一次有动静之后超过保留期的录像原文件：删掉。
   * - 传到一半、超过一天没再继续的上传：删掉。
   * 正在处理中的任务不动。
   */
  sweep(now = Date.now()): { sources: number; uploads: number; freedBytes: number } {
    const result = { sources: 0, uploads: 0, freedBytes: 0 };
    for (const run of this.#runs.values()) {
      if (run.status === 'RUNNING' || this.#workers.has(run.id) || this.#finishing.has(run.id)) continue;
      const idleMs = now - Date.parse(run.updatedAt);
      let changed = false;
      if (run.source && !run.source.removedAt && (idleMs > this.#keepSourceMs || run.status === 'CANCELED')) {
        result.freedBytes += this.#removeSource(run);
        result.sources += 1;
        changed = true;
      }
      if (run.status === 'CANCELED' || (run.status === 'WAITING_UPLOAD' && run.upload && idleMs > this.#keepUploadMs)) {
        const bytes = this.#removeParts(run);
        if (bytes > 0) { result.freedBytes += bytes; result.uploads += 1; changed = true; }
      }
      if (changed) {
        // 清理不算"有动静"：保留原来的更新时间
        const stamp = run.updatedAt;
        this.#write(run);
        run.updatedAt = stamp;
        writeFileSync(join(this.#runDir(run), 'run.json'), JSON.stringify(run, null, 1));
      }
    }
    return result;
  }

  // ---------- 后台推进 ----------

  #start(run: ClipRun) {
    if (this.#workers.has(run.id)) return;
    run.status = 'RUNNING';
    run.error = undefined;
    this.#write(run);
    const worker = this.#drive(run)
      .catch((err) => {
        if (err instanceof Stop) return;
        console.error(`[clip] 任务 ${run.id} 出现未处理的错误：${(err as Error)?.name}`);
        run.status = 'INTERRUPTED';
        run.error = { code: 'RUN_INTERNAL_ERROR', message: '处理过程中出现内部错误。已经完成的部分都保留着，可以点继续。' };
      })
      .finally(() => { run.retryAuthorized = false; this.#workers.delete(run.id); this.#write(run); });
    this.#workers.set(run.id, worker);
  }

  #enter(run: ClipRun, stage: ClipStage) { run.stage = stage; this.#write(run); }

  #fail(run: ClipRun, code: string, message: string): never {
    run.status = 'FAILED';
    run.error = { code, message };
    throw new Stop();
  }

  async #drive(run: ClipRun) {
    if (run.clips.length === 0) {
      await this.#transcribe(run);
      await this.#find(run);
      run.stage = 'REVIEW';
      run.status = 'WAITING_REVIEW';
      return;
    }
    await this.#renderAll(run);
  }

  /** 按小块做一批付费请求。fatal 的错误（密钥、额度）出现后不再发新请求。 */
  async #each<T extends { state: string; error?: string }>(run: ClipRun, items: T[], work: (item: T) => Promise<void>): Promise<string | undefined> {
    const queue = items.filter((item) => item.state === 'pending' || item.state === 'rejected' || (item.state === 'uncertain' && run.retryAuthorized));
    let fatal: string | undefined;
    const worker = async () => {
      for (;;) {
        const item = queue.shift();
        if (!item || fatal) return;
        try { await work(item); item.state = 'done'; item.error = undefined; } catch (err) {
          const info = classify(err);
          item.state = info.definite ? 'rejected' : 'uncertain';
          item.error = info.message;
          if (info.fatal) fatal = info.message;
        }
        this.#write(run);
      }
    };
    await Promise.all(Array.from({ length: this.#concurrency }, worker));
    return fatal;
  }

  async #transcribe(run: ClipRun) {
    if (run.chunks.every((c) => c.state === 'done')) return;
    this.#enter(run, 'ASR');
    const dir = this.#runDir(run);
    const source = join(dir, run.source!.file);
    const fatal = await this.#each(run, run.chunks, async (chunk) => {
      const from = Math.max(0, chunk.start - CHUNK_PAD_SEC);
      const duration = Math.min(run.source!.durationSec, chunk.end + CHUNK_PAD_SEC) - from;
      const audio = join(dir, `audio-${chunk.index}.mp3`);
      await this.#deps.media.extractAudio(source, from, duration, audio);
      // 先落盘"已发出"，再真正发请求
      chunk.state = 'running';
      this.#write(run);
      const segments = await this.#deps.asr.transcribe({ audio: readFileSync(audio), durationSec: duration, timeoutMs: ASR_TIMEOUT_MS, hotwords: run.input.keywords });
      let lines = assignToChunk(segments, chunk, from);
      lines = await this.#fixTerms(run, chunk.index, lines);
      writeFileSync(join(dir, `lines-${chunk.index}.json`), JSON.stringify(lines));
      rmSync(audio, { force: true });
    });
    const left = run.chunks.filter((c) => c.state !== 'done');
    if (left.length > 0) this.#fail(run, 'ASR_INCOMPLETE', `${fatal ?? left[0].error ?? '语音识别没有完成。'}${run.chunks.length - left.length} / ${run.chunks.length} 段已识别并保存，点继续只会补做剩下的。`);
  }

  /**
   * 关键词纠错：热词不能保证每次都认对（实测同一段录音多次识别结果不同），识别完再让文本模型找同音错别字。
   * 只接受把字数相同的错字换成关键词本身的修改（见 applyTermFixes）。这一步只发一次、失败不影响流程，保留原文。
   */
  async #fixTerms(run: ClipRun, index: number, lines: Line[]): Promise<Line[]> {
    const keywords = run.input.keywords ?? [];
    if (!keywords.length || !lines.length) return lines;
    try {
      const raw = await this.#deps.text.structured({
        task: 'clip_terms', system: TERMS_PROMPT, timeoutMs: 60_000,
        input: { keywords, transcript: lines.map((l, i) => `${i} ${l.text}`).join('\n') },
      });
      const { lines: fixed, applied } = applyTermFixes(lines, keywords, raw);
      if (applied) console.log(`[clip] ${run.id} 第 ${index} 段纠正了 ${applied} 处关键词`);
      return fixed;
    } catch (err) {
      console.warn(`[clip] ${run.id} 第 ${index} 段关键词纠错没有完成，保留识别原文：`, (err as Error).message);
      return lines;
    }
  }

  async #find(run: ClipRun) {
    const dir = this.#runDir(run);
    let lines = this.lines(run);
    if (run.windows.length === 0) {
      lines = run.chunks.flatMap((c) => JSON.parse(readFileSync(join(dir, `lines-${c.index}.json`), 'utf8')) as Line[]).sort((a, b) => a.start - b.start);
      if (lines.length === 0) this.#fail(run, 'NO_SPEECH', '没有识别到讲话内容，无法挑选片段。请确认录像里有清晰的讲解声音。');
      writeFileSync(join(dir, 'lines.json'), JSON.stringify(lines));
      run.lineCount = lines.length;
      run.windows = planWindows(lines).map((w) => ({ ...w, state: 'pending' as const }));
    }
    if (run.windows.some((w) => w.state !== 'done')) {
      this.#enter(run, 'FIND');
      const maxClips = candidateLimit(run.source!.durationSec);
      const fatal = await this.#each(run, run.windows, async (window) => {
        window.state = 'running';
        this.#write(run);
        const raw = await this.#deps.text.structured({
          task: 'clip_find', system: CLIP_SYSTEM, timeoutMs: FIND_TIMEOUT_MS,
          input: { criteria: run.input.criteria, requirements: run.input.requirements, maxClips, transcript: formatWindow(lines, window.fromLine, window.toLine) },
        });
        run.found.push(...parsePicks(raw, lines, window.fromLine, window.toLine));
      });
      const left = run.windows.filter((w) => w.state !== 'done');
      if (left.length > 0) this.#fail(run, 'FIND_INCOMPLETE', `${fatal ?? left[0].error ?? '挑选片段没有完成。'}语音识别的结果已经保存，点继续只会补做剩下的分析。`);
    }
    const picked = dedupe(run.found, candidateLimit(run.source!.durationSec));
    if (picked.length === 0) this.#fail(run, 'NO_HIGHLIGHT', '没有找到适合剪成短视频的片段。可以换一段讲解更集中的录像再试。');
    run.candidates = picked.map((p, i) => ({ ...p, id: i + 1, selected: true }));
    this.#write(run);
  }

  async #renderAll(run: ClipRun) {
    this.#enter(run, 'RENDER');
    const dir = this.#runDir(run);
    const lines = this.lines(run);
    for (const clip of run.clips) {
      if (clip.state === 'done') continue;
      const candidate = run.candidates.find((c) => c.id === clip.candidateId)!;
      clip.state = 'rendering';
      clip.error = undefined;
      this.#write(run);
      try {
        const ass = `clip-${candidate.id}.ass`;
        const out = `clip-${candidate.id}.mp4`;
        writeFileSync(join(dir, ass), buildAss(lines, candidate.start, candidate.end, this.#font));
        await this.#deps.media.renderClip({ cwd: dir, source: run.source!.file, startSec: candidate.start, durationSec: candidate.end - candidate.start, assFile: ass, out: `${out}.tmp.mp4` });
        renameSync(join(dir, `${out}.tmp.mp4`), join(dir, out));
        if (clip.file) clip.revision = (clip.revision ?? 0) + 1;
        clip.file = out;
        clip.state = 'done';
      } catch (err) {
        // 一个片段失败不影响其他片段
        clip.state = 'failed';
        clip.error = (err as Error).message.slice(0, 200);
      }
      this.#write(run);
    }
    run.stage = 'DONE';
    const done = run.clips.filter((c) => c.state === 'done').length;
    if (done === run.clips.length) { run.status = 'COMPLETED'; return; }
    run.status = done > 0 ? 'PARTIAL' : 'FAILED';
    run.error = { code: 'RENDER_FAILED', message: `${run.clips.length - done} 个片段没有生成成功：${run.clips.find((c) => c.state === 'failed')?.error ?? ''}。点继续只会重做失败的片段，不产生识别费用。` };
  }
}

function userError(message: string) {
  return Object.assign(new Error(message === 'GONE' ? '录像原文件已经清理了，剪好的短片还可以下载。要重新剪辑请再上传一次录像，创建新的任务' : message), { status: 409 });
}
