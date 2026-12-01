import { once } from 'node:events';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { canonicalRequest, deleteObject, presignGet, putObject, sign, signingKey, stringToSign } from '../media/oss.ts';
import { PublicMedia, mediaConfigured, mediaReason } from './public-media.ts';
import { processJob } from './providers.ts';
import { classify } from '../detail/errors.ts';

test('官方 PUT V4 样例及四级派生链', () => {
  const date = '20250411T064124Z', region = 'cn-hangzhou';
  const req = canonicalRequest('PUT','examplebucket','exampleobject',{},{
    'Content-Disposition':'attachment','Content-Length':'3','Content-MD5':'ICy5YqxZB1uWSwcVLSNLcA==','Content-Type':'text/plain',
    'x-oss-content-sha256':'UNSIGNED-PAYLOAD','x-oss-date':date,
  },['content-disposition','content-length']);
  assert.equal(createHash('sha256').update(req).digest('hex'),'c46d96390bdbc2d739ac9363293ae9d710b14e48081fcb22cd8ad54b63136eca');
  const key = Buffer.from('3543b7686e65eda71e5e5ca19d548d78423c37e8ddba4dc9d83f90228b457c76','hex');
  assert.equal(sign(key,stringToSign(date,region,req)),'053edbf550ebd239b32a9cdfd93b0b2b3f2d223083aa61f75e9ac16856d61f23');
  let derived: Buffer = Buffer.from('aliyun_v4fixture');
  for (const step of ['20250411',region,'oss','aliyun_v4_request']) derived = createHmac('sha256',derived).update(step).digest();
  assert.deepEqual(signingKey('fixture',date,region),derived);
});

test('OSS 优先级、请求格式、XML 错误及日志脱敏',async t => {
  const before = {...process.env};
  t.after(() => {process.env = before;});
  Object.assign(process.env,{OSS_BUCKET:'fixture',OSS_REGION:'cn-beijing',OSS_ACCESS_KEY_ID:'fake-id',OSS_ACCESS_KEY_SECRET:'fake-secret',OSS_ENDPOINT:'https://oss.invalid',PUBLIC_BASE_URL:'https://local.invalid'});
  const dir = mkdtempSync(join(tmpdir(),'oss-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const media = new PublicMedia(dir);
  const seen: Request[] = [];
  let code = '';
  let signed = '';
  t.mock.method(globalThis,'fetch',async (url:URL,init:RequestInit) => {
    seen.push(new Request(url,init));
    return code ? new Response('<Code>'+code+'</Code><Message>fake-secret '+signed+'</Message>',{status:403}) : new Response();
  });
  const obj = await media.publishMedia(Buffer.from('fixture'),'image/png');
  assert.match(obj.key!,/^lingji-tmp\/\d{8}\/[\w-]{43}\.png$/);
  signed = obj.url;
  const url = new URL(signed);
  const keys = [...url.searchParams.keys()];
  assert.deepEqual(keys,['x-oss-additional-headers','x-oss-credential','x-oss-date','x-oss-expires','x-oss-signature-version','x-oss-signature']);
  assert.equal(url.searchParams.get('x-oss-expires'),'3600');
  assert.match(url.search,/fake-id%2F\d{8}%2Fcn-beijing%2Foss%2Faliyun_v4_request/);
  assert.equal(url.searchParams.get('x-oss-additional-headers'),'host');
  const date = url.searchParams.get('x-oss-date')!;
  const unsigned = url.search.slice(1).split('&x-oss-signature=')[0];
  const canonical = ['GET','/fixture'+url.pathname,unsigned,'host:oss.invalid\n','host','UNSIGNED-PAYLOAD'].join('\n');
  assert.equal(url.searchParams.get('x-oss-signature'),sign(signingKey('fake-secret',date,'cn-beijing'),stringToSign(date,'cn-beijing',canonical)));
  assert.ok(await obj.release!());
  assert.deepEqual(seen.map(r=>r.method),['PUT','DELETE']);
  for (const r of seen) {
    assert.equal(r.url,url.origin+url.pathname);
    assert.equal(r.headers.get('x-oss-content-sha256'),'UNSIGNED-PAYLOAD');
    assert.match(r.headers.get('x-oss-date')!,/^\d{8}T\d{6}Z$/);
    assert.match(r.headers.get('authorization')!,/^OSS4-HMAC-SHA256 Credential=fake-id\/\d{8}\/cn-beijing\/oss\/aliyun_v4_request, Signature=[a-f0-9]{64}$/);
  }
  assert.equal(seen[0].headers.get('content-type'),'image/png');
  for (const [c,reason] of Object.entries({AccessDenied:'权限',NoSuchBucket:'地域',SignatureDoesNotMatch:'密钥',InvalidAccessKeyId:'无效',RequestTimeTooSkewed:'时间',Other:'HTTP 403'})) {
    code=c;
    await assert.rejects(putObject('a',Buffer.alloc(0),'image/png'),err => {
      const info = classify(err);
      assert.ok(info.definite && info.message.includes(reason));
      assert.doesNotMatch(info.message,/fake-secret|x-oss-signature=/);
      return true;
    });
  }
  const warn=t.mock.method(console,'warn',()=>{});
  assert.equal(await deleteObject('a'),false);
  assert.doesNotMatch(JSON.stringify(warn.mock.calls[0].arguments),/fake-secret|x-oss-signature=/);
  delete process.env.OSS_BUCKET;
  assert.match((await media.publishMedia(Buffer.alloc(0),'image/png')).url,/^https:\/\/local.invalid\/media\//);
  delete process.env.PUBLIC_BASE_URL;
  assert.equal(mediaConfigured(),false);
  await assert.rejects(media.publishMedia(Buffer.alloc(0),'image/png'),{message:mediaReason});
});

test('试穿提交中断保留对象，恢复后按终态清理',async t => {
  let mode = 'unknown';
  const deleted:string[]=[];
  const before={...process.env};
  t.after(()=>{process.env=before;});
  Object.assign(process.env,{OSS_BUCKET:'bucket',OSS_REGION:'region',OSS_ACCESS_KEY_ID:'id',OSS_ACCESS_KEY_SECRET:'secret',OSS_ENDPOINT:'https://oss.invalid',IMAGE_BASE_URL:'https://kling.invalid'});
  t.mock.method(globalThis,'fetch',async (input: string|URL,init:RequestInit) => {
    const url=new URL(input);
    if (init?.method==='DELETE') {deleted.push(url.pathname);return new Response();}
    if (init?.method==='POST') throw new TypeError('连接中断');
    if (url.pathname==='/result') return new Response('image');
    return Response.json({data:{status:mode,outputs:[{type:'image',url:'https://kling.invalid/result'}]}});
  });
  for (mode of ['failed','succeed']) {
    const job={label:'try-on',requestId:'request'} as Parameters<typeof processJob>[0]['job'];
    const ctx:Parameters<typeof processJob>[0]={run:{id:'run',visitorId:'user',createdAt:'',updatedAt:'',mock:false,status:'running',tool:'try-on',params:{},jobs:[job],outputs:[],inputs:[0,1].map(i=>({mime:'image/png',file:String(i)}))},job,images:[Buffer.from('person'),Buffer.from('cloth')],resume:false,save(){},
      media:{async publishMedia(data){const key=data.toString();return {key,url:presignGet(key),expiresAt:0,release:()=>deleteObject(key)};}}};
    await assert.rejects(processJob(ctx),/连接中断/);
    assert.deepEqual(deleted,[]);
    assert.doesNotMatch(JSON.stringify(job),/x-oss-signature=|secret/);
    ctx.resume=true;
    ctx.job=JSON.parse(JSON.stringify(job));
    if (mode==='failed') await assert.rejects(processJob(ctx));
    else await processJob(ctx);
    assert.deepEqual(deleted.splice(0),['/cloth','/person']);
    assert.equal(ctx.job.ossKeys,undefined);
  }
});

test('本机 HTTP 假 OSS 完成上传、签名下载和删除',async t => {
  const {createServer} = await import('node:http');
  const objects = new Map<string,Buffer>();
  const server = createServer(async (req,res) => {
    const url = new URL(req.url!, 'http://localhost');
    if (req.method === 'PUT') {
      const chunks: Buffer[] = [];
      for await (const data of req) chunks.push(Buffer.from(data));
      objects.set(url.pathname, Buffer.concat(chunks));
    } else if (req.method === 'DELETE') objects.delete(url.pathname);
    else if (url.searchParams.has('x-oss-signature') && objects.has(url.pathname)) {
      res.end(objects.get(url.pathname));
      return;
    } else res.statusCode = 403;
    res.end();
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const previous = {...process.env};
  t.after(()=>{process.env=previous;});
  Object.assign(process.env,{OSS_REGION:'cn-beijing',OSS_BUCKET:'fake',OSS_ACCESS_KEY_ID:'id',OSS_ACCESS_KEY_SECRET:'secret',OSS_ENDPOINT:'http://127.0.0.1:'+address.port});
  const key='tmp/测试 图.png', bytes=Buffer.alloc(1024,42);
  await putObject(key,bytes,'image/png');
  const response = await fetch(presignGet(key));
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  assert.ok(await deleteObject(key));
  assert.equal(objects.size,0);
});
