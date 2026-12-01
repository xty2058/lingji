// 直播切片里不依赖外部服务的计算：分块、归属、开窗、校验、修边界、去重、字幕。全部是纯函数，方便测试。
import type { Line } from './types.ts';

export const CHUNK_SEC = 280;       // 每块音频 4 分 40 秒：千问的同步识别单次最长 5 分钟，加上前后各 1 秒的重叠也不能超
export const CHUNK_PAD_SEC = 1;     // 每块前后多带 1 秒，避免块边界上的句子被切坏
export const WINDOW_SEC = 30 * 60;  // 挑片段时每 30 分钟的字幕一窗
export const WINDOW_OVERLAP_SEC = 2 * 60;
export const WINDOW_CHARS = 24_000;
export const MIN_CLIP_SEC = 20;
export const MAX_CLIP_SEC = 90;

export function planChunks(durationSec: number): Array<{ index: number; start: number; end: number }> {
  const chunks = [];
  for (let start = 0, index = 0; start < durationSec; start += CHUNK_SEC, index += 1) chunks.push({ index, start, end: Math.min(durationSec, start + CHUNK_SEC) });
  return chunks;
}

/**
 * 把一块音频的识别结果换算成整段录像的时间，并只保留"中点落在这一块负责范围内"的句子。
 * 相邻两块有重叠，同一句话会被识别两次；按中点归属后每句话只会留在一块里，不重复也不丢。
 */
export function assignToChunk(segments: Line[], chunk: { start: number; end: number }, extractedFrom: number): Line[] {
  return segments
    .map((s) => ({ start: s.start + extractedFrom, end: s.end + extractedFrom, text: s.text.replace(/\s+/g, ' ').trim() }))
    .filter((s) => s.text && s.end > s.start)
    .filter((s) => { const mid = (s.start + s.end) / 2; return mid >= chunk.start && mid < chunk.end; })
    .map((s) => ({ start: Math.max(0, round(s.start)), end: round(s.end), text: s.text }));
}

/** 把长字幕切成有重叠的窗口，返回每窗的起止行号（含）。 */
export function planWindows(lines: Line[]): Array<{ index: number; fromLine: number; toLine: number }> {
  const windows: Array<{ index: number; fromLine: number; toLine: number }> = [];
  let from = 0;
  while (from < lines.length) {
    let to = from;
    let chars = 0;
    while (to + 1 < lines.length && lines[to + 1].end - lines[from].start <= WINDOW_SEC && chars + lines[to + 1].text.length <= WINDOW_CHARS) { to += 1; chars += lines[to].text.length; }
    windows.push({ index: windows.length, fromLine: from, toLine: to });
    if (to >= lines.length - 1) break;
    // 下一窗往回退一段，让跨窗口的片段有机会被完整看到
    let next = to + 1;
    while (next > from + 1 && lines[to].end - lines[next - 1].start < WINDOW_OVERLAP_SEC) next -= 1;
    from = next;
  }
  return windows;
}

const clock = (sec: number) => `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

/** 给模型看的字幕：行号|时间|文本。模型只需要报行号，不用自己算时间。 */
export function formatWindow(lines: Line[], fromLine: number, toLine: number): string {
  const out = [];
  for (let i = fromLine; i <= toLine; i += 1) out.push(`${i}|${clock(lines[i].start)}|${lines[i].text}`);
  return out.join('\n');
}

export interface Pick { fromLine: number; toLine: number; start: number; end: number; title: string; kind: string; product: string; reason: string; score: number }

const KINDS = new Set(['卖点', '价格', '演示', '催单', '痛点', '其他']);
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** 校验模型返回的片段：行号必须落在这一窗里；不合格的丢弃。然后把边界修到合适的时长。 */
export function parsePicks(raw: unknown, lines: Line[], fromLine: number, toLine: number): Pick[] {
  const list = Array.isArray((raw as any)?.clips) ? (raw as any).clips : [];
  const picks: Pick[] = [];
  for (const item of list) {
    const a = Number(item?.start_line);
    const b = Number(item?.end_line);
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < fromLine || b > toLine || a > b) continue;
    const title = str(item?.title, 30);
    if (!title) continue;
    const [f, t] = fitDuration(lines, a, b);
    picks.push({
      fromLine: f, toLine: t, start: lines[f].start, end: Math.min(lines[t].end, lines[f].start + MAX_CLIP_SEC),
      title, kind: KINDS.has(item?.kind) ? item.kind : '其他', product: str(item?.product, 40), reason: str(item?.reason, 120),
      score: Math.max(0, Math.min(100, Math.round(Number(item?.score) || 0))),
    });
  }
  return picks;
}

/** 太短就沿着字幕行往后、再往前延长；太长就从末尾按行截断。边界始终落在完整的句子上。 */
export function fitDuration(lines: Line[], from: number, to: number): [number, number] {
  const dur = () => lines[to].end - lines[from].start;
  while (dur() > MAX_CLIP_SEC && to > from) to -= 1;
  while (dur() < MIN_CLIP_SEC && to + 1 < lines.length && lines[to + 1].end - lines[from].start <= MAX_CLIP_SEC) to += 1;
  while (dur() < MIN_CLIP_SEC && from > 0 && lines[to].end - lines[from - 1].start <= MAX_CLIP_SEC) from -= 1;
  return [from, to];
}

/** 不同窗口可能挑到同一段：按分数从高到低保留，和已保留片段重叠超过一半的丢掉。最后按时间排序。 */
export function dedupe<T extends { start: number; end: number; score: number }>(picks: T[], limit: number): T[] {
  const kept: T[] = [];
  for (const pick of [...picks].sort((a, b) => b.score - a.score)) {
    if (pick.end - pick.start < MIN_CLIP_SEC / 2) continue;
    const clash = kept.some((k) => {
      const overlap = Math.min(k.end, pick.end) - Math.max(k.start, pick.start);
      return overlap > 0.5 * Math.min(k.end - k.start, pick.end - pick.start);
    });
    if (!clash) kept.push(pick);
    if (kept.length >= limit) break;
  }
  return kept.sort((a, b) => a.start - b.start);
}

/** 按录像时长决定最多给多少个候选：大约每 8 分钟一个，最少 3 个，最多 12 个。 */
export function candidateLimit(durationSec: number): number {
  return Math.max(3, Math.min(12, Math.ceil(durationSec / 60 / 8)));
}

// ---------- 字幕 ----------

const assTime = (sec: number) => {
  const cs = Math.max(0, Math.round(sec * 100));
  return `${Math.floor(cs / 360000)}:${String(Math.floor(cs / 6000) % 60).padStart(2, '0')}:${String(Math.floor(cs / 100) % 60).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
};

/** 中文没有空格，按字数折行：每行最多 maxChars 个字，最多两行，尽量在标点后断开。 */
export function wrapText(text: string, maxChars = 16): string[] {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return [text];
  let cut = Math.ceil(chars.length / 2);
  for (let d = 0; d <= 4; d += 1) {
    if (/[，。！？、；,.!?;]/.test(chars[cut - 1 + d] ?? '')) { cut += d; break; }
    if (/[，。！？、；,.!?;]/.test(chars[cut - 1 - d] ?? '')) { cut -= d; break; }
  }
  return [chars.slice(0, cut).join(''), chars.slice(cut, cut + maxChars + 4).join('')];
}

/** 生成片段内的字幕文件（ASS）。时间换算成相对片段开头。 */
export function buildAss(lines: Line[], clipStart: number, clipEnd: number, font: string): string {
  const head = [
    '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 720', 'PlayResY: 1280', 'WrapStyle: 2', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    // BorderStyle 3：每行字下面垫一块半透明黑底（libass 用 OutlineColour 当底色，Outline 是底色外扩的边距），压在原画面的文字上也能看清
    `Style: Default,${font.replace(/,/g, ' ')},46,&H00FFFFFF,&H00FFFFFF,&H59000000,&H00000000,1,0,0,0,100,100,0,0,3,10,0,2,40,40,170,1`, '',
    '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  const events = lines
    .filter((l) => l.end > clipStart && l.start < clipEnd)
    .map((l) => {
      const text = wrapText(l.text.replace(/[{}\\\r\n]/g, ' ')).join('\\N');
      return `Dialogue: 0,${assTime(Math.max(l.start, clipStart) - clipStart)},${assTime(Math.min(l.end, clipEnd) - clipStart)},Default,,0,0,0,,${text}`;
    });
  return [...head, ...events, ''].join('\n');
}

const round = (n: number) => Math.round(n * 100) / 100;

/** 品牌名、商品名关键词：按逗号、顿号、空格拆开，去空、去重，每个最多 20 字，最多 20 个。 */
export function parseKeywords(value: unknown): string[] {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,，、;；\s]+/) : [];
  const out: string[] = [];
  for (const item of list) {
    const word = typeof item === 'string' ? item.trim() : '';
    if (!word || [...word].length > 20 || out.includes(word)) continue;
    out.push(word);
    if (out.length >= 20) break;
  }
  return out;
}

/** 关键词纠错：让文本模型找出逐字稿里「听起来像关键词」的错别字。只给它行号和原文。 */
export const TERMS_PROMPT = '下面是一场直播的语音识别逐字稿，每行开头是行号。这场直播会频繁提到给定的关键词（品牌名、商品名），语音识别常把它们写成读音相同或相近的其他词。请逐行检查：把每个关键词和行里的词都按拼音读一遍，读音相同或相近、放在这场直播里又说不通或明显是在说这个品牌/商品的，就是识别错了。返回 JSON：{"fixes":[{"line":行号,"wrong":"原文里写错的那几个字","right":"对应的关键词"}]}。right 必须是给定关键词之一；wrong 必须是该行原文里连续出现的字，且字数与 right 相同。读音明显不同的词不要改；没有就返回空数组。';

/**
 * 应用模型给的纠错。为防止模型乱改，只接受同时满足以下条件的修改：
 * 行号存在；right 是关键词之一；wrong 在这一行里原样出现、与 right 字数相同且不相同。其余一律丢弃。
 */
export function applyTermFixes(lines: Line[], keywords: string[], raw: unknown): { lines: Line[]; applied: number } {
  const fixes = Array.isArray((raw as { fixes?: unknown })?.fixes) ? (raw as { fixes: unknown[] }).fixes : [];
  const out = lines.map((l) => ({ ...l }));
  let applied = 0;
  for (const f of fixes) {
    const { line, wrong, right } = (f ?? {}) as { line?: unknown; wrong?: unknown; right?: unknown };
    if (!Number.isInteger(line) || typeof wrong !== 'string' || typeof right !== 'string') continue;
    const target = out[line as number];
    if (!target || !keywords.includes(right) || !wrong || wrong === right) continue;
    if ([...wrong].length !== [...right].length || !target.text.includes(wrong)) continue;
    target.text = target.text.split(wrong).join(right);
    applied += 1;
  }
  return { lines: out, applied };
}
