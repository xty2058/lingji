import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { Templates } from './templates.ts';
import { createSimilar } from './create.ts';
import { VideoService } from '../video/service.ts';
import { viewVideoAssets } from '../video/view.ts';

const directory = () => mkdtempSync(join(tmpdir(),'similar-'));
const sample = async () => ({ ratio:'1:1', images:Array(6).fill(Buffer.from('sample')) });
const unused = { structured: async () => { throw new Error('不应调用模型'); } };
test('演示结构按标签生成，仅接受清单内的灵感', async () => {
  const templates = new Templates(directory(),unused,true);
  const t = await templates.get('101');
  assert.equal(t.mock,true);
  assert.notDeepEqual(t.shots,(await templates.get('102')).shots);
  assert.throws(() => templates.get('../escape'),/灵感不存在/);
});
test('同时读取合并为一次拆解，重启从磁盘命中', async () => {
  const dir = directory();
  let calls = 0;
  const templates = new Templates(dir,{ structured:async req => {
    calls++;
    assert.equal(req.images?.length,6);
    return {style:'自然',shots:Array(8).fill({role:'场景',description:'街头使用'})};
  } },false,sample);
  const [a,b] = await Promise.all([templates.get('101'),templates.get('101')]);
  assert.equal(a,b);
  assert.equal(a.shots.length,6);
  assert.equal(calls,1);
  assert.deepEqual(await new Templates(dir,unused,false,sample).get('101'),a);
});
test('拒绝无效拆解，十分钟冷却期后允许新请求', async t => {
  let now=0; t.mock.method(Date,'now',()=>now);
  let calls = 0;
  const dir = directory();
  const model = { structured:async () => { calls++; return {shots:[]}; } };
  const templates = new Templates(dir,model,false,sample);
  await assert.rejects(templates.get('101'), /无法解析/);
  await assert.rejects(templates.get('101'), /无法解析/);
  assert.equal(calls,1);
  now=599999; const restarted = new Templates(dir,model,false,sample);
  await assert.rejects(restarted.get('101'),/无法解析/); assert.equal(calls,1);
  now=600000; await assert.rejects(restarted.get('101'), /无法解析/); assert.equal(calls,2);
});
test('生成同款直接确认一次、记录参考、按访客查看并校验规格', async () => {
  const dir = directory();
  const templates = new Templates(dir,unused,true);
  let submits = 0;
  const videos = new VideoService(dir,{mock:true,submit:async req => {
    submits++;
    assert.match(req.description,/参考以下镜头结构与讲法：1.开场/);
    return {taskId:'task'};
  }, query:async () => ({state:'succeeded',data:Buffer.from('video')})});
  const png = await sharp({create:{width:8,height:8,channels:3,background:'white'}}).png().toBuffer();
  const body = {requestId:'00000000-0000-4000-8000-000000000001',inspirationId:'101', images:['data:image/png;base64,'+png.toString('base64')], sellingPoints:'轻便',style:'商品展示',duration:15,ratio:'9:16',resolution:'720p'};
  await assert.rejects(createSimilar(videos,templates,'owner',{...body,duration:10}),/规格/);
  await assert.rejects(createSimilar(videos,templates,'owner',{...body,images:['data:image/png;base64,YQ==']}), /商品图无法使用/);
  const [run, duplicate] = await Promise.all([createSimilar(videos,templates,'owner',body),createSimilar(videos,templates,'owner',body)]);
  assert.equal(run.id,duplicate.id);
  await videos.idle(run);
  assert.equal(run.status,'COMPLETED');
  assert.equal(submits,1);
  assert.equal(videos.standalone(run.id,'other'),undefined);
  assert.equal(videos.standalone(run.id,'owner'),run);
  assert.equal(run.reference?.template?.id,'101');
  assert.equal(viewVideoAssets([run])[0].videos[0].url,'/bff/similar/'+run.id+'/video');
});

test('同款约束：描述开头限定只出现用户商品；拆镜头提示要求不写参考视频的商品和品牌；旧缓存作废', async () => {
  const { similarPrompt, SIMILAR_RULES } = await import('./prompt.ts');
  const { TEMPLATE_PROMPT, TEMPLATE_VERSION } = await import('./templates.ts');
  const long = '卖点'.repeat(2000);
  const text = similarPrompt(long, '种草讲解', '标题', '爆款讲品', { id:'1', title:'t', tag:'g', duration:'00:15', ratio:'9:16', mock:false, style:'快节奏', shots:[{ index:1, role:'开场', description:'商品特写' }] } as any);
  assert.ok(text.startsWith(SIMILAR_RULES), '约束在最前面，截断时不会丢');
  assert.ok(text.length <= 2000);
  assert.ok(SIMILAR_RULES.includes('不要出现参考视频里的商品或品牌'));
  assert.ok(TEMPLATE_PROMPT.includes('一律只称为「商品」'));
  assert.equal(TEMPLATE_VERSION, 2);
});
