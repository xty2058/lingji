export type Rule = 'size' | 'number' | 'color' | 'claim' | 'banned';
export type Finding = {
  screen: number; content: string; reason: string;
  kind: 'spec' | 'number' | 'claim' | 'wording' | 'scene';
  source?: 'rule' | 'ai'; certainty?: 'sure' | 'review' | 'maybe';
  rule?: Rule | 'extra' | 'mismatch'; matched?: string;
};
export type Screen = {screen: number; lines: string[]};
type Evidence = {facts: string; product: string; style: string; productText: string[]};

// 单位里的上标（m²、cm³、㎡）不是数字，规范化前去掉，避免把 ² 当成 2
const fold = (s: string) => s.replace(/㎡/gu,'m').replace(/㎤/gu,'cm').replace(/[⁰¹²³⁴-⁹]/gu,'').normalize('NFKC').toUpperCase();
export const normalize = (s: string) => fold(s).replace(/\s+/gu, '');
export const excerpt = (s: string) => [...s].length > 60 ? [...s].slice(0,59).join('') + '…' : s;
const sizes = ['XS','S','M','L','XL','XXL','XXXL','4XL','5XL'];
const sizeToken = /(?<![A-Z])(?:[2-5]XL|XXXL|XXL|XL|XS|S|M|L)(?![A-Z])|均码/g;
// 克重单位 g/m、kg/m 里的 M 不是尺码
const unitM = /(?<![A-Z])K?G\/M(?![A-Z])/g;
const sizesIn = (s: string) => s.replace(unitM,' ').match(sizeToken) ?? [];
const canonical = (s: string) => ({'2XL':'XXL','3XL':'XXXL'}[s] ?? s);
const colors = '雾霾蓝 藏青 军绿 酒红 燕麦 奶白 卡其 黑 白 灰 红 粉 橙 黄 绿 青 蓝 紫 棕 咖 米 杏 驼'.split(' ');
const claims = '百搭 四季 显瘦 修身 透气 速干 吸湿 排汗 抗菌 防臭 防晒 防水 防风 保暖 加绒 冰感 凉感 亲肤 抗皱 免烫 不起球 不掉色 不缩水 弹力 新疆棉 长绒棉 有机棉 精梳棉 进口 原产 认证 检测 专利 正品 同款 爆款 热销'.split(' ');
const banned = '最 第一 顶级 极致 首选 唯一 全网 国家级 万能 绝对 100%'.split(' ');
const colorPattern = new RegExp(colors.join('|'), 'g');
function allowedSizes(raw: string) {
  const facts = raw.replace(unitM,' ');
  const tokens = [...facts.matchAll(sizeToken)];
  const allowed = new Set(tokens.map(m => canonical(m[0])));
  tokens.forEach((m,i) => {
    const next = tokens[i+1];
    if (!next || !/^\s*(?:到|至|[-~—])\s*$/.test(facts.slice(m.index+m[0].length,next.index))) return;
    const ends = [m,next].map(v => sizes.indexOf(canonical(v[0])));
    if (Math.min(...ends) >= 0) sizes.slice(Math.min(...ends),Math.max(...ends)+1).forEach(v => allowed.add(v));
  });
  return allowed;
}
const numbers = (s: string) => s.replace(sizeToken,' ').match(/\d+(?:\.\d+)?/g) ?? [];

export function applyRules({screens,facts,product,style,productText}: Evidence & {screens: Screen[]}): Finding[] {
  const evidence = [product,facts,style,...productText].map(fold);
  const basis = evidence.map(normalize).join('\n');
  const allowed = allowedSizes(fold(facts));
  const digits = new Set(evidence.flatMap(numbers));
  const palette = new Set(evidence.flatMap(s => normalize(s).match(colorPattern) ?? []));
  const items: Finding[] = [];
  for (const {screen,lines} of screens) for (const line of lines) {
    const value = normalize(line);
    const hits: [Rule,string[]][] = [
      ['size',sizesIn(fold(line)).filter(v => !allowed.has(canonical(v)))],
      ['number',numbers(fold(line)).filter(v => !digits.has(v))],
      ['color',(value.match(colorPattern) ?? []).filter(v => !palette.has(v))],
      ['claim',claims.filter(v => value.includes(v) && !basis.includes(v))],
      ['banned',banned.filter(v => value.includes(v))],
    ];
    const rule = hits.find(([,words]) => words.length)?.[0];
    if (!rule) continue;
    const matched = [...new Set(hits.flatMap(([,words]) => words))].join('、');
    const missing = hits.filter(([r]) => r !== 'banned').flatMap(([,words]) => words);
    items.push({screen,content:excerpt(line),matched,rule,source:'rule',
      kind: rule === 'size' || rule === 'color' ? 'spec' : rule === 'banned' ? 'wording' : rule,
      certainty:rule === 'banned' ? 'review' : 'sure',
      reason:rule === 'banned' ? '可能是正常表达，请人工判断' : '商品依据里没有「'+[...new Set(missing)].join('、')+'」'});
  }
  return items;
}

// 抄字时模型有时把一张表抄成一行、有时每格一行，逐行报会让条数忽多忽少。
// 输出前把同一屏、同一类规则的命中合并成一条，问题本身不变，条数稳定。
export function groupRuleItems(items: Finding[]): Finding[] {
  const groups = new Map<string, Finding[]>();
  const out: Finding[] = [];
  for (const item of items) {
    if (item.source !== 'rule') { out.push(item); continue; }
    const key = item.screen + '|' + item.rule;
    if (!groups.has(key)) { groups.set(key, []); out.push(item); }
    groups.get(key)!.push(item);
  }
  return out.map(item => {
    const list = item.source === 'rule' ? groups.get(item.screen + '|' + item.rule)! : [item];
    if (list.length === 1) return item;
    const matched = [...new Set(list.flatMap(v => (v.matched ?? '').split('、')).filter(Boolean))];
    const missing = matched.filter(v => !/^(最|第一|顶级|极致|首选|唯一|全网|国家级|万能|绝对|100%)$/.test(v));
    return {...item, content: excerpt(list.map(v => v.content).join('；')),
      matched: matched.join('、'),
      reason: item.rule === 'banned' ? item.reason : '商品依据里没有「' + (missing.length > 12 ? missing.slice(0,12).join('、') + '」等 ' + missing.length + ' 处' : missing.join('、') + '」')};
  });
}
