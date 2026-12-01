import { ToolService } from './tools/service.ts';
import { viewToolAssets } from './tools/view.ts';
import { registry } from './metrics/registry.ts';
// Agent 对任务的"看"和"改"：任务动态、查询、提出修改、调整切片、访客隔离。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { createAsr } from './clip/asr.ts';
import { ClipService } from './clip/service.ts';
import { createMockText, type Models } from './detail/models.ts';
import { DetailService } from './detail/service.ts';
import { recordsToMessages } from './history.ts';
import { buildDigest, handleTool, listTasks, taskSources, type Services } from './tasks.ts';
import { VideoService } from './video/service.ts';

const png = () => sharp({ create: { width: 320, height: 320, channels: 3, background: '#cccccc' } }).png().toBuffer();
const chat = { chatId: 'chat-0001', visitorId: 'v1' };

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'lingji-tasks-'));
  const imageCalls: string[] = [];
  const models: Models = { mock: false, text: createMockText(), image: { async generate(req) { imageCalls.push(req.prompt.split('\n')[0]); return png(); } } };
  const s: Services = {
    tools: new ToolService(dir, true),
    details: new DetailService(dir, models),
    videos: new VideoService(dir, { mock: false, async submit() { return { taskId: 't' }; }, async query() { return { state: 'succeeded', data: Buffer.from('mp4') }; } }, { pollMs: 5 }),
    clips: new ClipService(dir, {
      mock: false, asr: createAsr(true), text: createMockText(),
      media: { async probe() { return { durationSec: 400, width: 1280, height: 720 }; }, async extractAudio(_f, _s, _d, out) { writeFileSync(out, 'a'); }, async renderClip(req) { writeFileSync(join(req.cwd, req.out), 'mp4'); } },
    }, { partSize: 1024, concurrency: 1 }),
  };
  return { s, imageCalls, metrics: registry(dir) };
}

async function finishedDetail(s: Services) {
  const run = await s.details.create({ ...chat, toolCallId: 'd1', input: { product: '保温杯', sellingPoints: '保温', requirements: '' }, loadSourceImages: async () => [await png()] });
  await s.details.idle(run);
  // 演示用的规划会先追问一次：按现有信息继续
  if (run.status === 'WAITING_INPUT') { s.details.answer(run, {}); await s.details.idle(run); }
  s.details.approve(run, run.pages!.map((p) => ({ prompt: p.prompt, copy: p.copy })));
  await s.details.idle(run);
  assert.equal(run.status, 'COMPLETED');
  return run;
}
async function reviewedClip(s: Services) {
  const run = s.clips.create({ ...chat, toolCallId: 'c1', input: { criteria: '', requirements: '' } });
  s.clips.startUpload(run, 'live.mp4', 1024);
  s.clips.putPart(run, 0, Buffer.alloc(1024));
  await s.clips.finishUpload(run);
  s.clips.confirm(run);
  await s.clips.idle(run);
  assert.equal(run.status, 'WAITING_REVIEW');
  return run;
}

test('任务动态：按创建顺序编号，写明每张图的状态；只包含本会话的任务；没有任务时为空', async () => {
  const { s } = await setup();
  assert.equal(buildDigest(listTasks(s, chat)), '');
  await finishedDetail(s);
  await new Promise((r) => setTimeout(r, 5));
  await reviewedClip(s);
  const digest = buildDigest(listTasks(s, chat));
  assert.match(digest, /^\[任务动态\]\nT1 智能商详「保温杯」：已完成。共 6 张：1\.首图：一眼看懂是什么（质检通过）/);
  assert.match(digest, /T2 直播切片「live\.mp4」：等用户在卡片里选片/);
  assert.match(digest, /\[\/任务动态\]$/);
  assert.equal(listTasks(s, { chatId: 'chat-other', visitorId: 'v1' }).length, 0);
  assert.equal(listTasks(s, { chatId: 'chat-0001', visitorId: 'v2' }).length, 0);
});

test('任务动态不会出现在历史消息里', () => {
  const messages = recordsToMessages([{ type: 'event', event: { seq: 1, type: 'user/message', data: { id: 'u1', source: { kind: 'user' }, content: [{ type: 'text', text: '[任务动态]\nT1 智能商详「x」：已完成\n[/任务动态]\n[功能：智能商详] 第三张怎么样' }] } } }]);
  assert.deepEqual(messages[0].parts, [{ type: 'text', text: '第三张怎么样' }]);
  assert.equal((messages[0] as any).metadata.feature, '智能商详');
});

test('查询：返回每张图的文字和质检结论；编号不存在时说明可用的编号', async () => {
  const { s } = await setup();
  await finishedDetail(s);
  const detail = handleTool(s, chat, 'get_task_detail', { task: 't1' }) as any;
  assert.equal(detail.ok, true);
  assert.equal(detail.pages.length, 6);
  assert.equal(detail.pages[2].page, 3);
  assert.ok(Array.isArray(detail.pages[2].copyOnImage));
  assert.match(String((handleTool(s, chat, 'get_task_detail', { task: 'T9' }) as any).error), /可用的编号是 T1/);
  assert.match(String((handleTool(s, { chatId: 'chat-other', visitorId: 'v1' }, 'get_task_detail', { task: 'T1' }) as any).error), /还没有任何任务/);
});

test('改图：Agent 只能提出修改，不会重新生成；用户确认后只重做这一张', async () => {
  const { s, imageCalls, metrics } = await setup();
  const run = await finishedDetail(s);
  const before = imageCalls.length;
  const result = handleTool(s, chat, 'request_detail_edit', { task: 'T1', page: 3, copy: '新标题\n新卖点' }) as any;
  assert.equal(result.status, 'waiting_for_user');
  await s.details.idle(run);
  assert.equal(imageCalls.length, before, '提出修改不会花钱');
  assert.deepEqual(run.pages![2].copy.includes('新标题'), false, '确认之前内容不变');
  assert.match(buildDigest(listTasks(s, chat)), /有修改在等用户确认：第 3 张/);

  // 同一张再提一次，顶掉上一条
  handleTool(s, chat, 'request_detail_edit', { task: 'T1', page: 3, copy: '最终标题' });
  assert.equal(run.proposals!.length, 1);
  s.details.applyProposal(run, run.proposals![0].id);
  await s.details.idle(run);
  assert.equal(imageCalls.length, before + 1, '只重新生成了一张');
  assert.deepEqual(run.pages![2].copy, ['最终标题']);
  assert.equal(run.images[2].version, 2);
  const versions = metrics.versions().filter(v => v.taskId === run.id);
  assert.equal(new Set(versions.map(v => v.versionId)).size, 1);
  assert.deepEqual(versions.map(v => v.revision), [0, 1]);
  assert.equal(run.proposals!.length, 0);
  assert.equal(run.status, 'COMPLETED');
});

test('改图：页码越界、没给内容、任务类型不对，都返回看得懂的原因；放弃修改不产生任何变化', async () => {
  const { s, imageCalls } = await setup();
  const run = await finishedDetail(s);
  await reviewedClip(s);
  assert.match(String((handleTool(s, chat, 'request_detail_edit', { task: 'T1', page: 9, copy: 'x' }) as any).error), /一共 6 张/);
  assert.match(String((handleTool(s, chat, 'request_detail_edit', { task: 'T1', page: 1 }) as any).error), /没有说明要改成什么/);
  assert.match(String((handleTool(s, chat, 'request_detail_edit', { task: 'T2', page: 1, copy: 'x' }) as any).error), /直播切片任务/);
  handleTool(s, chat, 'request_detail_edit', { task: 'T1', page: 1, prompt: '换成暖色调' });
  const calls = imageCalls.length;
  s.details.dismissProposal(run, run.proposals![0].id);
  assert.equal(run.proposals!.length, 0);
  assert.equal(imageCalls.length, calls);
});

test('调整切片：时间对齐到完整的句子；剪好的片段会重新剪辑；片段编号不存在时说明原因', async () => {
  const { s } = await setup();
  const run = await reviewedClip(s);
  const first = run.candidates[0];
  const moved = handleTool(s, chat, 'adjust_live_clip', { task: 'T1', clip: first.id, endSec: first.end + 7, title: '新标题' }) as any;
  assert.equal(moved.ok, true);
  assert.equal(run.candidates[0].title, '新标题');
  assert.ok(run.candidates[0].end > first.start + 30);
  const lines = s.clips.lines(run);
  assert.ok(lines.some((l) => l.end === run.candidates[0].end), '结束时间落在一句话的结尾');
  assert.match(String((handleTool(s, chat, 'adjust_live_clip', { task: 'T1', clip: 99 }) as any).error), /可用的编号/);
  assert.match(String((handleTool(s, chat, 'adjust_live_clip', { task: 'T1', clip: first.id, startSec: 100, endSec: 50 }) as any).error), /晚于/);

  s.clips.render(run, [first.id]);
  await s.clips.idle(run);
  assert.equal(run.status, 'COMPLETED');
  const again = handleTool(s, chat, 'adjust_live_clip', { task: 'T1', clip: first.id, startSec: run.candidates[0].start + 6 }) as any;
  assert.match(again.message, /重新剪辑/);
  await s.clips.idle(run);
  assert.equal(run.status, 'COMPLETED');
  const detail = handleTool(s, chat, 'get_task_detail', { task: 'T1' }) as any;
  assert.ok(detail.clips[0].transcript.length > 10, '能看到片段里主播说的话');
});

test('素材工具沿用本会话任务的图，幂等创建和确认，草稿仅在任务动态可见', async () => {
  const { s } = await setup();
  const tools = s.tools!;
  const args = { tool: 'crop', toolCallId: 'crop-1', imageSource: 'T1 原图' };
  const load = async () => taskSources(s, chat, 'T1', 1);
  await assert.rejects(tools.draft(chat, args, load), /没有找到输入图片/);
  assert.equal(tools.records.size, 0);
  await finishedDetail(s);
  const [a,b] = await Promise.all([tools.draft(chat,args,load), tools.draft(chat,args,load)]);
  assert.equal(a.id,b.id);
  assert.equal(tools.records.size,1);
  assert.deepEqual(tools.sourceImages(a), await load());
  assert.equal(tools.list(chat.visitorId).length,0);
  assert.deepEqual(viewToolAssets([a]),[]);
  assert.match(buildDigest(listTasks(s,chat)), /T2 素材工具.*待确认/);
  for (const other of [{...chat,chatId:'other'}, {...chat,visitorId:'other'}]) {
    assert.deepEqual(taskSources(s, other, 'T2', 1), []);
    assert.equal(handleTool(s, other,'get_task_detail',{task:'T2'}).ok,false);
  }
  assert.throws(() => tools.get('other',a.id), /记录不存在/);
  const resultImage = await sharp(await png()).resize(160).png().toBuffer();
  const body = {params:{}, outputs:['data:image/png;base64,' + resultImage.toString('base64')]};
  const confirmed = await Promise.all([tools.confirm(chat.visitorId,a.id,body), tools.confirm(chat.visitorId,a.id,body)]);
  assert.equal(confirmed[0],confirmed[1]);
  assert.equal(tools.list(chat.visitorId).length,1);
  const detail = handleTool(s, chat,'get_task_detail',{task:'T2'});
  assert.equal(detail.status,'已完成');
  assert.equal(detail.resultCount,1);
  assert.deepEqual(detail.params,{});
  assert.deepEqual(taskSources(s,chat,'T2',1),[resultImage]);
  assert.equal(viewToolAssets(confirmed)[0].chatId,chat.chatId);
  const next = await tools.draft(chat,{...args,toolCallId:'later'},load);
  tools.delete(chat.visitorId,a.id);
  const persisted = new ToolService(join(tools.root,'..'),true);
  assert.equal(listTasks({...s,tools:persisted},chat).find(t=>t.run.id===next.id)?.ref,'T3');
});

test('上传取最近 N 张按先后排序，普通入口沿用原顺序',async()=>{
  const {loadRecentImages}=await import('./history.ts');
  const records=[['a','b'],['c','d']].map(ids=>({event:{type:'user/message',data:{source:{kind:'user'},content:ids.map(attachmentId=>({type:'image',attachment:{attachmentId}}))}}}));
  const dsh={rpc:async(method:string,args:any)=>method==='session/page'?{records}:{data:Buffer.from(args.request.attachment.attachmentId).toString('base64')}};
  const load=async(sorted:boolean)=>(await loadRecentImages(dsh as any,'session',3,sorted)).map(b=>b.toString());
  assert.deepEqual(await load(true),['b','c','d']);assert.deepEqual(await load(false),['c','d','a']);
});
