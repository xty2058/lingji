import test from 'node:test';
import assert from 'node:assert/strict';
import { compareCopy } from './draft-check.ts';
import { generateCopy, splitFacts, validateCopy } from './draft-copy.ts';
import { draftPrompt } from './prompts.ts';

const evidence = {facts:'棉',product:'上衣',style:'',productText:['印花']};
test('拆分事实保留逗号、顿号',() => {
  assert.deepEqual(splitFacts(' A,B；；C、D;。E\n F '),['A,B','C、D','E','F'].map((text,i) => ({text,index:i+1})));
});
test('生成失败重试、裁剪和来源过滤，提示对应句子',async () => {
  let attempts=0;
  const result = await generateCopy(evidence,false,undefined,{async structured(req) {
    assert.equal(req.temperature,0.3);
    const lines = [{text:'暂无出处',source:[42]}];
    if (++attempts===2) lines.push({text:'四季'+'棉'.repeat(30),source:[1,2]});
    return {sections:[{title:'标'.repeat(20),lines,titleSource:[3]}]};
  }});
  assert.equal(attempts,2);
  assert.deepEqual(result.sections,[{title:'标'.repeat(12),titleSource:[],lines:[{text:'四季'+'棉'.repeat(22),source:[1],warnings:['商品依据里没有「四季」']}]}]);
});
test('提交文案的结构和各项上限',() => {
  const section = {title:'标'.repeat(20),lines:Array(6).fill('字'.repeat(40))};
  assert.deepEqual(validateCopy({sections:[section]}),{sections:[section]});
  for (const sections of [null,[],[{}],[{...section,title:'长'+section.title}],[{...section,lines:['a'.repeat(41)]}],
    [{...section,lines:Array(7).fill('字')}],Array(19).fill({title:'标',lines:['句']}),Array(6).fill(section)]) {
    assert.throws(() => validateCopy({sections}),{status:400});
  }
});
test('出图逐字指令只随确认文案追加',() => {
  const base = draftPrompt(evidence);
  assert.ok(!base.includes('逐字照写'));
  const prompt = draftPrompt({...evidence,copy:{sections:[{title:'商品细节',lines:['正文第一句','正文第二句']}]}});
  for (const term of [base,'逐字照写','商品细节','正文第一句','正文第二句']) assert.ok(prompt.includes(term));
});
test('包含关系、商品文字、相似度边界及规则合并',() => {
  const result = compareCopy({sections:[{title:'四季',lines:['棉质衣领','ABCDE','留白']}]},
    [{screen:1,lines:['四季','棉质','ABC99','AB999','印花']}], evidence);
  assert.deepEqual(result.copyCheck,{total:4,matched:2,mismatched:1,extra:1,missing:['ABCDE','留白']});
  assert.deepEqual(result.items.map(i=>[i.rule,i.matched]),[['mismatch','99'],['extra','999']]);
});

test('逐字比对：单字不算一致，同屏多出来的字合并成一条', async () => {
  const {compareCopy} = await import('./draft-check.ts');
  const copy = {sections:[{title:'尺码信息',lines:['尺码 S 到 XXL']}]};
  const r = compareCopy(copy,[{screen:5,lines:['尺码信息','尺码 S 到 XXL','S','66','106','XXXL 76']}],
    {product:'T恤',facts:'尺码 S 到 XXL',style:'',productText:['SUGAR','RUSH']});
  assert.equal(r.items.length,1);
  assert.equal(r.items[0].rule,'extra');
  assert.match(r.items[0].content,/S；66；106；XXXL 76/);
  assert.equal(r.copyCheck.extra,4);
  assert.deepEqual(r.copyCheck.missing,[]);
});
