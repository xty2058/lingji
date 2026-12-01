import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { ToolService } from './service.ts';
import { viewRun, viewToolAssets } from './view.ts';
import { browser, names, type Run, type Tool } from './types.ts';
import { ModelHttpError } from '../detail/errors.ts';
import { configured, processJob, queryable } from './providers.ts';

const bytes = await sharp({ create: { width: 512, height: 512, channels: 4, background: '#abcdef80' } })
  .png()
  .toBuffer();
const image = 'data:image/png;base64,' + bytes.toString('base64');
const params: Partial<Record<Tool, object>> = {
  expand: { top: 1.5, left: 1, bottom: 1, right: 1 },
  'detail-draft':{product:'水果',facts:'红色'},
  upscale: { factor: 2 },
  'pose-variation': { poses: ['侧身', '转身'] },
  'garment-detail': { details: ['袖口'] },
  'image-to-video': { duration: 5 },
  'change-background': { prompt: '室外' },
};
function body(tool: Tool) {
  return {
    tool,
    params: params[tool] ?? {},
    images: ['try-on', 'image-test'].includes(tool) ? [image, image] : [image],
    ...(browser.has(tool) ? { outputs: [image] } : {}),
  };
}
async function finished(run: Run) {
  for (let i = 0; i < 500 && run.status === 'running'; i++) await delay(10);
  assert.notEqual(run.status, 'running');
}
function directory(t: { after(fn: () => void): void }) {
  const dir = mkdtempSync(join(tmpdir(), 'tools-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test('所有工具的演示、文件、缩略图、浏览器结果直存及资产分组', async (t) => {
  let calls = 0;
  const s = new ToolService(directory(t), true, (ctx) => {
    calls++;
    return processJob(ctx);
  });
  for (const tool of Object.keys(names) as Tool[]) {
    const before = calls,
      run = await s.create('alice', body(tool));
    await finished(run);
    assert.equal(run.status, 'succeeded', JSON.stringify(run.error));
    if (browser.has(tool)) {
      assert.equal(before, calls);
      assert.deepEqual((await s.file('alice', run.id, 'outputs', 0, false)).data, bytes);
    }
    assert.equal(viewRun(run).mock, true);
    assert.equal('visitorId' in viewRun(run), false);
    const [group] = viewToolAssets([run]);
    if (tool === 'image-test') {
      assert.equal(group, undefined);
      assert.equal(run.result && 'items' in run.result && run.result.items.length, 2);
      continue;
    }
    assert.equal(group.type, 'tool');
    assert.equal(group.chatId, null);
    assert.equal(group.toolId, tool);
    if (tool === 'image-to-video') assert.equal(group.videos.length, 1);
    else {
      assert.equal(group.images[0].passed, null);
      assert.equal((await s.file('alice', run.id, 'outputs', 0, true)).mime, 'image/webp');
    }
    assert.throws(() => s.action('bob', run.id, 'retry'), { status: 404 });
    await assert.rejects(s.file('bob', run.id, 'inputs', 0, false), { status: 404 });
    assert.throws(() => s.delete('bob', run.id), { status: 404 });
  }
  assert.deepEqual(s.list('bob'), []);
  assert.equal((await s.points({ image })).points.length, 3);
});
test('小图在提交前拒绝', async (t) => {
  const data = await sharp(bytes).resize(511).png().toBuffer();
  await assert.rejects(
    new ToolService(directory(t), true).create('alice', {
      ...body('expand'),
      images: ['data:image/png;base64,' + data.toString('base64')],
    }),
    { status: 400 },
  );
});
test('提交超时不重发，主动 retry 才提交；明确拒绝没有计费', async (t) => {
  let calls = 0;
  const s = new ToolService(directory(t), true, async () => {
    if (++calls === 1) throw new DOMException('timeout', 'TimeoutError');
    throw new ModelHttpError(403);
  });
  const run = await s.create('alice', body('expand'));
  await finished(run);
  assert.equal(run.status, 'uncertain');
  assert.equal(run.error?.billed, 'unknown');
  assert.throws(() => s.action('alice', run.id, 'resume'), { status: 409 });
  assert.equal(calls, 1);
  s.action('alice', run.id, 'retry');
  await finished(run);
  assert.equal(run.status, 'failed');
  assert.equal(run.error?.billed, 'no');
  assert.equal(calls, 2);
});
test('启动恢复已有任务号，只查询该任务', async (t) => {
  const dir = directory(t);
  const s = new ToolService(dir, true, async ({ job, save }) => {
    job.taskId = 'accepted';
    save();
    throw new Error('查询中断');
  });
  const run = await s.create('alice', body('expand'));
  await finished(run);
  assert.equal(run.status, 'interrupted');
  writeFileSync(join(dir, 'tool-runs', run.id, 'run.json'), JSON.stringify({ ...run, status: 'running' }));
  const restarted = new ToolService(dir, true, async ({ job, resume }) => {
    assert.equal(resume, true);
    assert.equal(job.taskId, 'accepted');
    return { data: bytes };
  });
  assert.equal(restarted.get('alice', run.id).status, 'interrupted');
  const resumed = restarted.action('alice', run.id, 'resume');
  await finished(resumed);
  assert.equal(resumed.status, 'succeeded');
});
test('多图部分失败保留成功结果和失败说明', async (t) => {
  const s = new ToolService(directory(t), true, async ({ job }) => {
    if (job.label === '侧身') throw new ModelHttpError(400);
    return { data: bytes };
  });
  const run = await s.create('alice', body('pose-variation'));
  await finished(run);
  assert.equal(run.status, 'failed');
  assert.deepEqual(viewRun(run).items?.map(i => i.status), ['failed','succeeded']);
  assert.equal(run.outputs.length, 1);
  assert.match(run.error!.message, /侧身/);
});

test('扩图确认并发到达时只启动一次处理，重启后仍识别原工具调用', async t => {
  const dir = directory(t);
  let calls = 0;
  const service = new ToolService(dir, true, async () => {
    calls++;
    return {data: bytes};
  });
  const chat = {chatId:'chat', visitorId:'visitor'};
  const args = {tool:'expand', toolCallId:'call', imageSource:'上传', note:'上下各扩 1.5 倍'};
  const draft = await service.draft(chat, args, async () => [bytes]);
  assert.deepEqual(draft.params, {top:1.5, bottom:1.5});
  assert.equal(calls, 0);
  await assert.rejects(service.confirm('visitor', draft.id, {params:{}}), /扩图比例/);
  assert.equal(service.get('visitor', draft.id).status, 'draft');
  const body = {params:{...draft.params, left:1, right:1}};
  const [run] = await Promise.all([service.confirm('visitor', draft.id, body),service.confirm('visitor', draft.id, body)]);
  await finished(run);
  assert.equal(calls, 1);
  const reopened = new ToolService(dir, true);
  const original = await reopened.draft(chat, args, async () => assert.fail('重复调用无需重新加载素材'));
  assert.equal(original.id, run.id);
  assert.equal(original.status, 'succeeded');
});

test('逐张恢复、重试和重启前尚未提交的图片',async t => {
  const dir = directory(t);
  const calls: string[] = [];
  const s = new ToolService(dir,true,async ({job}) => {
    calls.push(job.label);
    if (job.label === '转身') { job.taskId='up'; throw new Error(); }
    return {data:bytes};
  });
  const run = await s.create('a',body('pose-variation'));
  assert.throws(() => s.delete('a',run.id),{status:409});
  await finished(run);
  assert.equal(run.status,'interrupted');
  run.jobs.push({label:'未发',requestId:'pending'});
  writeFileSync(join(dir,'tool-runs',run.id,'run.json'),JSON.stringify(run));
  const again = new ToolService(dir,true,async ({resume,job}) => {
    calls.push((resume?'查':'发')+job.label); return {data:bytes};
  });
  await finished(again.action('a',run.id,'resume'));
  assert.equal(again.get('a',run.id).error?.billed,'no');
  assert.equal(again.get('a',run.id).jobs.at(-1)?.billed,'no');
  assert.deepEqual(viewRun(again.get('a',run.id)).items?.map(i=>i.status),['succeeded','succeeded','pending']);
  await finished(again.action('a',run.id,'retry'));
  assert.deepEqual(calls,['侧身','转身','查转身','发未发']);
  assert.throws(()=>again.action('a',run.id,'retry'),{status:409});
});
test('演示与真实任务隔离，坏记录跳过，草稿提示缺图',async t => {
  const dir = directory(t);
  const s = new ToolService(dir,true);
  const draft = await s.draft({visitorId:'a',chatId:'x'},{tool:'try-on',toolCallId:'c',imageSource:'上传'},async()=>[bytes]);
  assert.equal(viewRun(draft).missingInputs,1);
  for (const action of ['resume','retry'] as const) assert.throws(()=>s.action('a',draft.id,action),{status:409});
  const run = await s.create('a',body('upscale'));
  await finished(run);
  run.status='uncertain'; run.mock=false;
  for (const action of ['resume','retry'] as const) assert.throws(()=>s.action('a',run.id,action),/演示模式/);
  run.mock=true; run.jobs[0].done=false;
  s.mock=false;
  await finished(s.action('a',run.id,'retry'));
  assert.equal(run.status,'succeeded'); assert.ok(run.mock);
  writeFileSync(join(dir,'tool-runs',draft.id,'run.json'),'{');
  assert.equal(new ToolService(dir,true).list('a').length,1);
});
test('可灵配置和按自带编号查询的能力独立声明', () => {
  const previous = {...process.env};
  try {
    process.env.IMAGE_API_KEY='test';
    process.env.PUBLIC_BASE_URL='https://fixture.invalid';
    for (const tool of ['try-on','image-to-video'] as const) {
      process.env.IMAGE_API_STYLE='json'; assert.equal(configured(tool),false);
      process.env.IMAGE_API_STYLE='kling'; assert.equal(configured(tool),true);
      const job = {label:'',requestId:'own',started:true,taskId:''};
      const run = {tool,jobs:[job]} as Run;
      assert.equal(queryable(run),tool === 'try-on'); job.taskId='upstream'; assert.equal(queryable(run),true);
    }
  } finally { process.env = previous; }
});
test('输入白名单、文本边界、像素与解码、无扩展和访客限流',async t => {
  const {validate,decode} = await import('./validation.ts');
  const service = new ToolService(directory(t),true);
  const check = (tool:Tool,p:object) => validate({...body(tool),params:{...body(tool).params,...p}});
  for (const [tool,p] of [['pose-variation',{poses:['长'.repeat(41)]}],['garment-detail',{details:['长'.repeat(41)]}],
    ['image-test',{product:'长'.repeat(101)}],['expand',{prompt:'长'.repeat(501)}],['expand',{top:1}]] as const)
    await assert.rejects(check(tool,p),{status:400});
  assert.deepEqual((await check('image-test',{product:'商品',hidden:123})).params,{product:'商品'});
  const png = async (w:number,h:number) => 'data:image/png;base64,'+(await sharp({create:{width:w,height:h,channels:3,background:'red'}}).png().toBuffer()).toString('base64');
  await assert.rejects(decode(await png(8193,1)),{status:400});
  await assert.rejects(decode('data:image/png;base64,'+bytes.subarray(0,bytes.length/2).toString('base64')),{status:400});
  for (const field of ['product','hints']) await assert.rejects(service.points({image,[field]:'长'.repeat(301)},'invalid'),{status:400});
  for(let i=0;i<10;i++) await service.points({image},'a');
  await assert.rejects(service.points({image},'a'),{status:429});
  assert.ok(await service.points({image},'b'));
});

test('试穿尺寸限制、高清修复参数与换背景权限提示', async t => {
  const {decode,validate} = await import('./validation.ts');
  const png = async (width:number,height:number) => 'data:image/png;base64,' + (await sharp({create:{width,height,channels:3,background:'blue'}}).png().toBuffer()).toString('base64');
  await assert.rejects(decode(await png(500,300),'try-on'),{status:400});
  const resized = await decode(await png(4096,1024),'try-on');
  assert.equal((await sharp(resized.data).metadata()).width,2048);
  assert.deepEqual((await validate(body('upscale'))).params,{resolution:'2k'});
  const s = new ToolService(directory(t),true,async () => {
    throw new ModelHttpError(404,'InvalidParameter','Model not exist.');
  });
  const run = await s.create('owner',body('change-background'));
  await finished(run);
  assert.equal(run.status,'failed');
  // 换背景已改用可灵出图：上游明确拒绝时按普通失败处理，未计费，不再提示去百炼开通
  assert.equal(run.error?.billed,'no');
  assert.ok(!run.error?.message.includes('百炼'));
});

test('文本模型返回无效内容时保留计费未知，测图日志带任务编号并截断', async t => {
  const previous = {...process.env};
  t.after(() => { process.env = previous; });
  Object.assign(process.env,{TEXT_API_KEY:'test',TEXT_BASE_URL:'https://fixture.invalid',TEXT_MODEL:'test'});
  const raw = '无法解析'.repeat(600);
  t.mock.method(globalThis,'fetch',async () => Response.json({choices:[{message:{content:raw}}]}));
  const warn = t.mock.method(console,'warn',() => {});
  const service = new ToolService(directory(t), false);
  const run = await service.create('owner',body('image-test'));
  await finished(run);
  assert.equal(run.status,'failed');
  assert.equal(run.error?.billed,'unknown');
  assert.match(run.error!.message,/模型已调用，可能产生少量费用/);
  assert.deepEqual(warn.mock.calls[0].arguments,['[bff] 测图结果无效',run.id,raw.slice(0,2000)]);
  await assert.rejects(service.points({image}),{billed:'unknown',message:/模型已调用，可能产生少量费用/});
});

test('第二张试穿图片上传失败时释放第一张，任务明确失败且未计费',async t => {
  const previous = {...process.env};
  t.after(() => {process.env = previous;});
  Object.assign(process.env,{OSS_REGION:'cn-beijing',OSS_BUCKET:'bucket',OSS_ACCESS_KEY_ID:'fake-id',OSS_ACCESS_KEY_SECRET:'fake-secret',OSS_ENDPOINT:'https://oss.invalid',IMAGE_API_STYLE:'kling',IMAGE_API_KEY:'fake'});
  const methods:string[]=[];
  t.mock.method(globalThis,'fetch', async (_url:URL,init:RequestInit) => {
    methods.push(init.method!);
    if (methods.length===2) return new Response('<Code>AccessDenied</Code><Message>fake-secret</Message>',{status:403});
    return new Response();
  });
  const service=new ToolService(directory(t),false);
  const run=await service.create('visitor',body('try-on'));
  await finished(run);
  assert.deepEqual(methods,['PUT','PUT','DELETE']);
  assert.equal(run.status,'failed');
  assert.equal(run.error?.billed,'no');
  assert.match(run.error!.message,/子账号权限不够/);
  assert.doesNotMatch(JSON.stringify(run),/fake-secret|x-oss-signature=/);
});

test('长图缩略图展示顶部一屏',async t=>{
  const service=new ToolService(directory(t),true);
  const color=async(background:string)=>'data:image/png;base64,'+(await sharp({create:{width:300,height:600,channels:3,background}}).png().toBuffer()).toString('base64');
  const run=await service.create('a',{...body('detail-draft'),images:[await color('red'),await color('blue')]});
  await finished(run);
  const {data}=await service.file('a',run.id,'outputs',0,true);
  const {data:pixels,info}=await sharp(data).removeAlpha().raw().toBuffer({resolveWithObject:true});
  assert.equal(info.width,480);
  assert.equal(info.height,640);
  const last=pixels.subarray(-3);
  assert.ok(last[0]>230 && last[2]<30);
});

test('旧版文本核对失败一次仍保存图片并返回核对状态', async t => {
  const previous = {...process.env};
  t.after(()=>{process.env=previous;});
  Object.assign(process.env,{DRAFT_CHECK_MODE:'legacy', IMAGE_API_STYLE:'kling', IMAGE_API_KEY:'fixture', TEXT_API_KEY:'fixture', TEXT_BASE_URL:'https://fixture.invalid'});
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{calls++; throw new Error('断连');});
  const service=new ToolService(directory(t),false,async()=>({data:bytes}));
  const run=await service.create('a',body('detail-draft'));
  await finished(run);
  assert.equal(calls,1);
  assert.equal(run.status,'succeeded');
  assert.equal(viewRun(run).outputs.length,1);
  assert.deepEqual(viewRun(run).result,{check:{error:'核对没有完成'}});
  assert.match(viewRun(run).checkBillingNote!,/单独计费/);
});
