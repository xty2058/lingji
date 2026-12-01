// 重点测会多花钱的地方：视频一条几十块，重复提交一次就是真金白银。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { ModelHttpError } from '../detail/errors.ts';
import { createVideoModel, type VideoModel, type VideoQuery } from './provider.ts';
import { VideoService } from './service.ts';
import { estimateUnits } from './types.ts';

const png = () => sharp({ create: { width: 320, height: 320, channels: 3, background: '#cccccc' } }).png().toBuffer();
const newDir = () => mkdtempSync(join(tmpdir(), 'lingji-video-'));
const timeout = () => Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' });
const VIDEO = Buffer.from('fake-mp4');

interface Fake { submitFailure?: (call: number) => Error | undefined; answers?: (call: number, id: { taskId?: string; requestId: string }) => VideoQuery }
function fakeModel(options: Fake = {}) {
  const calls = { submit: [] as string[], query: [] as Array<{ taskId?: string; requestId: string }> };
  const model: VideoModel = {
    mock: false,
    async submit(req) {
      calls.submit.push(req.requestId);
      const failure = options.submitFailure?.(calls.submit.length);
      if (failure) throw failure;
      return { taskId: `task-${calls.submit.length}` };
    },
    async query(id) {
      calls.query.push(id);
      return options.answers?.(calls.query.length, id) ?? { state: 'succeeded', data: VIDEO, durationSec: 15, billedUnits: 25.5 };
    },
  };
  return { model, calls };
}

const args = (toolCallId = 'call-1') => ({ chatId: 'chat-0001', visitorId: 'v1', toolCallId, input: { title: '保温杯', description: '316 不锈钢' }, loadSourceImages: async () => [await png()] });
const SETTINGS = { duration: 15, ratio: '9:16', resolution: '720p' };
const service = (model: VideoModel, dir = newDir()) => new VideoService(dir, model, { pollMs: 5, deadlineMs: 300 });

test('确认之前不调用视频模型；确认后提交一次、轮询、存下视频', async () => {
  const { model, calls } = fakeModel({ answers: (n) => (n < 3 ? { state: 'processing' } : { state: 'succeeded', data: VIDEO, durationSec: 15, billedUnits: 25.5 }) });
  const s = service(model);
  const run = await s.create(args());
  assert.equal(run.status, 'WAITING_CONFIRM');
  assert.equal(calls.submit.length, 0);
  s.confirm(run, SETTINGS);
  await s.idle(run);
  assert.equal(run.status, 'COMPLETED');
  assert.equal(calls.submit.length, 1);
  assert.equal(calls.query.at(-1)!.taskId, 'task-1');
  assert.equal(run.billedUnits, 25.5);
  assert.equal(s.videoPath(run)!.size, VIDEO.length);
  assert.throws(() => s.confirm(run, SETTINGS), /等待确认/);
});

test('同一次工具调用只建一个任务；没有商品图时不能提交', async () => {
  const { model, calls } = fakeModel();
  const s = service(model);
  const [a, b] = await Promise.all([s.create(args()), s.create(args())]);
  assert.equal(a.id, b.id);
  const empty = await s.create({ ...args('call-2'), loadSourceImages: async () => [] });
  assert.equal(empty.error?.code, 'NO_PRODUCT_IMAGE');
  assert.throws(() => s.resume(empty), /没有商品图/);
  assert.equal(calls.submit.length, 0);
});

test('规格不合法、确认前取消，都不会提交', async () => {
  const { model, calls } = fakeModel();
  const s = service(model);
  const run = await s.create(args());
  assert.throws(() => s.confirm(run, { ...SETTINGS, duration: 20 }), /不合法/);
  s.cancel(run);
  assert.equal(run.status, 'CANCELED');
  assert.equal(calls.submit.length, 0);
});

test('提交超时：不重发，凭自己的编号查询；查到成功就取回，全程只提交一次', async () => {
  const { model, calls } = fakeModel({ submitFailure: (n) => (n === 1 ? timeout() : undefined) });
  const s = service(model);
  const run = await s.create(args());
  s.confirm(run, SETTINGS);
  await s.idle(run);
  assert.equal(run.status, 'COMPLETED');
  assert.equal(calls.submit.length, 1);
  assert.equal(calls.query[0].taskId, undefined, '没拿到上游编号，只能用自己的编号查');
  assert.equal(calls.query[0].requestId, calls.submit[0]);
});

test('提交超时且上游查无此任务：判定没送达；用户重试才再次提交', async () => {
  const { model, calls } = fakeModel({ submitFailure: (n) => (n === 1 ? timeout() : undefined), answers: (n) => (n === 1 ? { state: 'not_found' } : { state: 'succeeded', data: VIDEO }) });
  const s = service(model);
  const run = await s.create(args());
  s.confirm(run, SETTINGS);
  await s.idle(run);
  assert.equal(run.status, 'FAILED');
  assert.equal(run.error?.code, 'NOT_DELIVERED');
  assert.equal(calls.submit.length, 1, '没有自动重新提交');
  s.resume(run);
  await s.idle(run);
  assert.equal(run.status, 'COMPLETED');
  assert.equal(calls.submit.length, 2);
  assert.notEqual(calls.submit[0], calls.submit[1], '重新提交用新的编号');
});

test('余额不足等明确拒绝：任务失败并说明不计费；修好后重试会重新提交', async () => {
  let broken = true;
  const { model, calls } = fakeModel({ submitFailure: () => (broken ? new ModelHttpError(429, 1102, 'Account balance not enough') : undefined) });
  const s = service(model);
  const run = await s.create(args());
  s.confirm(run, SETTINGS);
  await s.idle(run);
  assert.equal(run.status, 'FAILED');
  assert.match(run.error!.message, /1102/);
  assert.equal(calls.query.length, 0);
  broken = false;
  s.resume(run);
  await s.idle(run);
  assert.equal(run.status, 'COMPLETED');
});

test('等了很久还在生成：停下来但不算失败；继续只查询，不重新提交', async () => {
  let done = false;
  const { model, calls } = fakeModel({ answers: () => (done ? { state: 'succeeded', data: VIDEO } : { state: 'processing' }) });
  const s = service(model);
  const run = await s.create(args());
  s.confirm(run, SETTINGS);
  await s.idle(run);
  assert.equal(run.status, 'INTERRUPTED');
  assert.equal(run.error?.code, 'STILL_PROCESSING');
  done = true;
  s.resume(run);
  await s.idle(run);
  assert.equal(run.status, 'COMPLETED');
  assert.equal(calls.submit.length, 1);
});

test('服务重启：正在生成的任务标为中断；继续只查询，不重新提交', async () => {
  const dir = newDir();
  const first = fakeModel({ answers: () => ({ state: 'processing' }) });
  const a = new VideoService(dir, first.model, { pollMs: 5, deadlineMs: 60_000 });
  const run = await a.create(args());
  a.confirm(run, SETTINGS);
  while (!run.request?.taskId) await new Promise((r) => setTimeout(r, 5));

  const second = fakeModel();
  const b = service(second.model, dir);
  const restored = b.get('chat-0001', 'call-1')!;
  assert.equal(restored.status, 'INTERRUPTED');
  b.resume(restored);
  await b.idle(restored);
  assert.equal(restored.status, 'COMPLETED');
  assert.equal(second.calls.submit.length, 0, '重启后没有重新提交');
  assert.equal(second.calls.query[0].taskId, 'task-1');
});

test('上游任务失败（如内容审核）：任务失败，重试会重新提交', async () => {
  const { model, calls } = fakeModel({ answers: (n) => (n === 1 ? { state: 'failed', message: '触发内容安全策略' } : { state: 'succeeded', data: VIDEO }) });
  const s = service(model);
  const run = await s.create(args());
  s.confirm(run, SETTINGS);
  await s.idle(run);
  assert.equal(run.status, 'FAILED');
  assert.match(run.error!.message, /内容安全/);
  s.resume(run);
  await s.idle(run);
  assert.equal(calls.submit.length, 2);
});

test('费用估算与可灵公布的单价一致', () => {
  assert.equal(estimateUnits({ duration: 15, ratio: '9:16', resolution: '720p' }), 25.5);
  assert.equal(estimateUnits({ duration: 30, ratio: '9:16', resolution: '1080p' }), 60);
});

const fixture = {
 "code": 0, "message": "SUCCEED", "request_id": "966ade47-8cab-417b-86ce-15e3617de15c",
 "data": {
  "id": "954282764000826586",
  "external_id": "c9840921-5934-4daa-a1ce-28a55a2a2f5c",
  "status": "succeed",
  "outputs": [ { "type": "video", "url": "https://v4-fdl.kechuangai.com/ksc2/…", "duration": 15 } ],
  "billing": [ { "charge_type": "unit", "amount": "25.5", "package_type": "video" } ],
  "create_time": 1795662851800, "update_time": 1795663279087
 }
};

test('可灵接入：请求格式、带上自己的编号、按两种编号查询、查无此任务', async () => {
  const seen: any = { queries: [] as string[] };
  const server = createServer((req, res) => {
    const send = (status: number, body: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.method === 'POST' && req.url === '/solutions/e-commerce/goods_studio') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => { seen.auth = req.headers.authorization; seen.body = JSON.parse(raw); send(200, { code: 0, data: { task_id: fixture.data.id, status: 'submitted' } }); });
    } else if (req.url?.startsWith('/solutions?')) {
      seen.queries.push(req.url);
      if (req.url.includes('nobody')) return send(400, { code: 1201, message: 'Task not found by id/external id: nobody' });
      if (req.url.includes('external_task_ids=empty')) return send(200, { code: 0, data: [] });
      send(200, seen.queries.length < 2 ? {...fixture,data:{...fixture.data,status:'processing',outputs:[]}} : fixture);
    } else send(404, {});
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any, init?: any) => (String(input) === fixture.data.outputs[0].url ? new Response(new Uint8Array(VIDEO)) : realFetch(input, init))) as typeof fetch;
  const saved = { ...process.env };
  process.env.VIDEO_API_KEY = 'test-key';
  process.env.VIDEO_BASE_URL = `http://127.0.0.1:${(server.address() as any).port}`;
  delete process.env.VIDEO_MOCK; delete process.env.DETAIL_MOCK;
  try {
    const model = createVideoModel();
    const image = await png();
    const { taskId } = await model.submit({ requestId: 'req-9', title: '保温杯', description: '316 不锈钢', images: [image], settings: { duration: 15, ratio: '9:16', resolution: '720p' } });
    assert.equal(taskId, fixture.data.id);
    assert.equal(seen.auth, 'Bearer test-key');
    assert.deepEqual(seen.body.contents.map((c: any) => c.type), ['ref_image', 'goods_title', 'goods_description']);
    assert.equal(seen.body.contents[0].url, image.toString('base64'));
    assert.deepEqual(seen.body.settings, { resolution: '720p', aspect_ratio: '9:16', duration: 15 });
    assert.equal(seen.body.options.external_task_id, 'req-9');
    assert.deepEqual(await model.query({ taskId, requestId: 'req-9' }), { state: 'processing' });
    const done = await model.query({ taskId, requestId: 'req-9' });
    assert.equal(done.state, 'succeeded');
    assert.deepEqual(done,{state:'succeeded',data:VIDEO,durationSec:15,billedUnits:25.5});
    assert.match(seen.queries[0], /task_ids=954282764000826586/);
    assert.deepEqual(await model.query({ requestId: 'nobody' }), { state: 'not_found' });
    assert.deepEqual(await model.query({ requestId: 'empty' }), { state: 'not_found' });
    assert.match(seen.queries.at(-1), /external_task_ids=empty/);
  } finally {
    globalThis.fetch = realFetch; server.close();
    for (const k of ['VIDEO_API_KEY', 'VIDEO_BASE_URL', 'VIDEO_MOCK', 'DETAIL_MOCK']) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
});

test('商品成片实测响应内存回放，兼容旧字段和数组', async t => {
  const saved = {...process.env};
  t.after(() => { process.env = saved; });
  Object.assign(process.env,{VIDEO_API_KEY:'test',VIDEO_BASE_URL:'https://fixture.invalid',VIDEO_MOCK:'0',DETAIL_MOCK:'0'});
  for (const legacy of [false,true]) {
    let polls = 0;
    const mock = t.mock.method(globalThis,'fetch', async (url:string, init:RequestInit) => {
      if (init?.method === 'POST') return Response.json({code:0,data:legacy ? {id:fixture.data.id} : {task_id:fixture.data.id}});
      if (url === fixture.data.outputs[0].url) return new Response(new Uint8Array(VIDEO));
      assert.equal(new URL(url).searchParams.get('external_task_ids'),fixture.data.external_id);
      if (++polls === 1) return Response.json({...fixture,data:{...fixture.data,status:'processing'}});
      return Response.json(legacy ? {...fixture,data:[{...fixture.data,status:'succeeded'}]} : fixture);
    });
    const model = createVideoModel();
    const id = {requestId:fixture.data.external_id};
    assert.equal((await model.submit({...id,title:'商品',description:'',images:[await png()],settings:{resolution:'720p',ratio:'9:16',duration:15}})).taskId,fixture.data.id);
    assert.deepEqual(await model.query(id),{state:'processing'});
    assert.deepEqual(await model.query(id),{state:'succeeded',data:VIDEO,durationSec:15,billedUnits:25.5});
    mock.mock.restore();
  }
});
