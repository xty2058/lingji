import type { Copy } from './draft-copy.ts';
import sharp from 'sharp';
import { createModels, extractJson, type TextModel } from '../detail/models.ts';
import type { Params } from './types.ts';

import { applyRules, excerpt, groupRuleItems, normalize, type Finding, type Screen } from './draft-rules.ts';

const kinds = ['number', 'spec', 'claim', 'scene'] as const;
type TranscribeStats = {screen:number; whole:number; top:number; bottom:number; added:string[]};
type Checked = { items: Finding[]; summary: string; screensChecked: number; totalScreens: number;
  copyCheck?: ReturnType<typeof compareCopy>["copyCheck"];
  transcribeMode?: 'whole' | 'merged'; transcribeStats?: TranscribeStats[];
  mode?: 'rules' | 'legacy'; uncheckedScreens?: number[]; aiError?: string; transcript?: Screen[]; productText?: string[] };
export type DraftCheck = Checked | {error: string};

export async function sliceDraft(data: Buffer) {
  const {width, height} = await sharp(data).metadata();
  const scaledHeight = Math.max(1, Math.round(height * 1024 / width));
  const totalScreens = Math.ceil(scaledHeight / 1536);
  const images: Buffer[] = [];
  for (let i = 0; i < Math.min(8, totalScreens); i++) {
    const top = i * 1536;
    images.push(await sharp(data).resize(1024, scaledHeight, {fit:'fill'})
      .extract({ left:0, top, width:1024, height:Math.min(1536, scaledHeight - top) }).png().toBuffer());
  }
  return { images, totalScreens };
}

export function halfRegions(width: number, height: number) {
  const overlap = Math.min(120, height);
  const bottomStart = Math.floor((height - overlap) / 2);
  return [
    {left:0, top:0, width, height:bottomStart + overlap},
    {left:0, top:bottomStart, width, height:height - bottomStart},
  ];
}

export function mergeTranscripts(whole: string[], top: string[], bottom: string[]) {
  const unique = new Map<string, {line:string; fromHalf:boolean}>();
  for (const rows of [whole, top, bottom]) {
    for (const line of rows) {
      if (!meaningful(line)) continue;
      const key = normalize(line);
      if (!unique.has(key)) unique.set(key, {line, fromHalf:rows !== whole});
    }
  }
  const keys = [...unique.keys()];
  // 只丢掉「半屏里抄出、又被别的行包含」的半截行；整屏抄出的行一律保留（如尺码表里单独的 70 不能因为有 170-175 被丢掉）
  const kept = [...unique].filter(([key,row]) => !row.fromHalf || !keys.some(other => other !== key && other.includes(key)));
  return {lines:kept.map(([,row]) => row.line), added:kept.flatMap(([,row]) => row.fromHalf ? [row.line] : [])};
}

export function parseCheck(raw: unknown, screensChecked: number, totalScreens: number): Checked {
  const data = typeof raw === 'string' ? extractJson(raw) : raw;
  if (!data || typeof data !== 'object' || !('items' in data) || !Array.isArray(data.items) ||
      !('summary' in data) || typeof data.summary !== 'string' || !data.summary.trim()) throw new Error('核对格式错误');
  const short = (v: unknown, max: number) => typeof v === 'string' && !!v.trim() && [...v.trim()].length <= max;
  const items: Finding[] = [];
  for (const item of data.items) {
    if (item && Number.isInteger(item.screen) && item.screen >= 1 && item.screen <= screensChecked &&
        kinds.includes(item.kind) && short(item.content,60) && short(item.reason,40)) {
      items.push({screen:item.screen, kind:item.kind, content:item.content.trim(), reason:item.reason.trim()});
    }
  }
  return {items, summary:data.summary.trim(), screensChecked, totalScreens};
}

export async function checkDraftLegacy(data: Buffer, params: Params, text: TextModel = createModels(false).text): Promise<DraftCheck> {
  try {
    const {images,totalScreens} = await sliceDraft(data);
    const raw = await text.structured({task:'draft_check', images, timeoutMs:60_000,
      input:{product:params.product, facts:params.facts, style:params.style || ''},
      system:'按图片顺序逐屏核对具体数字、规格、参数表、产地、人物、场景声明及卖点，配色参照风格要求。仅列出商品事实里找不到依据的内容。返回 JSON {items:[{screen:从1起的屏号,content:图上原文或描述（最多60字）,reason:缺少依据的原因（最多40字）,kind:"number|spec|claim|scene" 四选一}],summary:一句话总结}。没有发现时 items 返回空数组。'});
    return {...parseCheck(raw, images.length, totalScreens), mode:'legacy'};
  } catch {
    return {error:'核对没有完成'};
  }
}

async function retry<T>(call: () => Promise<T>) {
  try { return await call(); } catch { return call(); }
}
function object(raw: unknown): Record<string, unknown> {
  const value = typeof raw === 'string' ? extractJson(raw) : raw;
  if (!value || typeof value !== 'object') throw Error('核对格式错误');
  return value as Record<string,unknown>;
}
function similarity(left:string,right:string) {
  const a = [...left], b = [...right];
  let row = Array.from({length:b.length+1},(_,i) => i);
  for (const ch of a) {
    const next = [row[0]+1];
    for (let j=0;j<b.length;j++) next.push(Math.min(next[j]+1,row[j+1]+1,row[j]+Number(ch !== b[j])));
    row = next;
  }
  return 1-row[b.length]/Math.max(a.length,b.length);
}
// 商品本身印着的字（印花、标签）。长图里印花常被画面裁掉半截，抄字会把「SUGAR RUSH」读成「SUGAR BUSH」「SUGAR BUG」，
// 所以除了包含关系，和商品图上的字只差一两个字母的也算商品本身的字，不当成编造或文案错字。
export function isProductText(line: string, productText: string[]) {
  const key = normalize(line);
  if (!key) return true;
  const product = productText.map(normalize).filter(Boolean);
  const joined = product.join('');
  // 单个字母（如尺码 S）太短，不按包含关系算
  if (key.length >= 2 && (product.some(p => p.includes(key)) || joined.includes(key))) return true;
  return [...product, joined].some(p => p.length >= 4 && key.length >= 4 && similarity(p, key) >= 0.6);
}
// 「⋮」这类没有文字和数字的行不算抄出的字
const meaningful = (line: string) => /[\p{L}\p{N}]/u.test(line);
export function compareCopy(copy:Copy,screens:Screen[],evidence:{product:string;facts:string;style:string;productText:string[]}) {
  const entries = copy.sections.flatMap(s => [s.title,...s.lines]).map(text => ({text,key:normalize(text),found:false}));
  const items:Finding[] = [];
  let extra = 0, mismatched = 0;
  for (const {screen,lines} of screens) for (const content of lines) {
    const line = normalize(content);
    if (!line || isProductText(content, evidence.productText)) continue;
    // 单个字（如尺码表里的 S）太短，不按「被文案包含」算一致
    const same = entries.filter(e => e.key && (line.includes(e.key) || ([...line].length >= 2 && e.key.includes(line))));
    if (same.length) { same.forEach(e => { e.found=true; }); continue; }
    let best = '', score = 0;
    for (const entry of entries) {
      const ratio = similarity(entry.key,line);
      if (ratio > score) { score=ratio; best=entry.text; }
    }
    const wrong = score >= 0.6;
    if (wrong) mismatched++; else extra++;
    const [hit] = applyRules({...evidence,screens:[{screen,lines:[content]}]});
    items.push({screen,content,rule:wrong ? 'mismatch' : 'extra',kind:'claim',certainty:'sure',source:'rule',
      reason:wrong ? '确认的文案是「'+best+'」' : '确认的文案里没有这句',...(hit ? {matched:hit.matched} : {})});
  }
  const missing = entries.filter(e => !e.found).map(e => e.text);
  // 可灵自己加的整块内容（如尺码表）会抄成很多行，同一屏「多出来的字」合并成一条，条数才稳定
  const grouped: Finding[] = [];
  for (const item of items) {
    const prev = item.rule === 'extra' ? grouped.find(g => g.rule === 'extra' && g.screen === item.screen) : undefined;
    if (!prev) { grouped.push({...item}); continue; }
    prev.content = excerpt(prev.content + '；' + item.content);
    const words = [...new Set([prev.matched, item.matched].flatMap(v => (v ?? '').split('、')).filter(Boolean))];
    if (words.length) prev.matched = words.join('、');
    prev.reason = '确认的文案里没有这些字';
  }
  items.splice(0, items.length, ...grouped);
  return {items,copyCheck:{total:entries.length,matched:entries.length-missing.length,extra,mismatched,missing}};
}
export async function checkDraft(data: Buffer, params: Params, productImages: Buffer[] = [],
  text: TextModel = createModels(false).text): Promise<DraftCheck> {
  if (process.env.DRAFT_CHECK_MODE === 'legacy' && !params.copy) return checkDraftLegacy(data,params,text);
  try {
    const {images,totalScreens} = await sliceDraft(data);
    const transcribeMode = process.env.DRAFT_TRANSCRIBE === 'whole' ? 'whole' : 'merged';
    const viewsPerScreen = transcribeMode === 'whole' ? 1 : 3;
    const inputs: (() => Promise<Buffer>)[] = [];
    for (const image of images) {
      inputs.push(async () => image);
      if (transcribeMode === 'merged') {
        const {width,height} = await sharp(image).metadata();
        for (const region of halfRegions(width,height)) {
          inputs.push(() => sharp(image).extract(region).png().toBuffer());
        }
      }
    }
    const productStart = inputs.length;
    for (const image of productImages) inputs.push(async () => image);
    const lines: (string[] | undefined)[] = [];
    let cursor = 0;
    async function worker() {
      while (cursor < inputs.length) {
        const index = cursor++;
        const image = await inputs[index]().catch(() => undefined);
        if (!image) continue;
        lines[index] = await retry(async () => {
          const raw = await text.structured({task:'draft_transcribe',temperature:0,timeoutMs:60_000,
            input:{},images:[image],system:'把图上所有可见文字逐行原样抄下来，不翻译、不改写、不补全，看不清的不写。返回 JSON {"lines":["..."]}，无文字时返回空列表。'});
          const {lines} = object(raw);
          if (!Array.isArray(lines) || !lines.every(v => typeof v === 'string')) throw Error('抄字格式错误');
          return lines.filter(v => v.trim());
        }).catch(() => undefined);
      }
    }
    await Promise.all(Array.from({length:Math.min(6,inputs.length)},worker));
    const transcript: Screen[] = [];
    const uncheckedScreens: number[] = [];
    const transcribeStats: TranscribeStats[] = [];
    images.forEach((_,i) => {
      const [whole,top,bottom] = lines.slice(i * viewsPerScreen,(i + 1) * viewsPerScreen);
      const merged = transcribeMode === 'whole' ? {lines:whole ?? [], added:[]} :
        mergeTranscripts(whole ?? [],top ?? [],bottom ?? []);
      const missing = transcribeMode === 'whole' ? 0 : -1;
      transcribeStats.push({screen:i+1, whole:whole?.length ?? -1, top:top?.length ?? missing,
        bottom:bottom?.length ?? missing, added:merged.added});
      if (whole || top || bottom) transcript.push({screen:i+1,lines:merged.lines});
      else uncheckedScreens.push(i+1);
    });
    if (!transcript.length) return {error:'核对没有完成'};
    const productText = lines.slice(productStart).flatMap(v => v ?? []);
    const evidence = {product:String(params.product ?? ''),facts:String(params.facts ?? ''),style:String(params.style ?? ''),productText};
    const comparison = params.copy ? compareCopy(params.copy as Copy,transcript,evidence) : undefined;
    const items = comparison?.items ?? applyRules({...evidence,screens:transcript});
    const hard = items.slice();
    const review = () => retry(async () => {
      const raw = await text.structured({task:'draft_review',temperature:0,timeoutMs:60_000,
        input:{...evidence,screens:transcript},images:transcript.map(s => images[s.screen-1]),
        system:comparison ? '文字问题已由比对处理。只看没有依据的人物、场景。按 screens 屏号返回 JSON {items:[{screen,kind:"scene",quote:"描述",reason:"原因"}]}。' : '图片按 screens 顺序提供，使用其 screen 屏号。只列没有依据的内容，商品图已有文字为依据。文字 quote 必须从该屏抄字原样复制一句。人物、场景用 scene，quote 写简短描述。返回 JSON {"items":[{"screen":1,"kind":"number|spec|claim|wording|scene","quote":"原文","reason":"原因"}]}。没有问题返回空 items，不硬挑。'});
      const {items} = object(raw);
      if (!Array.isArray(items)) throw Error('补充判断格式错误');
      return items;
    });
    const reviews = await Promise.allSettled([review(),review()]);
    const seen = new Set<string>();
    for (const result of reviews) if (result.status === 'fulfilled') for (const item of result.value) {
      if (!item || (comparison && item.kind !== 'scene') || ![...kinds,'wording'].includes(item.kind) || typeof item.quote !== 'string' ||
          typeof item.reason !== 'string' || !item.reason.trim()) continue;
      const screen = transcript.find(s => s.screen === item.screen);
      const quote = normalize(item.quote);
      if (!screen || !quote) continue;
      if (item.kind !== 'scene') {
        const rows = screen.lines.filter(line => normalize(line).includes(quote));
        if (!rows.length || rows.some(line => hard.some(h => h.screen === screen.screen && h.content === excerpt(line))) ||
            isProductText(item.quote, productText)) continue;
      }
      // 场景类是模型自己写的描述，两次措辞不同，按屏只留一条
      const key = screen.screen+'|'+(item.kind === 'scene' ? 'scene' : quote);
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({screen:screen.screen,kind:item.kind,content:excerpt(item.quote.trim()),reason:item.reason.trim(),source:'ai',certainty:'maybe'});
    }
    if (!comparison) items.splice(0,items.length,...groupRuleItems(items));
    const levels = ['sure','review','maybe'] as const;
    const rank = (v: Finding) => levels.indexOf(v.certainty ?? 'maybe');
    items.sort((a,b) => rank(a)-rank(b) || a.screen-b.screen);
    const labels = ['确定没有依据','待确认','AI 认为可能没有依据'];
    const summary = levels.flatMap((level,i) => {
      const count = items.filter(v => v.certainty === level).length;
      return count ? [labels[i]+' '+count+' 处'] : [];
    }).join('，') || '未发现明显编造';
    return {items,summary,...(comparison && {copyCheck:comparison.copyCheck}),mode:'rules',transcribeMode,transcribeStats,screensChecked:transcript.length,totalScreens,uncheckedScreens,transcript,productText,
      ...(reviews.every(r => r.status === 'rejected') ? {aiError:'补充判断没有完成'} : {})};
  } catch { return {error:'核对没有完成'}; }
}
