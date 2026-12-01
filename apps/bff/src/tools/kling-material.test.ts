import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { canQuery, processJob } from './providers.ts';
import { upscalePrompt } from './prompts.ts';
import { validate } from './validation.ts';
import { demo } from './demo.ts';
import type { Run } from './types.ts';

function fixture(tool:Run['tool'], params:Run['params']):Run {
  return {tool,params,id:'fixture',visitorId:'visitor',mock:false,status:'running',createdAt:'',updatedAt:'',jobs:[],inputs:[],outputs:[]};
}

for (const tool of ['detail-draft','upscale'] as const) {
  test(tool + ' 提交、计费、下载与按自带编号恢复',async t=>{
    const draft = tool === 'detail-draft';
    const previous = {...process.env};
    Object.assign(process.env,{IMAGE_BASE_URL:'https://fixture.invalid',IMAGE_API_KEY:'fixture',IMAGE_MODEL:'legacy'});
    t.after(()=>{process.env=previous;});
    const job:Run['jobs'][number] = {label:tool,requestId:'own'};
    const run = fixture(tool,draft ? {product:'商品',facts:'红色',length:'medium',resolution:'1k'} : {resolution:'4k'});
    const images = Array.from({length:draft ? 3 : 1},(_,i)=>Buffer.from(String(i)));
    let posts=0, timeout=false;
    t.mock.method(globalThis,'fetch',async(url:string,init:RequestInit)=>{
      if (url === 'https://fixture.invalid/image') return new Response('pixels');
      assert.equal(new Headers(init.headers).get('Authorization'),'Bearer fixture');
      if (init.method === 'POST') {
        posts++;
        assert.equal(url,'https://fixture.invalid/'+(draft?'long-image-generation':'image-generation')+'/kling-4.0');
        const body = JSON.parse(String(init.body));
        assert.deepEqual(body.options,{external_task_id:'own'});
        assert.deepEqual(body.settings,draft ? {skill:'ecommerce',length:'medium',resolution:'1k'} : {resolution:'4k',aspect_ratio:'auto'});
        assert.equal(body.contents[0].type,'prompt');
        if (draft) assert.match(body.contents[0].text,/@product/);
        else assert.equal(body.contents[0].text,upscalePrompt);
        assert.deepEqual(body.contents.slice(1),images.map((b,i)=>({type:'refer_image',url:b.toString('base64'),id:draft ? ['product','product2','product3'][i] : 'src'})));
        if(timeout) throw new DOMException('timeout','TimeoutError');
        return Response.json({code:0,data:{id:'accepted'}});
      }
      assert.equal(url,'https://fixture.invalid/tasks?'+(timeout?'external_task_ids=own':'task_ids=accepted'));
      const task={status:timeout?'succeed':'succeeded',outputs:[{type:'image',url:'https://fixture.invalid/image'}],billing:[{charge_type:'unit',amount:'24.8'}]};
      return Response.json({code:0,data:timeout?task:[task]});
    });
    const execute=(resume:boolean)=>processJob({run,job,images,resume,save(){}});
    assert.deepEqual(await execute(false),{data:Buffer.from('pixels')});
    assert.equal(job.billedUnits,24.8);
    timeout=true;
    delete job.taskId;
    await assert.rejects(execute(false),{name:'TimeoutError'});
    assert.deepEqual(await execute(true),{data:Buffer.from('pixels')});
    assert.equal(posts,2);
  });
}

test('草稿和高清修复校验参考图、参数和演示拼接',async()=>{
  async function image(width:number,height:number) {
    return 'data:image/webp;base64,'+(await sharp({create:{width,height,channels:3,background:'red'}}).webp().toBuffer()).toString('base64');
  }
  const source = await image(300,750);
  const params={product:'红果',facts:'红色'};
  const body={tool:'detail-draft',params,images:[source,source,source]};
  const valid=await validate(body);
  assert.deepEqual(valid.params,{...params,length:'short',resolution:'1k'});
  assert.equal(valid.inputs[0].mime,'image/png');
  const images=valid.inputs.map(i=>i.data);
  const out=await demo(fixture('detail-draft',params),images[0],images);
  assert.equal((await sharp(out).metadata()).height,4800);
  for (const fields of [{product:''},{facts:' '},{product:'长'.repeat(101)},{facts:'长'.repeat(1001)},{style:'长'.repeat(201)},{length:'huge'},{resolution:'4k'}])
    await assert.rejects(validate({...body,params:{...params,...fields}}),{status:400});
  for(const images of [[],Array(4).fill(source)]) await assert.rejects(validate({...body,images}),{status:400});
  for(const tool of ['detail-draft','upscale']) for(const input of [await image(299,300),await image(751,300)])
    await assert.rejects(validate({...body,tool,images:[input]}),{status:400});
  await assert.rejects(validate({tool:'upscale',images:[source],params:{resolution:'8k'}}),{status:400});
});

test('旧百炼高清修复编号不会发给可灵查询',()=>{
  const job={label:'高清修复',requestId:'old',taskId:'legacy-id',started:true};
  assert.equal(canQuery(fixture('upscale',{}),job),false);
  assert.equal(canQuery(fixture('upscale',{resolution:'2k'}),job),true);
});
