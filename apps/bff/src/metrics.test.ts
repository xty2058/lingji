import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registry, VersionRegistry, type Event } from './metrics/registry.ts';
import { weeklyAdoption } from './metrics/weekly.ts';
import { ToolService } from './tools/service.ts';
const visitorId = 'a';
const identity = { visitorId, taskId: 'set', kind: 'product-detail' } as const;
const at = '2026-11-22T16:00:00.000Z';
const hours = (n: number) => new Date(Date.parse(at) + n * 3600000);
function setup(t: { after(fn: () => void): void }) {
  const dir = mkdtempSync(join(tmpdir(), 'adoption-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = registry(dir);
  const v = store.register(identity, at);
  function event(hour: number, action: Event['event'] = 'export') {
    store.record({ visitorId, versionId: v.versionId, at: hours(hour).toISOString(), event: action, detail: 'test' });
  }
  const report = (now = 200, weekOf = '2026-11-23') => weeklyAdoption(store.versions(), store.events(), { weekOf, now: hours(now), windowHours: 72 });
  return { dir, store, v, event, report };
}
test('整套商详和局部修订共用编号，多次下载和应用按首次采纳去重', t => {
  const { store, v, event, report } = setup(t);
  event(2); event(0); event(1, 'apply');
  assert.equal(store.register({ ...identity, index: 4 }, at, 1).versionId, v.versionId);
  assert.equal(report(71.99).pending, 1);
  assert.deepEqual(report(72).byKind['product-detail'], { adopted: 1, redone: 0, pending: 0 });
});
for (const [hour, status] of [[71, 'redone'], [72, 'redone'], [73, 'adopted']] as const) {
  test('全量重生成间隔 ' + hour + ' 小时', t => {
    const { store, v, event, report } = setup(t);
    event(0);
    const next = store.register(identity, hours(hour).toISOString(), 0, 2);
    assert.notEqual(next.versionId, v.versionId);
    assert.equal(next.chainId, v.chainId);
    assert.equal(report(71).pending, 1);
    assert.equal(report()[status], 1);
  });
}
test('北京时间周一零点切周，重复导出不跨周重新计入', t => {
  const { event, report } = setup(t);
  event(-0.001); event(0); event(168);
  assert.equal(report().adopted, 0);
  assert.equal(report(200, '2026-11-22').adopted, 1);
});
test('历史多图工具结果启动补登记一次，重启读取相同编号和创建时间', t => {
  const { dir } = setup(t);
  const path = join(dir, 'tool-runs', 'old');
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'run.json'), JSON.stringify({ id: 'old', visitorId, tool: 'test', status: 'succeeded', outputs: [{}, {}], createdAt: at }));
  new ToolService(dir); new ToolService(dir);
  const versions = new VersionRegistry(dir).versions().filter(v => v.taskId === 'old');
  assert.equal(versions.length, 1);
  assert.equal(versions[0].createdAt, at);
  assert.match(versions[0].versionId, /^LJ-[0-9A-F]{8}$/);
});

test('下载响应写完才记录；中断、失败和重复下载分别处理', async t => {
  const { store } = setup(t);
  const { trackDownload } = await import('./metrics/export.ts');
  const { IncomingMessage, ServerResponse } = await import('node:http');
  const { Socket } = await import('node:net');
  for (const [signal, status] of [['close', 200], ['finish', 404], ['finish', 200], ['finish', 200]] as const) {
    const response = new ServerResponse(new IncomingMessage(new Socket()));
    response.statusCode = status;
    trackDownload(store, response, visitorId, 'product-detail', identity.taskId, 'zip');
    response.emit(signal);
  }
  assert.equal(store.events().length, 2);
});

test('商品视频、多图工具和两条直播切片分开核算；观察期可配置且只接受所属访客的事件', t => {
  const { store, v } = setup(t);
  const video = store.register({ ...identity, kind: 'product-video' }, at);
  const tool = store.register({ ...identity, kind: 'tool', toolId: 'collage' }, at);
  const clips = [0, 1].map(index => store.register({ ...identity, kind: 'live-clip', index }, at));
  for (const version of [video, tool, ...clips]) {
    store.record({ visitorId, versionId: version.versionId, event: 'export', detail: 'output', at });
  }
  store.record({ visitorId: 'other', versionId: v.versionId, event: 'export', detail: 'zip', at });
  const result = weeklyAdoption(store.versions(), store.events(), { now: hours(24), windowHours: 24 });
  assert.equal(result.adopted, 4);
  assert.equal(result.byKind['live-clip'].adopted, 2);
  assert.equal(result.byKind['product-detail'].adopted, 0);
});

test('日志跳过中间坏行和结尾半行，后续追加可读',t=>{
  const {dir,store}=setup(t);
  const path=join(dir,'metrics','versions.jsonl');
  const [v]=store.versions();
  writeFileSync(path,['bad',JSON.stringify(v),'{"partial"'].join('\n'));
  const reopened=new VersionRegistry(dir);
  assert.deepEqual(reopened.versions(),[v]);
  reopened.register({...identity,taskId:'other'},at);
  assert.equal(new VersionRegistry(dir).versions().length,2);
});
test('跨任务版本按创建时间补登记，重算保留编号，窗口外另起链',t=>{
  const {dir,store}=setup(t);
  const add=(id:string,h:number,group='group')=>store.register({...identity,taskId:id,group},hours(h).toISOString());
  const second=add('second',72); const first=add('first',0); const third=add('third',145);
  assert.equal(store.lookup(second)?.seq,2);
  assert.equal(store.lookup(second)?.chainId,first.chainId);
  assert.notEqual(third.chainId,first.chainId);
  assert.notEqual(add('other',2,'different').chainId,first.chainId);
  const count=store.versions().length;
  const replay=new VersionRegistry(dir).register(second,hours(72).toISOString());
  assert.equal(replay.versionId,second.versionId);assert.equal(replay.seq,2);
  assert.equal(store.versions().length,count);
});
test('回滚仅撤销对应应用，独立导出仍计入',t=>{
  const {store,v,event,report}=setup(t);
  event(0,'apply');
  store.record({visitorId,versionId:v.versionId,at:hours(1).toISOString(),event:'rollback',detail:'test'});
  assert.equal(report().adopted,0);event(2);assert.equal(report().adopted,1);
});

test('历史商详按会话与规范化商品、同款按灵感、工具按输入内容归组',async t=>{
  const {dir,store}=setup(t);
  const {DetailService}=await import('./detail/service.ts');
  const {VideoService}=await import('./video/service.ts');
  const {createModels}=await import('./detail/models.ts');
  const {MockVideo}=await import('./video/provider.ts');
  const seed=(folder:string,id:string,hour:number,fields:object)=>{
    const path=join(dir,folder,id);mkdirSync(path,{recursive:true});
    writeFileSync(join(path,'run.json'),JSON.stringify({id,visitorId,createdAt:hours(hour).toISOString(),status:'COMPLETED',chatId:'chat',...fields}));
    writeFileSync(join(path,'input'),id==='diff'?'other':'same');
  };
  const img={file:'output',version:1};
  seed('detail-runs','d1',0,{images:[img],input:{product:'fallback'},plan:{productName:'A B'}});
  seed('detail-runs','d2',2,{images:[img],input:{product:'ab'}});
  seed('detail-runs','d3',3,{images:[img],input:{product:'ab'},chatId:'other'});
  for(const [number,id] of ['v1','v2','v3'].entries()) seed('video-runs',id,number,{chatId:null,file:'output',input:{title:'Same'},reference:{inspirationId:id==='v3'?'other':'same'}});
  for(const [number,id] of ['first','second','diff','browser1','browser2'].entries()) seed('tool-runs',id,number,{
    tool:id.startsWith('browser')?'crop':'expand',status:'succeeded',inputs:[{file:'input'}],outputs:[img],jobs:[]});
  new DetailService(dir,createModels(true));new VideoService(dir,new MockVideo());new ToolService(dir);
  const seq=(kind:typeof identity.kind|'product-video'|'tool',ids:string[])=>ids.map(taskId=>store.lookup({visitorId,kind,taskId})?.seq);
  assert.deepEqual(seq('product-detail',['d1','d2','d3']),[1,2,1]);
  assert.deepEqual(seq('product-video',['v1','v2','v3']),[1,2,1]);
  assert.deepEqual(seq('tool',['first','second','diff','browser1','browser2']),[1,2,1,1,1]);
});
