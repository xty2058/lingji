import {parseArgs} from 'node:util';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import sharp from 'sharp';
import * as checker from './draft-check.ts';

type Item = {content:string; matched?:string; certainty?:'sure'|'review'|'maybe'; source?:'rule'|'ai'};
type Result = {error:string} | {items:Item[]; mode?:string; uncheckedScreens?:number[]; transcript?:{lines:string[]}[]; transcribeStats?:{added:string[]}[]; aiError?:string};
async function main() {
  const {values} = parseArgs({options:{
    image:{type:'string'},'product-image':{type:'string',multiple:true},product:{type:'string'},
    facts:{type:'string'},style:{type:'string'},runs:{type:'string',default:'5'},out:{type:'string'},
    expect:{type:'string'},forbid:{type:'string'},mode:{type:'string'},transcribe:{type:'string'},
  }});
  const runs = Number(values.runs);
  if (!values.image || !values.out || !Number.isSafeInteger(runs) || runs < 1 ||
      (values.mode && !['legacy','rules'].includes(values.mode))) throw Error('参数错误');
  if (values.transcribe !== undefined) {
    if (!['whole','merged'].includes(values.transcribe)) throw Error('抄字模式错误');
    process.env.DRAFT_TRANSCRIBE = values.transcribe;
  }
  if (values.mode) process.env.DRAFT_CHECK_MODE = values.mode;
  const draft = await readFile(values.image);
  const inputs = await Promise.all((values['product-image'] ?? []).map(path=>sharp(path).png().toBuffer()));
  const params = {product:values.product ?? '',facts:values.facts ?? '',style:values.style ?? ''};
  await mkdir(values.out,{recursive:true});
  const rows = ['# 草稿核对评测','','| 次数 | 确定 | 待确认 | AI 可能 | 抄出的总行数 | 只靠半屏补上的行数 | 用时（秒） | 状态 |','|---:|---:|---:|---:|---:|---:|---:|---|'];
  const frequencies = new Map<string,number>();
  const results: Result[] = [];
  for (let i=1;i<=runs;i++) {
    const start = performance.now();
    let result: Result;
    try {
      // 后端提交独立回滚后，旧接口的第三个参数是模型，使用两参数调用。
      result = 'checkDraftLegacy' in checker
        ? await Reflect.apply(checker.checkDraft,undefined,[draft,params,inputs])
        : await (await import('./draft-check.ts')).checkDraft(draft,params);
    } catch { result = {error:'核对没有完成'}; }
    const elapsed = ((performance.now()-start)/1000).toFixed(2);
    await writeFile(join(values.out,`第${i}次.json`),JSON.stringify(result,null,2)+'\n');
    results.push(result);
    const counts = ['sure','review','maybe'].map(level => 'items' in result ?
      result.items.filter(item=>(item.certainty ?? 'maybe')===level).length : '—');
    const status = 'error' in result ? '失败' : [result.uncheckedScreens?.length ? '部分屏未核对' : '',result.aiError].filter(Boolean).join('，') || '完成';
    const total = 'items' in result ? result.transcript?.reduce((sum,s) => sum + s.lines.length,0) : undefined;
    const added = 'items' in result ? result.transcribeStats?.flatMap(s => s.added) : undefined;
    for (const line of added ?? []) frequencies.set(line,(frequencies.get(line) ?? 0) + 1);
    rows.push(`| ${i} | ${counts.join(' | ')} | ${total ?? '—'} | ${added?.length ?? '—'} | ${elapsed} | ${status} |`);
  }
  for (const [label,list] of [['预期报出',values.expect],['误报',values.forbid]]) {
    for (const word of new Set(list?.split(/[,，]/).map(s=>s.trim()).filter(Boolean))) {
      const count = results.filter(r=>'items' in r && r.items.some(i=>i.content.includes(word) || i.matched?.includes(word))).length;
      rows.push('',`- ${label}「${word}」：${count}/${runs} 次`);
    }
  }
  const hard = results.flatMap(r=>'items' in r && r.mode === 'rules' ? [JSON.stringify(r.items.filter(i=>i.source==='rule'))] : []);
  const consistency = new Set(hard).size > 1 ? '不一致' : hard.length === runs && runs > 1 ? '完全一致' : '无法判定';
  rows.push('',`硬规则跨次结果：${consistency}（${hard.length}/${runs} 次有规则结果）。`);
  rows.push('', '## 只靠半屏补上的行及出现次数', '');
  for (const [line,count] of frequencies) rows.push(`- ${JSON.stringify(line)}（${count} 次）`);
  if (!frequencies.size) rows.push('无记录');
  await writeFile(join(values.out,'汇总.md'),rows.join('\n')+'\n');
}
main().catch(()=>{console.error('评测未完成，请检查参数、输入图片及输出目录。');process.exitCode=1;});
