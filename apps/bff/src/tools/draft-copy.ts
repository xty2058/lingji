import { createModels, extractJson, type TextModel } from '../detail/models.ts';
import { applyRules } from './draft-rules.ts';
import { problem } from './types.ts';

export type Copy = { sections: {title:string; lines:string[]}[] };
export const copyFirst = () => process.env.DRAFT_COPY_FIRST !== '0';
export function splitFacts(facts:string) {
  return facts.split(/[；;。\n]/u).map(s => s.trim()).filter(Boolean).map((text,i) => ({index:i+1,text}));
}
export function validateCopy(value:any, editing = false): Copy {
  if (!Array.isArray(value?.sections) || !value.sections.length || value.sections.length > 18)
    return problem(400,'文案须包含 1–18 段');
  let total = 0;
  function field(v:unknown,max:number,label:string) {
    if (typeof v !== 'string' || (!editing && !v.trim()) || [...v].length > max) return problem(400,label+'须为 1–'+max+' 字');
    total += [...v].length;
    return v;
  }
  const sections = value.sections.map((s:any) => {
    const title = field(s?.title,20,'标题');
    if (!Array.isArray(s.lines) || !s.lines.length || s.lines.length > 6) return problem(400,'每段须包含 1–6 句正文');
    return {title,lines:s.lines.map((v:unknown) => field(v,40,'正文'))};
  });
  if (total > 1500) problem(400,'文案合计不能超过 1500 字');
  return {sections};
}
export function draftFields(p:any) {
  for (const [key,max] of [['product',100],['facts',1000],['style',200]] as const) {
    const value = p?.[key] ?? '';
    if (typeof value !== 'string' || (key !== 'style' && !value.trim()) || [...value].length > max)
      problem(400,'请检查商品名、商品事实和风格要求的长度');
  }
  if (!['short','medium','long'].includes(p.length ?? 'short')) problem(400,'长度无效');
  return {product:p.product as string,facts:p.facts as string,style:String(p.style ?? '')};
}
export function warnings(evidence:ReturnType<typeof draftFields>,line:string,screen:number) {
  return applyRules({...evidence,productText:[],screens:[{screen,lines:[line]}]}).map(v => v.reason);
}
export async function generateCopy(p:any,mock:boolean,image?:Buffer,text:TextModel=createModels(false).text) {
  const evidence = draftFields(p);
  const facts = splitFacts(evidence.facts);
  if (!facts.length) return problem(400,'请填写至少一条商品事实');
  const target = p.length === 'long' ? [11,18] : p.length === 'medium' ? [6,10] : [3,5];
  const clip = (v:unknown,max:number) => typeof v === 'string' ? [...v.trim()].slice(0,max).join('') : '';
  const sources = (v:unknown) => Array.isArray(v) ? [...new Set<number>(v.filter(n => Number.isInteger(n) && n >= 1 && n <= facts.length))] : [];
  for (let attempt=0;attempt<2;attempt++) {
    try {
      const raw = mock ? {sections:facts.slice(0,target[1]).map(f => ({title:'商品细节',lines:[{text:f.text,source:[f.index]}]}))} :
        await text.structured({task:'draft_copy',timeoutMs:60_000,temperature:0.3,input:{...evidence,facts,target},images:image ? [image] : [],
          system:'按目标段数范围撰写详情页。每段标题最多12字，1–4句正文，每句最多24字。只能改写编号事实，不得增加卖点、数字、尺码、颜色、产地、人群或场景。每句 source 必须列出依据的事实编号。通用栏目标题可用空 titleSource。返回 JSON {sections:[{title,titleSource,lines:[{text,source}]}]}。'});
      const parsed = typeof raw === 'string' ? extractJson(raw) : raw as any;
      let remaining = 1500;
      const sections = parsed.sections.flatMap((s:any,i:number) => {
        const title = clip(s?.title,12);
        if (!title || !Array.isArray(s.lines)) return [];
        const candidates = s.lines.flatMap((l:any) => {
          const line = clip(l?.text,24), source = sources(l?.source);
          return line && source.length ? [{text:line,source,warnings:warnings(evidence,line,i+1)}] : [];
        }).slice(0,4);
        let available = remaining - [...title].length;
        const lines = candidates.filter((l:{text:string}) => {
          const size = [...l.text].length;
          if (size > available) return false;
          available -= size;
          return true;
        });
        if (lines.length) remaining = available;
        return lines.length ? [{title,titleSource:sources(s.titleSource),lines}] : [];
      }).slice(0,target[1]);
      if (sections.length) return {facts,sections,mock};
    } catch { /* 无法解析或模型失败时再试一次 */ }
  }
  return problem(502,'未能生成有事实依据的文案，请重试');
}
