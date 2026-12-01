import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {applyRules} from './draft-rules.ts';
import {checkDraft,halfRegions,mergeTranscripts} from './draft-check.ts';
import {createModels, type TextModel} from '../detail/models.ts';

const facts = '260g 重磅纯棉；宽松落肩版型；领口加固不易变形；黑白灰三色；尺码 S 到 XXL；胸前有猫咪印花';
const rules = (lines: string[], basis = facts) => applyRules({product:'T 恤',facts:basis,
  style:'简洁干净的街头风格，黑白灰配色',productText:['SUGAR RUSH'],screens:[{screen:2,lines}]});
test('真实抄字、尺码表、合并优先级和确定性', () => {
  const lines = ['简约廓形','四季百搭','SUGAR RUSH','２６０ G','黑 白 灰','XXXL 70 116 60','衣长 66 68 70','胸围 106 110'];
  const hits = rules(lines);
  assert.deepEqual(hits.map(h => h.rule),['claim','size','number','number']);
  assert.ok(hits.every(h => h.screen === 2 && h.certainty === 'sure'));
  assert.deepEqual(new Set(hits[0].matched?.split('、')),new Set(['四季','百搭']));
  assert.equal(hits[1].matched,'XXXL、70、116、60');
  assert.deepEqual(rules(lines),hits);
});
test('范围、列举、别名、边界和长颜色词', () => {
  for (const range of ['S 到 XXL','S-XXL','S~2XL','S至XXL','S—XXL']) {
    assert.deepEqual(rules(['s m L XL ２xl','SUGAR','3XL'],range).map(h=>h.matched),['3XL']);
  }
  for (const range of ['S/M/L','S、M、L']) assert.deepEqual(rules(['S','M','L','XL'],range).map(h=>h.matched),['XL']);
  assert.deepEqual(rules(['均码','M'],'均码').map(h=>h.matched),['M']);
  assert.deepEqual(rules(['均码','SUGAR'],'').map(h=>h.matched),['均码']);
  assert.deepEqual(rules(['雾霾蓝色','全网最舒服']).map(h=>[h.rule,h.certainty]),[['color','sure'],['banned','review']]);
});

const picture = () => sharp({create:{width:100,height:200,channels:3,background:'white'}}).png().toBuffer();
test('抄字重试、原图允许名单、双路并集及引文校验', async () => {
  let reviews = 0;
  const attempts = new Map<Buffer,number>();
  const original = Buffer.from('product');
  const text: TextModel = {async structured(req) {
    assert.equal(req.temperature,0);
    if(req.task === 'draft_transcribe') {
      const img = req.images![0];
      const n = attempts.get(img) ?? 0;
      attempts.set(img,n+1);
      if (!n) return {};
      return {lines:img === original ? ['SUGAR RUSH'] : ['四季百搭','无缝设计','圆领设计']};
    }
    const quote = ++reviews === 1 ? '无缝' : '圆领';
    return {items:[quote,'无缝','四季','错误引文'].map(q=>({screen:1,kind:'claim',quote:q,reason:'无依据'}))};
  }};
  const check = await checkDraft(await picture(),{},[original],text);
  assert.ok('items' in check);
  assert.deepEqual(check.productText,['SUGAR RUSH']);
  assert.deepEqual(check.items.map(i=>i.content),['四季百搭','四季百搭','无缝','圆领']);
  assert.deepEqual([...attempts.values()],[2,2,2,2,2,2,2]);
});
test('部分或全部失败，另一轮成功时保留补充结果', async () => {
  for (const fail of ['partial','reviews','all']) {

    let reviews = 0;
    const check = await checkDraft(await picture(),{},[],{async structured(req) {
      if (req.task === 'draft_transcribe') {
        const {height} = await sharp(req.images![0]).metadata();
        if (fail === 'all' || height === 1536 || height === 828) throw Error();
        return {lines:['四季']};
      }
      if (++reviews === 2 && fail === 'partial') return {items:[{screen:2,kind:'scene',quote:'人物',reason:'无依据'}]};
      throw Error();
    }});
    if (fail === 'all') { assert.ok('error' in check); assert.equal(reviews,0); continue; }
    assert.ok('items' in check);
    assert.deepEqual(check.uncheckedScreens,[1]);
    assert.deepEqual(check.transcribeStats?.[0],{screen:1,whole:-1,top:-1,bottom:-1,added:[]});
    assert.equal(check.screensChecked,1);
    assert.equal(check.items.length,fail === 'partial' ? 2 : 1);
    assert.equal(check.aiError,fail === 'reviews' ? '补充判断没有完成' : undefined);
  }
});
test('环境变量回滚保留旧核对',async t => {
  const prev = process.env.DRAFT_CHECK_MODE;
  process.env.DRAFT_CHECK_MODE = 'legacy';
  t.after(()=>{ if(prev === undefined) delete process.env.DRAFT_CHECK_MODE; else process.env.DRAFT_CHECK_MODE=prev; });
  const check = await checkDraft(await picture(),{},[],{async structured(req) {
    assert.equal(req.task,'draft_check');
    return {items:[],summary:'旧结果'};
  }});
  assert.ok('items' in check && check.mode === 'legacy');
});
test('兼容接口仅按需发送温度，拒绝温度时回退一次', async t => {
  const prev = process.env.TEXT_API_KEY;
  process.env.TEXT_API_KEY = 'fake';
  t.after(()=>{ if(prev === undefined) delete process.env.TEXT_API_KEY; else process.env.TEXT_API_KEY=prev; });
  const bodies: unknown[] = [];
  t.mock.method(globalThis,'fetch',async (_url:unknown,init:RequestInit)=>{
    const body = JSON.parse(String(init.body));
    bodies.push(body.temperature);
    if(body.temperature === 0) return Response.json({error:{message:'unsupported temperature'}},{status:400});
    return Response.json({choices:[{message:{content:'{}'}}]});
  });
  const model = createModels(false).text;
  const req = {task:'draft_check' as const,system:'',input:{},timeoutMs:100};
  await model.structured(req);
  await model.structured({...req,temperature:0});
  assert.deepEqual(bodies,[undefined,0,undefined]);
});
test('单位上标不当成数字', () => {
  const base = {facts:'260g 纯棉',product:'T恤',style:'',productText:[]};
  for (const line of ['260 g/m²','260 g/㎡','260g/m2']) {
    const hits = applyRules({...base,screens:[{screen:1,lines:[line]}]});
    assert.deepEqual(hits.map(h=>h.matched), line.endsWith('m2') ? ['2'] : [], line);
  }
});
test('克重单位里的 M 不当尺码，事实里带克重单位时范围解析不受影响', () => {
  const base = {product:'T恤',style:'',productText:[]};
  assert.deepEqual(applyRules({...base,facts:'260 g/m 纯棉',screens:[{screen:1,lines:['260 g/m²']}]}),[]);
  const hits = applyRules({...base,facts:'260g/m² 纯棉；尺码 S 到 XL',screens:[{screen:1,lines:['M 码','XXL 码']}]});
  assert.deepEqual(hits.map(h=>h.matched),['XXL']);
});
test('同屏同类规则命中合并成一条，抄字换行方式不影响条数', async () => {
  const {groupRuleItems} = await import('./draft-rules.ts');
  const run = (lines: string[]) => groupRuleItems(rules(lines));
  const oneLine = run(['XL 72 118','XXXL 76 126']);
  const split = run(['XL','72','118','XXXL','76','126']);
  assert.deepEqual(oneLine.map(v=>v.rule), split.map(v=>v.rule));
  assert.equal(split.length, 2);
  assert.match(split.find(v=>v.rule==='number')!.matched!, /72、118/);
});

test('合并保留整屏顺序和原文，去除重复与子串后追加半屏原文', () => {
  assert.deepEqual(mergeTranscripts(['原行Ｂ','原行Ａ','切线'],['原行 B','跨切线文字','小字'],['小字','末行']),
    {lines:['原行Ｂ','原行Ａ','切线','跨切线文字','小字','末行'],added:['跨切线文字','小字','末行']});
});

test('整屏、奇数高度尾屏以及短于重叠区的尾屏均不越界', () => {
  for (const [height,upper,lower] of [[1536,828,828],[513,316,317],[65,65,65]]) {
    const [top,bottom] = halfRegions(1024,height);
    assert.deepEqual(top,{left:0,top:0,width:1024,height:upper});
    assert.deepEqual(bottom,{left:0,top:height-lower,width:1024,height:lower});
    assert.equal(top.height-bottom.top, Math.min(height,120));
  }
});

test('整屏失败保留半屏，whole 开关只调用整屏', async t => {
  const previous = process.env.DRAFT_TRANSCRIBE;
  t.after(() => {
    if (previous === undefined) delete process.env.DRAFT_TRANSCRIBE;
    else process.env.DRAFT_TRANSCRIBE = previous;
  });
  for (const mode of ['merged','whole']) {
    process.env.DRAFT_TRANSCRIBE = mode;
    let calls = 0;
    const result = await checkDraft(await picture(),{},[],{async structured(req) {
      if (req.task !== 'draft_transcribe') return {items:[]};
      calls++;
      const {height} = await sharp(req.images![0]).metadata();
      if (mode === 'merged' && height === 1536) throw Error();
      return {lines:['原文']};
    }});
    assert.ok('items' in result);
    assert.equal(result.transcribeMode,mode);
    assert.equal(calls,mode === 'whole' ? 2 : 7);
    assert.deepEqual(result.uncheckedScreens,[]);
    assert.deepEqual(result.transcript?.[0],{screen:1,lines:['原文']});
    assert.deepEqual(result.transcribeStats?.[0], mode === 'whole'
      ? {screen:1,whole:1,top:0,bottom:0,added:[]}
      : {screen:1,whole:-1,top:1,bottom:1,added:['原文']});
  }
});
test('合并抄字：整屏抄出的短行不会因为被别的行包含而丢掉', async () => {
  const {mergeTranscripts} = await import('./draft-check.ts');
  const r = mergeTranscripts(['SUGAR RUSH','S','70','170-175'], ['SUGAR RU','170-175','补充小字'], ['70']);
  assert.deepEqual(r.lines, ['SUGAR RUSH','S','70','170-175','补充小字']);
  assert.deepEqual(r.added, ['补充小字']);
});
test('商品印花被裁掉半截时的误读算商品本身的字，无意义符号不收', async () => {
  const {isProductText, mergeTranscripts} = await import('./draft-check.ts');
  const print = ['SUGAR','RUSH'];
  for (const misread of ['SUGAR BUSH','SUGAR BUG','SUGAR BU','SUGAR','sugar rush']) assert.ok(isProductText(misread, print), misread);
  for (const real of ['四季百搭','XXXL 76 126','S','BUG']) assert.ok(!isProductText(real, print), real);
  assert.deepEqual(mergeTranscripts(['⋮','标题'],['⋮'],[]).lines, ['标题']);
});
