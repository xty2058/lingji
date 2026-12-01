import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { PassThrough, Readable } from 'node:stream';
import { once } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { VersionRegistry } from './metrics/registry.ts';

test('真实路由校验访客和草稿会话，视频 Range 与下载意图，商详整套导出', async t => {
  const dir=mkdtempSync(join(tmpdir(),'bff-routes-'));
  const previous={...process.env};
  t.after(()=>{process.env=previous;rmSync(dir,{recursive:true,force:true});});
  Object.assign(process.env,{DSH_HOME:dir,DSH_BIN:'unused',BFF_DATA_DIR:dir,TOOLS_MOCK:'1',DETAIL_MOCK:'1',VIDEO_MOCK:'1'});
  const owner=randomUUID(), other=randomUUID(), chat='chat00001';
  const save=(file:string,value:unknown)=>writeFileSync(join(dir,file),JSON.stringify(value));
  save('invites.json',{test:{disabled:false}});save('access.json',{[owner]:{key:'test'},[other]:{key:'test'}});
  save('chats.json',{[chat]:{chatId:chat,visitorId:owner}});
  const video=randomUUID();
  const at=new Date().toISOString();
  const base={visitorId:owner,createdAt:at,updatedAt:at,chatId:chat,mock:true,params:{},inputs:[],outputs:[],jobs:[]};
  function seed(folder:string,id:string,record:object) {
    const path=join(folder,id);mkdirSync(join(dir,path),{recursive:true});save(path+'/run.json',{...base,id,...record});
    writeFileSync(join(dir,path,'out'),'abcd');
  }
  seed('tool-runs','draft',{status:'draft',tool:'crop',toolCallId:'c'});
  seed('tool-runs','video',{status:'succeeded',tool:'image-to-video',outputs:[{file:'out',mime:'video/mp4'}]});
  seed('video-runs',video,{chatId:null,status:'COMPLETED',toolCallId:'similar',file:'out',input:{title:'demo'},reference:{inspirationId:'101'}});
  const image={state:'checked',file:'out',version:1};
  for (const id of ['partial','full']) seed('detail-runs',id,{toolCallId:id,status:'PARTIAL',input:{product:'商品'},pages:[{},{}],images:[image,id==='full'?image:{state:'pending',version:0}]});
  const key='a'.repeat(64)+'.webp';
  mkdirSync(join(dir,'shop',owner),{recursive:true});writeFileSync(join(dir,'shop',owner,key),'img');
  const {PublicMedia} = await import('./tools/public-media.ts');
  process.env.PUBLIC_BASE_URL = 'https://fixture.invalid';
  const media = new PublicMedia(dir);
  const published = await media.publishMedia(Buffer.from('published'), 'image/png');
  const path = new URL(published.url).pathname;
  delete process.env.PUBLIC_BASE_URL;
  const {handleRequest}=await import('./server.ts');
  async function request(url:string,visitor:string=owner,method='GET',range?:string,body?:unknown) {
    const req=Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []),{url,method,headers:{cookie:'lj_vid='+visitor,range}});
    const chunks:Buffer[]=[];
    const res=Object.assign(new PassThrough(),{statusCode:0,writeHead(status:number){this.statusCode=status;}});
    res.on('data',chunk=>chunks.push(Buffer.from(chunk)));
    const done=once(res,'finish');
    await handleRequest(req as unknown as IncomingMessage,res as unknown as ServerResponse);
    await done;
    return {status:res.statusCode,body:Buffer.concat(chunks).toString()};
  }
  assert.deepEqual(await request(path,''),{status:200,body:'published'});
  for (const invalid of ['/media/','/media/'+'x'.repeat(43),'/media/../invites.json','/media/%2e%2e%2finvites.json'])
    assert.equal((await request(invalid,'')).status,404);
  const tools = JSON.parse((await request('/bff/tools')).body).tools;
  assert.deepEqual(tools.find((tool:any) => tool.id === 'try-on'),{id:'try-on',mock:true,configured:false,reason:'需要可灵 Kling Image 4.0（IMAGE_MODEL=kling-4.0），或配置阿里云 OSS（OSS_*）/ 公网地址（PUBLIC_BASE_URL）'});
  const fields = {product:'上衣',facts:'纯棉；圆领',style:'',length:'short'};
  const copyPath = '/bff/tools/detail-draft/copy';
  const generated = await request(copyPath,owner,'POST',undefined,fields);
  assert.equal(generated.status,200);
  assert.equal(JSON.parse(generated.body).sections[1].lines[0].source[0],2);
  const checked = await request(copyPath+'/check',owner,'POST',undefined,{...fields,sections:[{title:'衣领',lines:['圆领','四季']}]});
  assert.deepEqual(JSON.parse(checked.body).sections[0].lines,[{warnings:[]},{warnings:['商品依据里没有「四季」']}]);
  process.env.DRAFT_COPY_FIRST = '0';
  const disabled = JSON.parse((await request('/bff/tools')).body).tools;
  assert.equal(disabled.find((v:any) => v.id === 'detail-draft').copyFirst,false);
  for (const suffix of ['copy','copy/check']) assert.equal((await request('/bff/tools/detail-draft/'+suffix,owner,'POST')).status,409);
  delete process.env.DRAFT_COPY_FIRST;
  const now = t.mock.method(Date,'now',() => published.expiresAt);
  assert.equal((await request(path,'')).status,404);
  assert.equal(existsSync(join(dir,'public-media',path.slice('/media/'.length))),false);
  now.mock.restore();
  for(const [url,method] of [['/bff/tools/runs/draft?chat='+chat,'GET'],['/bff/tools/runs/draft/confirm?chat='+chat,'POST'],
    ['/bff/tools/runs/draft?chat='+chat,'DELETE'],['/bff/tools/runs/video/outputs/0','GET'],['/bff/similar/'+video+'/video','GET'],
    ['/bff/shop/images/'+key,'GET']]) assert.equal((await request(url,other,method)).status,404,url);
  for(const [path,method] of [['','GET'],['/confirm','POST'],['','DELETE']]) for(const query of ['','?chat=wrong'])
    assert.equal((await request('/bff/tools/runs/draft'+path+query,owner,method)).status,404);
  assert.equal((await request('/bff/tools/runs/draft?chat='+chat)).status,200);
  const output='/bff/tools/runs/video/outputs/0';
  assert.deepEqual(await request(output,owner,'GET','bytes=1-2'),{status:206,body:'bc'});
  const detail=(id:string)=>'/bff/chats/'+chat+'/detail-runs/'+id+'/images/0';
  const metrics=new VersionRegistry(dir);
  for(const url of [output,detail('full'),detail('partial')+'?download=1']) assert.equal((await request(url)).status,200);
  assert.equal(metrics.events().length,0);
  for(const url of [output,detail('full')]) assert.equal((await request(url+'?download=1')).status,200);
  assert.equal(metrics.events().length,2);
});
