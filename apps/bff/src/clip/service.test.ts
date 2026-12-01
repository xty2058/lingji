// 重点测：大文件分片上传、识别和分析按块续做不重复花钱、片段失败互不影响。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelHttpError } from '../detail/errors.ts';
import { createMockText } from '../detail/models.ts';
import { createAsr } from './asr.ts';
import type { Media } from './media.ts';
import { ClipService, type ClipDeps } from './service.ts';
import type { ClipRun } from './types.ts';

const newDir = () => mkdtempSync(join(tmpdir(), 'lingji-clip-'));
const timeout = () => Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' });
const PART = 1024;

interface Fake { duration?: number; asrFailure?: (call: number) => Error | undefined; findFailure?: (call: number) => Error | undefined; renderFailure?: (out: string, call: number) => Error | undefined; probeError?: string }
function fakeDeps(options: Fake = {}) {
  const calls = { asr: 0, find: 0, render: [] as string[], extract: 0 };
  const mockAsr = createAsr(true);
  const mockText = createMockText();
  const media: Media = {
    async probe() { if (options.probeError) throw new Error(options.probeError); return { durationSec: options.duration ?? 720, width: 1280, height: 720 }; },
    async extractAudio(_f, _s, _d, out) { calls.extract += 1; writeFileSync(out, 'audio'); },
    async renderClip(req) {
      calls.render.push(req.out);
      const failure = options.renderFailure?.(req.out, calls.render.filter((o) => o === req.out).length);
      if (failure) throw failure;
      writeFileSync(join(req.cwd, req.out), 'mp4');
    },
  };
  const deps: ClipDeps = {
    mock: false, media,
    asr: { async transcribe(req) { calls.asr += 1; const f = options.asrFailure?.(calls.asr); if (f) throw f; return mockAsr.transcribe(req); } },
    text: { async structured(req) { calls.find += 1; const f = options.findFailure?.(calls.find); if (f) throw f; return mockText.structured(req); } },
  };
  return { deps, calls };
}

const service = (deps: ClipDeps, dir = newDir()) => new ClipService(dir, deps, { partSize: PART, maxBytes: 10 * PART, concurrency: 1 });
const create = (s: ClipService) => s.create({ chatId: 'chat-0001', visitorId: 'v1', toolCallId: 'call-1', input: { criteria: '', requirements: '' } });

async function upload(s: ClipService, run: ClipRun, size = PART * 2 + 100) {
  s.startUpload(run, 'live.mp4', size);
  for (let i = 0; i < run.upload!.partCount; i += 1) s.putPart(run, i, Buffer.alloc(i === run.upload!.partCount - 1 ? size - PART * i : PART, i));
  await s.finishUpload(run);
}
async function toReview(s: ClipService) {
  const run = create(s);
  await upload(s, run);
  s.confirm(run);
  await s.idle(run);
  return run;
}

test('完整流程：分片上传 → 确认 → 识别 → 挑片段 → 选片 → 裁剪', async () => {
  const { deps, calls } = fakeDeps();
  const s = service(deps);
  const run = create(s);
  assert.equal(create(s).id, run.id, '同一次工具调用只建一个任务');
  await upload(s, run);
  assert.equal(run.status, 'WAITING_CONFIRM');
  assert.equal(run.chunks.length, 3);
  assert.equal(calls.asr, 0, '确认之前不调用语音识别');
  s.confirm(run);
  await s.idle(run);
  assert.equal(run.status, 'WAITING_REVIEW');
  assert.equal(calls.asr, 3);
  assert.ok(run.candidates.length >= 3);
  assert.ok(run.candidates.every((c) => c.end - c.start >= 20 && c.end - c.start <= 90));
  assert.equal(calls.render.length, 0, '选片之前不裁剪');
  s.render(run, [run.candidates[0].id, run.candidates[1].id]);
  await s.idle(run);
  assert.equal(run.status, 'COMPLETED');
  assert.equal(run.clips.length, 2);
  assert.ok(s.clipPath(run, run.candidates[0].id));
  assert.equal(s.clipPath(run, run.candidates[2].id), null);
});

test('上传：类型、大小、分片长度、缺片都会被拦住；同一个文件可以续传', async () => {
  const { deps } = fakeDeps();
  const s = service(deps);
  const run = create(s);
  assert.throws(() => s.startUpload(run, 'a.exe', 100), /视频文件/);
  assert.throws(() => s.startUpload(run, 'a.mp4', PART * 11), /太大/);
  s.startUpload(run, 'live.mp4', PART * 2 + 100);
  assert.throws(() => s.putPart(run, 0, Buffer.alloc(10)), /大小不对/);
  assert.throws(() => s.putPart(run, 9, Buffer.alloc(PART)), /序号/);
  s.putPart(run, 0, Buffer.alloc(PART));
  await assert.rejects(s.finishUpload(run), /没有传完/);
  s.startUpload(run, 'live.mp4', PART * 2 + 100);
  assert.deepEqual(run.upload!.received, [0], '同名同大小再次开始，已传的分片保留');
  s.startUpload(run, 'other.mp4', PART);
  assert.deepEqual(run.upload!.received, [], '换了文件就从头开始');
});

test('上传的不是有效视频：提示原因，可以重新上传', async () => {
  const { deps } = fakeDeps({ probeError: '这个视频没有声音，无法识别讲解内容' });
  const s = service(deps);
  const run = create(s);
  await assert.rejects(upload(s, run), /没有声音/);
  assert.equal(run.status, 'WAITING_UPLOAD');
  assert.equal(run.upload, undefined);
  assert.match(run.error!.message, /重新上传/);
});

test('识别中途超时：已完成的段保留；继续只补没完成的段', async () => {
  const { deps, calls } = fakeDeps({ asrFailure: (n) => (n === 2 ? timeout() : undefined) });
  const s = service(deps);
  const run = await toReview(s);
  assert.equal(run.status, 'FAILED');
  assert.deepEqual(run.chunks.map((c) => c.state), ['done', 'uncertain', 'done']);
  assert.match(run.error!.message, /2 \/ 3 段已识别/);
  assert.equal(calls.asr, 3);
  s.resume(run);
  await s.idle(run);
  assert.equal(run.status, 'WAITING_REVIEW');
  assert.equal(calls.asr, 4, '只重做了失败的那一段');
});

test('识别遇到密钥或额度问题：立刻停下，不再发后面的请求', async () => {
  const { deps, calls } = fakeDeps({ asrFailure: () => new ModelHttpError(401) });
  const s = service(deps);
  const run = await toReview(s);
  assert.equal(run.status, 'FAILED');
  assert.equal(calls.asr, 1);
  assert.match(run.error!.message, /密钥/);
});

test('挑片段失败：识别结果不重做，继续只补分析', async () => {
  const { deps, calls } = fakeDeps({ findFailure: (n) => (n === 1 ? new ModelHttpError(500) : undefined) });
  const s = service(deps);
  const run = await toReview(s);
  assert.equal(run.status, 'FAILED');
  assert.equal(run.error!.code, 'FIND_INCOMPLETE');
  s.resume(run);
  await s.idle(run);
  assert.equal(run.status, 'WAITING_REVIEW');
  assert.equal(calls.asr, 3, '语音识别没有重做');
  assert.equal(calls.find, 2);
});

test('服务重启：识别到一半的任务标为中断；继续后只补做剩下的', async () => {
  const dir = newDir();
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const first = fakeDeps();
  const original = first.deps.asr.transcribe;
  first.deps.asr = { transcribe: async (req) => { if (first.calls.asr >= 1) await gate; return original(req); } };
  const a = service(first.deps, dir);
  const run = create(a);
  await upload(a, run);
  a.confirm(run);
  while (run.chunks[1].state !== 'running') await new Promise((r) => setTimeout(r, 5));

  const second = fakeDeps();
  const b = service(second.deps, dir);
  const restored = b.get('chat-0001', 'call-1')!;
  assert.equal(restored.status, 'INTERRUPTED');
  assert.deepEqual(restored.chunks.map((c) => c.state), ['done', 'uncertain', 'pending']);
  b.resume(restored);
  await b.idle(restored);
  assert.equal(restored.status, 'WAITING_REVIEW');
  assert.equal(second.calls.asr, 2, '第一段已完成，没有重做');
  release();
  await a.idle(run);
});

test('一个片段裁剪失败不影响其他片段；继续只重做失败的', async () => {
  const { deps, calls } = fakeDeps({ renderFailure: (out, call) => (out.startsWith('clip-2') && call === 1 ? new Error('ffmpeg 处理失败：示例') : undefined) });
  const s = service(deps);
  const run = await toReview(s);
  s.render(run, run.candidates.map((c) => c.id));
  await s.idle(run);
  assert.equal(run.status, 'PARTIAL');
  assert.equal(run.clips.filter((c) => c.state === 'done').length, run.clips.length - 1);
  const before = calls.render.length;
  s.resume(run);
  await s.idle(run);
  assert.equal(run.status, 'COMPLETED');
  assert.equal(calls.render.length, before + 1);
  assert.equal(calls.asr, 3);
});

test('选片：必须至少选一个；处理中不能取消', async () => {
  const { deps } = fakeDeps();
  const s = service(deps);
  const run = await toReview(s);
  assert.throws(() => s.render(run, []), /至少选一个/);
  assert.throws(() => s.render(run, [999]), /至少选一个/);
  s.cancel(run);
  assert.equal(run.status, 'CANCELED');
});

// ---------- 清理 ----------
const DAY = 86_400_000;
const runDir = (dir: string, run: ClipRun) => join(dir, 'clip-runs', run.id);

test('清理：过了保留期的录像原文件被删掉，剪好的短片和逐字稿保留；之后不能再重新剪辑', async () => {
  const dir = newDir();
  const { deps } = fakeDeps();
  const s = service(deps, dir);
  const run = await toReview(s);
  s.render(run, [run.candidates[0].id]);
  await s.idle(run);
  assert.ok(existsSync(join(runDir(dir, run), 'source.mp4')));
  const expires = Date.parse(s.sourceExpiresAt(run)!);
  assert.ok(Math.abs(expires - (Date.parse(run.updatedAt) + 7 * DAY)) < 1000);

  assert.deepEqual(s.sweep(Date.now() + 6 * DAY), { sources: 0, uploads: 0, freedBytes: 0 }, '没到期不动');
  const stamp = run.updatedAt;
  const swept = s.sweep(Date.now() + 8 * DAY);
  assert.equal(swept.sources, 1);
  assert.ok(swept.freedBytes > 0);
  assert.equal(existsSync(join(runDir(dir, run), 'source.mp4')), false);
  assert.ok(s.clipPath(run, run.candidates[0].id), '短片还在');
  assert.ok(s.lines(run).length > 0, '逐字稿还在');
  assert.equal(run.updatedAt, stamp, '清理不算有动静');
  assert.equal(s.sourceExpiresAt(run), null);
  assert.equal(s.sweep(Date.now() + 9 * DAY).sources, 0, '不会重复清');

  assert.throws(() => s.adjust(run, run.candidates[0].id, { end: run.candidates[0].end + 10 }), /已经清理/);
  s.adjust(run, run.candidates[0].id, { title: '只改标题' });
  assert.equal(run.candidates[0].title, '只改标题');

  // 重启后仍然记得已经清理过
  const again = service(fakeDeps().deps, dir).get('chat-0001', 'call-1')!;
  assert.ok(again.source!.removedAt);
});

test('清理：等选片时录像过期，就不能再生成片段了', async () => {
  const { deps } = fakeDeps();
  const s = service(deps);
  const run = await toReview(s);
  s.sweep(Date.now() + 8 * DAY);
  assert.throws(() => s.render(run, [run.candidates[0].id]), /已经清理/);
});

test('清理：传到一半超过一天没继续的上传被删掉；一天内的保留', async () => {
  const dir = newDir();
  const s = service(fakeDeps().deps, dir);
  const run = create(s);
  s.startUpload(run, 'live.mp4', PART * 3);
  s.putPart(run, 0, Buffer.alloc(PART));
  assert.equal(s.sweep(Date.now() + 3_600_000).uploads, 0);
  assert.deepEqual(run.upload!.received, [0]);
  const swept = s.sweep(Date.now() + 2 * DAY);
  assert.equal(swept.uploads, 1);
  assert.equal(swept.freedBytes, PART);
  assert.equal(run.upload, undefined);
  assert.equal(existsSync(join(runDir(dir, run), 'parts')), false);
  s.startUpload(run, 'live.mp4', PART * 3);   // 还可以重新上传
  assert.deepEqual(run.upload!.received, []);
});

test('清理：取消任务时立刻删掉录像；正在处理的任务不会被清', async () => {
  const dir = newDir();
  const s = service(fakeDeps().deps, dir);
  const run = await toReview(s);
  s.cancel(run);
  assert.equal(existsSync(join(runDir(dir, run), 'source.mp4')), false);
  assert.equal(readdirSync(runDir(dir, run)).some((f) => f.startsWith('audio-')), false);

  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const busy = fakeDeps();
  const original = busy.deps.asr.transcribe;
  busy.deps.asr = { transcribe: async (req) => { await gate; return original(req); } };
  const dir2 = newDir();
  const s2 = service(busy.deps, dir2);
  const running = create(s2);
  await upload(s2, running);
  s2.confirm(running);
  assert.equal(s2.sweep(Date.now() + 30 * DAY).sources, 0);
  assert.ok(existsSync(join(runDir(dir2, running), 'source.mp4')));
  release();
  await s2.idle(running);
});

test('确认识别时可以修改品牌名关键词，识别每一段时都作为热词传给语音识别', async () => {
  const seen: (string[] | undefined)[] = [];
  const { deps } = fakeDeps();
  const inner = deps.asr;
  deps.asr = { transcribe(req) { seen.push(req.hotwords); return inner.transcribe(req); } };
  const s = service(deps);
  const run = s.create({ chatId: 'chat-0001', visitorId: 'v1', toolCallId: 'call-kw', input: { criteria: '', requirements: '', keywords: ['韩树'] } });
  await upload(s, run);
  s.confirm(run, '韩束，金刚侠面膜');
  assert.deepEqual(run.input.keywords, ['韩束', '金刚侠面膜']);
  await s.idle(run);
  assert.equal(run.status, 'WAITING_REVIEW');
  assert.ok(seen.length > 0);
  assert.ok(seen.every((h) => JSON.stringify(h) === JSON.stringify(['韩束', '金刚侠面膜'])));
});
