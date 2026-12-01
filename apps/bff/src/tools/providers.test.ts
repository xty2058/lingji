import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { processJob } from './providers.ts';
import type { Run, Tool } from './types.ts';

async function exercise(base: string) {
  const previous = { base: process.env.IMAGE_EDIT_BASE_URL, key: process.env.IMAGE_EDIT_API_KEY };
  process.env.IMAGE_EDIT_BASE_URL = base;
  process.env.IMAGE_EDIT_API_KEY = 'test';
  try {
    for (const tool of ['expand', 'remove-watermark'] as Tool[]) {
      const run: Run = {
        id: 'test',
        visitorId: 'visitor',
        createdAt: '',
        updatedAt: '',
        status: 'running',
        outputs: [],
        jobs: [],
        tool,
        mock: false,
        params: { top: 2, left: 1, bottom: 1, right: 1, factor: 3 },
        inputs: [{ mime: 'image/png', file: 'in.png' }],
      };
      const job: Run['jobs'][number] = { label: tool, requestId: 'ours' };
      let saved = false;
      const output = await processJob({
        run,
        job,
        images: [Buffer.from('png')],
        resume: false,
        save() {
          saved = true;
        },
      });
      assert.ok(saved);
      assert.deepEqual(output, { data: Buffer.from('output'), video: false });
    }
  } finally {
    for (const [k, v] of [
      ['IMAGE_EDIT_BASE_URL', previous.base],
      ['IMAGE_EDIT_API_KEY', previous.key],
    ]) {
      if (v === undefined) delete process.env[k!];
      else process.env[k!] = v;
    }
  }
}
function fake(req: Request, body: any, seen: string[]) {
  const u = new URL(req.url);
  if (req.method === 'POST') {
    assert.equal(u.pathname, '/api/v1/services/aigc/image2image/image-synthesis');
    assert.equal(req.headers.get('authorization'), 'Bearer test');
    assert.equal(req.headers.get('X-DashScope-Async'), 'enable');
    const fn = body.input.function;
    seen.push(fn);
    assert.equal(body.model, 'wanx2.1-imageedit');
    assert.equal(body.input.base_image_url, 'data:image/png;base64,cG5n');
    assert.deepEqual(
      body.parameters,
      fn === 'expand'
        ? { n: 1, top_scale: 2, bottom_scale: 1, left_scale: 1, right_scale: 1 }
        : { n: 1 },
    );
    assert.equal(
      body.input.prompt,
      fn === 'expand'
        ? '延展画面，保持原有风格'
        : '去除图像中的文字',
    );
    return Response.json({ output: { task_id: 'upstream' } });
  }
  if (u.pathname === '/output') return new Response('output');
  assert.equal(u.pathname, '/api/v1/tasks/upstream');
  return Response.json({
    output: { task_status: 'SUCCEEDED', results: [{ code: 'skipped' }, { url: u.origin + '/output' }] },
  });
}
const functions = ['expand', 'remove_watermark'];
test('百炼两种请求及异步结果下载（内存传输）', async (t) => {
  const seen: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) =>
    fake(new Request(url, init), init?.body && JSON.parse(String(init.body)), seen),
  );
  await exercise('http://mock.invalid');
  assert.deepEqual(seen, functions);
});
test('百炼两种请求及异步结果下载（本机 HTTP）', async (t) => {
  const seen: string[] = [];
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const response = fake(
        new Request('http://' + req.headers.host + req.url, {
          method: req.method,
          headers: req.headers as Record<string, string>,
        }),
        chunks.length && JSON.parse(Buffer.concat(chunks).toString()),
        seen,
      );
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (err) {
      res.writeHead(500);
      res.end(String(err));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  await exercise('http://127.0.0.1:' + (server.address() as AddressInfo).port);
  assert.deepEqual(seen, functions);
});

import { classify } from '../detail/errors.ts';
import { LostResultError } from './providers.ts';
import { download } from '../detail/models.ts';

function context(tool: Tool, resume = false) {
  const run: Run = {id:'test',visitorId:'owner',status:'running',createdAt:'',updatedAt:'',jobs:[],outputs:[],
    tool, mock:false, params:{duration:5,prompt:'户外'}, route: tool === 'try-on' ? 'solution' : undefined,inputs:[{mime:'image/png',file:'input'},{mime:'image/png',file:'cloth'}] };
  return {run,media:{async publishMedia(data:Buffer){return {url:'https://fixture.invalid/media/'+data.toString(),expiresAt:0};}},job:{label:tool,requestId:'ours',taskId:resume?'accepted':undefined},resume,
    images:[Buffer.from('person'),Buffer.from('cloth')],save(){}};
}
function mediaResponse(request: Request, body: any, tool: Tool, posts: string[]) {
  const url = new URL(request.url);
  const path = tool === 'try-on' ? '/solutions/virtual_try_on' : '/v1/videos/image2video';
  const kling = true;
  if (request.method === 'POST') {
    posts.push(url.pathname);
    assert.equal(url.pathname,path);
    assert.equal(request.headers.get('authorization'),'Bearer test');
    {
      assert.deepEqual(body,tool === 'try-on' ? {contents:[{type:'product_image',url:'https://fixture.invalid/media/cloth'},{type:'person_image',url:'https://fixture.invalid/media/person'}],settings:{keep_face:true,keep_pose:true,keep_background:true},options:{external_task_id:'ours',watermark:{enabled:false}}} :
        {model_name:process.env.I2V_MODEL || 'kling-v2-6',image:'cGVyc29u',duration:'5',prompt:'户外',external_task_id:'ours'});
    }
    return Response.json(kling?{code:0,data:{task_id:'accepted'}}:{output:{task_id:'accepted'}});
  }
  if (url.pathname === '/file') return new Response('result');
  if (tool === 'try-on') {
    assert.equal(url.pathname,'/solutions');
    assert.equal(url.search,'?task_ids=accepted');
    return Response.json({code:0,data:{status:'succeed',outputs:[{type:'image',url:url.origin+'/file'}]}});
  }
  assert.equal(url.pathname,kling?path+'/accepted':'/api/v1/tasks/accepted');
  const files = [{url:url.origin+'/file'}];
  return Response.json(kling?{data:{task_status:'succeed',task_result:{images:files,videos:files}}}:{output:{task_status:'SUCCEEDED',results:files}});
}
for (const http of [false,true]) test('试穿和图生视频的提交格式与只查恢复 '+(http?'HTTP':'内存'),async t => {
  const previous = {...process.env};
  t.after(()=>{process.env=previous;});
  let tool: Tool = 'try-on';
  const posts: string[] = [];
  let base='http://fixture.invalid';
  if (http) {
    const server=createServer(async(req,res)=>{
      try {
        const chunks=[]; for await(const chunk of req) chunks.push(chunk);
        const request=new Request(base+req.url,{method:req.method,headers:req.headers as Record<string,string>});
        const reply=mediaResponse(request,chunks.length && JSON.parse(Buffer.concat(chunks).toString()),tool,posts);
        res.end(Buffer.from(await reply.arrayBuffer()));
      } catch(error) {res.writeHead(500);res.end(String(error));}
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(()=>server.close());
    base='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  } else t.mock.method(globalThis,'fetch',async(url:string,init:RequestInit)=>mediaResponse(new Request(url,init),init?.body && JSON.parse(String(init.body)),tool,posts));
  Object.assign(process.env,{IMAGE_BASE_URL:base,IMAGE_EDIT_BASE_URL:base,IMAGE_API_KEY:'test',IMAGE_EDIT_API_KEY:'test'});
  for(tool of ['try-on','image-to-video'] as Tool[]) {
    const before=posts.length;
    for (const resume of [false,true]) assert.deepEqual(await processJob(context(tool,resume)),{data:Buffer.from('result'),video:tool==='image-to-video'});
    assert.equal(posts.length,before+1);
  }
});

test('提交超时只 POST 一次，4xx、5xx、审核拒绝和任务终态分类',async t=>{
  let reply:()=>Response;
  let posts=0;
  t.mock.method(globalThis,'fetch',async (_url:string,init:RequestInit)=>{
    if(init.method==='POST') posts++;
    return reply();
  });
  for(const [status,code,definite] of [[403,'Denied',true],[500,'Internal',false],[400,'DataInspectionFailed',true]] as const) {
    reply=()=>Response.json({code},{status});
    await assert.rejects(processJob(context('expand')),err=>classify(err).definite===definite);
  }
  posts=0; reply=()=>{throw new DOMException('timeout','TimeoutError');};
  await assert.rejects(processJob(context('expand')),err=>classify(err).code==='PROVIDER_TIMEOUT');
  assert.equal(posts,1);
  for (const status of ['FAILED','UNKNOWN','SUCCEEDED']) {
    reply=()=>Response.json({output:{task_status:status}});
    await assert.rejects(processJob(context('expand',true)),err=>status==='FAILED'?classify(err).definite:err instanceof LostResultError);
  }
  assert.equal(posts,1);
});
test('下载已生成的结果遇到 403 仍为计费未知', async t=>{
  t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:403}));
  await assert.rejects(download('https://fixture.invalid/file'),err=>!classify(err).definite);
});
test('轮询连续四次失败才中断，成功的查询重置计数',async t=>{
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{
    calls++;
    if(calls===3) return Response.json({output:{task_status:'PENDING'}});
    throw new TypeError('连接中断');
  });
  await assert.rejects(processJob(context('expand',true)),/连接中断/);
  assert.equal(calls,7);
});
test('轮询十五分钟超时提示可继续',async t=>{
  let now=0;
  t.mock.method(Date,'now',()=>now);
  t.mock.method(globalThis,'fetch',async()=>{now+=900001;return Response.json({output:{task_status:'PENDING'}});});
  await assert.rejects(processJob(context('expand',true)),/等待超时，点继续可再次查询，不会重复提交/);
});

test('HTTP 提交超时与供应商拒绝只发送一次付费请求',async t=>{
  const previous={...process.env};t.after(()=>{process.env=previous;});
  let mode='timeout',posts=0;
  const server=createServer((req,res)=>{
    if(req.method==='POST') {
      posts++;
      if(mode==='timeout') return;
      if(mode==='FAILED') return res.end(JSON.stringify({output:{task_id:'id'}}));
      res.writeHead(mode==='500'?500:400);
      return res.end(JSON.stringify({code:mode}));
    }
    res.end(JSON.stringify({output:{task_status:'FAILED'}}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  process.env.IMAGE_EDIT_BASE_URL='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  process.env.IMAGE_EDIT_API_KEY='test';
  const timeout=AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal,'timeout',()=>timeout(300));
  for(mode of ['timeout','Denied','500','DataInspectionFailed','FAILED']) {
    const before=posts;
    await assert.rejects(processJob(context('expand')),e=>classify(e).definite===!['timeout','500'].includes(mode));
    assert.equal(posts,before+1);
  }
});

test('测图兼容数字字符串、一基编号、缺失推荐和多余结果', async () => {
  const {normalizeScore} = await import('./providers.ts');
  const item = (index:number,score:unknown) => ({index,score,strengths:[],issues:[]});
  const items = [item(1,'65'),item(2,'92'),item(3,100)];
  assert.deepEqual(normalizeScore({items,summary:''},2),{
    items:[item(0,65),item(1,92)],summary:'',recommended:1,
  });
  assert.throws(() => normalizeScore({items:[item(0,'')],summary:''},1),/结果无效/);
  // 实测：图片与商品不符时模型给 recommended: null，这是有效结论
  assert.equal(normalizeScore({items:[item(0,12),item(1,7)],summary:'图片与商品不符',recommended:null},2).recommended,null);
  assert.throws(() => normalizeScore({items:[item(0,12),item(1,7)],summary:'',recommended:5},2),/结果无效/);
});

test('新版试穿凭自带编号恢复并读取图片计费', async t => {
  const ctx = context('try-on',true);
  ctx.job.taskId = undefined;
  t.mock.method(globalThis,'fetch',async (url:string,init?:RequestInit) => {
    if (url === 'https://fixture.invalid/result') return new Response('file');
    assert.equal(init?.method,'GET');
    assert.equal(new URL(url).search,'?external_task_ids=ours');
    return Response.json({code:0,data:[{status:'succeed',outputs:[
      {type:'video',url:'https://fixture.invalid/wrong'},{type:'image',url:'https://fixture.invalid/result'}
    ],billing:[{charge_type:'unit',amount:'1.5'}]}]});
  });
  assert.deepEqual(await processJob(ctx),{data:Buffer.from('file'),video:false});
  assert.equal((ctx.job as Run['jobs'][number]).billedUnits,1.5);
});

test('商品换背景改用可灵出图：只依赖可灵配置，提示词带场景并要求商品不变',async t=>{
  const previous={...process.env};
  t.after(()=>{process.env=previous;});
  const {configured}=await import('./providers.ts');
  const {backgroundPrompt}=await import('./prompts.ts');
  Object.assign(process.env,{IMAGE_API_STYLE:'kling',IMAGE_API_KEY:'k'});
  delete process.env.IMAGE_EDIT_API_KEY; delete process.env.ASR_API_KEY;
  assert.equal(configured('change-background'),true);
  delete process.env.IMAGE_API_KEY;
  assert.equal(configured('change-background'),false);
  const prompt=backgroundPrompt('浅色原木桌面，自然窗光');
  assert.ok(prompt.includes('浅色原木桌面，自然窗光'));
  assert.ok(prompt.includes('必须与参考图完全一致'));
});

test('服饰上身：没配公网地址时用 Kling Image 4.0 双参考图出图，开关写进提示词；旧版模型不可用',async t=>{
  const previous={...process.env};
  t.after(()=>{process.env=previous;});
  const {configured,tryOnRoute}=await import('./providers.ts');
  const {tryOnPrompt}=await import('./prompts.ts');
  for (const k of ['OSS_REGION','OSS_BUCKET','OSS_ACCESS_KEY_ID','OSS_ACCESS_KEY_SECRET','PUBLIC_BASE_URL']) delete process.env[k];
  Object.assign(process.env,{IMAGE_API_STYLE:'kling',IMAGE_API_KEY:'k',IMAGE_MODEL:'kling-4.0'});
  assert.equal(tryOnRoute(),'image');
  assert.equal(configured('try-on'),true);
  process.env.IMAGE_MODEL='kling-v3';
  assert.equal(configured('try-on'),false);
  process.env.PUBLIC_BASE_URL='https://example.com';
  assert.equal(tryOnRoute(),'solution');
  assert.equal(configured('try-on'),true);
  const keepAll=tryOnPrompt({});
  assert.ok(keepAll.includes('脸、发型和五官与第一张参考图完全一致') && keepAll.includes('背景与第一张参考图完全一致'));
  const loose=tryOnPrompt({keep_face:false,keep_pose:false,keep_background:false});
  assert.ok(loose.includes('可以随服饰风格自然变化') && loose.includes('自然调整') && loose.includes('新场景'));
});
