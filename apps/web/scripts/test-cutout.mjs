import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {installCutoutCompat} from '../src/pages/tools/cutout-compat.ts';
import {patchBg0Image, CANVAS_HELPER} from '../bg0-canvas-patch.ts';
import {removeBackground} from '../src/pages/tools/cutout.ts';

test('兼容层只补 localStorage，不伪造全局 document（否则模型加载库会误判为页面环境）',()=>{
  const scope={};
  installCutoutCompat(scope);
  assert.equal('document' in scope,false);
  scope.localStorage.setItem('key','ok');
  installCutoutCompat(scope);
  assert.equal(scope.localStorage.getItem('key'),'ok');
  scope.localStorage.removeItem('key');
  assert.equal(scope.localStorage.getItem('key'),null);
});

test('打包补丁：只替换抠图库里两处创建画布的代码；后台线程里用 OffscreenCanvas 并支持 toBlob；库代码变了就报错',async t=>{
  const source=readFileSync(new URL('../../../node_modules/@bg0/browser/dist/image.js',import.meta.url),'utf8');
  const patched=patchBg0Image(source);
  assert.equal(patched.includes("document.createElement('canvas')"),true,'辅助函数里保留了有 document 时的原写法');
  assert.equal(patched.slice(0,-CANVAS_HELPER.length).split('__bg0Canvas()').length-1,2,'库代码里正好替换两处');
  assert.throws(()=>patchBg0Image(source+"\ndocument.createElement('canvas')"),/库可能升级了/);
  class Canvas { constructor(w,h){Object.assign(this,{width:w,height:h});} convertToBlob({type}){return Promise.resolve(new Blob([],{type}));} }
  const previous=globalThis.OffscreenCanvas; globalThis.OffscreenCanvas=Canvas;
  t.after(()=>{if(previous) globalThis.OffscreenCanvas=previous; else delete globalThis.OffscreenCanvas;});
  const make=new Function(CANVAS_HELPER+'; return __bg0Canvas;')();
  const canvas=make();
  assert.ok(canvas instanceof Canvas);
  canvas.width=4; canvas.height=3;
  assert.deepEqual([canvas.width,canvas.height],[4,3]);
  assert.equal((await new Promise(r=>canvas.toBlob(r,'image/png'))).type,'image/png');
});

test('缺少 Worker 时提示并回退，取消时跳过回退',async t=>{
  const warn=t.mock.method(console,'warn',()=>{});
  const file=new Blob();
  let notices=0;
  const result=await removeBackground(file,{onFallback:()=>notices++},async blob=>({blob}));
  assert.equal(result.blob,file);
  assert.equal(notices,1);
  await assert.rejects(removeBackground(file,{signal:AbortSignal.abort()}),{name:'AbortError'});
  assert.equal(warn.mock.callCount(),1);
});

test('Worker 转发进度、完成后释放，取消后可重新创建，初始化错误时回退',async t=>{
  const instances=[];
  class FakeWorker {
    constructor(){instances.push(this);}
    postMessage(request){this.request=request;}
    terminate(){this.terminated=true;}
    emit(reply){this.onmessage({data:{id:this.request.id,...reply}});}
  }
  const previous={Worker:globalThis.Worker,OffscreenCanvas:globalThis.OffscreenCanvas};
  Object.assign(globalThis,{Worker:FakeWorker,OffscreenCanvas:class {}});
  t.after(()=>{for(const [key,value] of Object.entries(previous)) {
    if(value) globalThis[key]=value; else delete globalThis[key];
  }});
  const blob=new Blob(), controller=new AbortController();
  const a=removeBackground(blob,{signal:controller.signal});
  controller.abort();
  await assert.rejects(a,{name:'AbortError'});
  assert.ok(instances[0].terminated);
  let progress=0;
  const b=removeBackground(blob,{onProgress:p=>{progress=p.progress;}});
  instances[1].emit({type:'progress',stage:'processing',progress:.7,message:'processing'});
  instances[1].emit({type:'done',blob});
  assert.equal((await b).blob,blob);
  assert.equal(progress,.7);
  assert.ok(instances[1].terminated);
  t.mock.method(console,'warn',()=>{});
  const c=removeBackground(blob,{},async file=>({blob:file}));
  instances[2].onerror({message:'module failed'});
  assert.equal((await c).blob,blob);
  assert.ok(instances[2].terminated);
});
