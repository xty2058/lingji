import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import type { Run } from './types.ts';

test('按自带编号查无任务标为未计费并允许重试，过期与缺少结果地址计费未知',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'recovery-'));
  const previous={...process.env};t.after(()=>{process.env=previous;rmSync(dir,{recursive:true,force:true});});
  Object.assign(process.env,{IMAGE_API_STYLE:'kling',IMAGE_MODEL:'legacy',IMAGE_API_KEY:'test',IMAGE_BASE_URL:'https://fixture.invalid',IMAGE_EDIT_BASE_URL:'https://fixture.invalid',IMAGE_EDIT_API_KEY:'test'});
  const {ToolService}=await import('./service.ts');
  const png=await sharp({create:{width:512,height:512,channels:3,background:'white'}}).png().toBuffer();
  const images=['data:image/png;base64,'+png.toString('base64')];
  let posts=0,mode='missing';
  t.mock.method(globalThis,'fetch',async(_url:string,init:RequestInit)=>{
    if(init.method==='POST') {
      posts++;
      if(mode==='missing') throw new DOMException('timeout','TimeoutError');
      return Response.json({output:{task_id:'accepted'}});
    }
    if(mode==='missing') return Response.json({code:1201,message:'Task not found'});
    return Response.json({output:{task_status:mode,results:[{code:'NoResult'}]}});
  });
  async function finish(run:Run) {
    for(let i=0;i<100 && run.status==='running';i++) await delay(10);
    return run;
  }
  const s=new ToolService(dir,false);
  const run=await finish(await s.create('a',{tool:'pose-variation',params:{poses:['站立']},images}));
  assert.equal(posts,1);assert.equal(run.status,'uncertain');
  await finish(s.action('a',run.id,'resume'));assert.equal(posts,1);
  assert.equal(run.status,'failed');assert.equal(run.error?.billed,'no');
  await finish(s.action('a',run.id,'retry'));assert.equal(posts,2);
  for(mode of ['UNKNOWN','SUCCEEDED']) {
    const edit=await finish(await s.create('a',{tool:'remove-watermark',params:{},images}));
    assert.equal(edit.status,'failed');assert.equal(edit.error?.billed,'unknown');
    assert.match(edit.error!.message,/上游已无法取回这次结果/);
  }
});
