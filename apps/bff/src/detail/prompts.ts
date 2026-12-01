// 各阶段给模型的指令，以及对模型返回内容的整理（裁剪长度、补默认值、丢弃不合格项）。
// 内容标准参考了 MxPage（MIT）总结的"购买决策内容"框架，文字为自行撰写。
import { ModelFormatError } from './errors.ts';
import type { ArtDirection, ImageReview, Page, Plan, SetReview } from './types.ts';

export const MAX_PAGES = 12;

const NO_FABRICATION = '只使用商品图里看得到的和用户提供的信息。不编造参数、销量、认证、价格、保修、赠品；没有依据的内容宁可不写。';

export const PLAN_SYSTEM = `你是电商详情页策划。看商品图和用户的描述，规划一整套中文商品详情图。只返回一个 JSON 对象，不要任何解释。
${NO_FABRICATION}
规划要求：
- 第 1 张是首图（kind 为 HERO）：让人一眼看懂这是什么、最大的卖点是什么。其余为详情图（kind 为 DETAIL）。
- 按买家做决定的顺序安排内容：需求与痛点 → 卖点与依据 → 使用场景 → 材质、结构与细节 → 规格参数 → 购买保障与使用说明 → 收口。这些是内容职责，不要求一项一屏；资料不足的环节直接省略，不要凑数。
- 总张数 6 到 10 张，除非用户明确要求了张数（最多 ${MAX_PAGES} 张）。
- 每张的 copy 是要印在图上的文案：一行一条，标题在第一行，每行不超过 18 个汉字，每张不超过 6 行。面向买家说话，不写"待补充"之类的内部备注。
- facts 列出你确认的商品事实，每条注明来自图片还是用户描述。
- 如果缺少会明显影响详情页质量的资料（例如目标人群、关键规格、材质），并且 allowQuestions 为 true，在 missingFields 里提出最多 3 个问题，每个问题给 3 个具体的候选答案；否则 missingFields 为空数组。
- 如果输入里带有 answers，那是用户对之前问题的回答，把它们当作已确认的事实写进规划，missingFields 必须为空数组。
返回格式：{"productName":"","category":"","facts":[""],"missingFields":[{"field":"英文标识","question":"","suggestions":["","",""]}],"sections":[{"kind":"HERO","title":"","objective":"这一屏要回答买家的什么疑问","copy":"第一行\\n第二行"}]}`;

export const DIRECTION_SYSTEM = `你是电商视觉分镜设计师。根据规划为每一张图写出图提示词。只返回一个 JSON 对象，不要任何解释。
${NO_FABRICATION}
要求：
- 先定整套的视觉概念 concept、配色 palette（3 到 5 个色值）和字体方向 typography，保证整套风格统一。
- sections 的数量必须和规划的张数完全一致，sectionIndex 从 0 开始、不重复、不合并、不省略。
- 每张的 prompt 要能独立看懂：写清主体、镜头与构图、环境、光线、配色、要出现的信息模块和排版位置。不要写"同上一张"。
- 按内容换表现手法：场景图、微距细节、带指示线的标注图、信息图、参数表。不要每张都是同一个背景加整件商品。
- 商品本身的外形、颜色、图案和标志必须和参考图一致，prompt 里不要描述与参考图矛盾的外观。
- 参考图里没有出现的包装袋、包装盒、标签、赠品、配件一律不要设计进画面：我们不知道真实包装长什么样，画出来就是编造。需要表现规格时用文字或信息图，不要画包装。
- textBlocks 是最终印在图上的文字，一条一行，以规划的 copy 为基础，可以润色标题和断行，但不能丢掉参数、数值和单位，也不能新增事实。
- 图里不要出现购物平台的界面、按钮、水印或二维码。
返回格式：{"concept":"","palette":["#000000"],"typography":"","sections":[{"sectionIndex":0,"prompt":"","textBlocks":["",""]}]}`;

export const IMAGE_REVIEW_SYSTEM = `你是电商图片质检员。第一张图是刚生成的详情图，后面的是商品原图。只返回一个 JSON 对象。
逐项检查，只报告确实存在的问题：
- identity：商品的外形、颜色、图案、标志、部件数量是否和原图一致。
- copy：图上的文字是否就是 expectedCopy 里的内容，有没有错字、乱码、多出来的字或缺失的参数。同义的标点和断行差异不算问题。
- typography：文字是否清晰可读，有没有被遮挡或裁切。
- layout：构图是否合理，有没有明显的画面缺陷（多余的手指、变形、拼接痕迹）。
严重到不能直接上架的问题 severity 为 error，其余为 warning。没有 error 时 passed 为 true。
返回格式：{"passed":true,"issues":[{"kind":"identity","message":"","severity":"error"}]}`;

export const SET_REVIEW_SYSTEM = `你是电商详情页质检员。按顺序给你一整套详情图。只返回一个 JSON 对象。
检查整套的问题：风格和配色是否统一、商品在各张图里是否是同一个、有没有构图几乎一样的重复图、信息有没有前后矛盾。
只指出具体问题，pages 填写有问题的图的序号（从 0 开始）。不要因为风格偏好提意见。没有问题时 passed 为 true、issues 为空数组。
返回格式：{"passed":true,"issues":[{"pages":[0],"message":""}]}`;

// ---------- 整理模型返回的内容 ----------

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const lines = (v: unknown, maxLines: number, maxLen: number): string[] =>
  (Array.isArray(v) ? v.map((x) => str(x, maxLen)) : str(v, maxLines * maxLen * 2).split('\n').map((s) => s.trim().slice(0, maxLen)))
    .filter(Boolean).slice(0, maxLines);

export function normalizePlan(raw: unknown, allowQuestions: boolean): Plan {
  const r = (raw ?? {}) as Record<string, unknown>;
  const sections = arr(r.sections).map((s: any) => ({
    kind: 'DETAIL' as 'HERO' | 'DETAIL',
    title: str(s?.title, 60),
    objective: str(s?.objective, 300),
    copy: lines(s?.copy, 8, 40).join('\n'),
  })).filter((s) => s.title).slice(0, MAX_PAGES);
  if (sections.length === 0) throw new ModelFormatError('模型没有给出任何一张图的规划');
  sections[0].kind = 'HERO';
  return {
    productName: str(r.productName, 60) || '商品',
    category: str(r.category, 40),
    facts: arr(r.facts).map((f) => str(f, 200)).filter(Boolean).slice(0, 30),
    missingFields: !allowQuestions ? [] : arr(r.missingFields).map((m: any, i) => ({
      field: str(m?.field, 40).replace(/[^A-Za-z0-9_]/g, '') || `q${i + 1}`,
      question: str(m?.question, 120),
      suggestions: arr(m?.suggestions).map((x) => str(x, 60)).filter(Boolean).slice(0, 3),
    })).filter((m) => m.question).slice(0, 3),
    sections,
  };
}

export function normalizeDirection(raw: unknown, plan: Plan): ArtDirection {
  const r = (raw ?? {}) as Record<string, unknown>;
  const byIndex = new Map<number, { prompt: string; textBlocks: string[] }>();
  for (const s of arr(r.sections) as any[]) {
    const index = Number(s?.sectionIndex);
    const prompt = str(s?.prompt, 4000);
    if (!Number.isInteger(index) || index < 0 || index >= plan.sections.length || !prompt) continue;
    if (byIndex.has(index)) throw new ModelFormatError('分镜编号重复');
    byIndex.set(index, { prompt, textBlocks: lines(s?.textBlocks, 10, 40) });
  }
  // 数量对不上就不往下走：宁可这一步失败，也不能带着缺页的分镜去花钱出图
  if (byIndex.size !== plan.sections.length) throw new ModelFormatError('分镜数量和规划的张数不一致');
  return {
    concept: str(r.concept, 600),
    palette: arr(r.palette).map((c) => str(c, 20)).filter(Boolean).slice(0, 6),
    typography: str(r.typography, 200),
    sections: plan.sections.map((_, i) => ({ sectionIndex: i, ...byIndex.get(i)! })),
  };
}

export function toPages(plan: Plan, art: ArtDirection): Page[] {
  return plan.sections.map((s, i) => ({
    kind: s.kind,
    title: s.title,
    prompt: art.sections[i].prompt,
    copy: art.sections[i].textBlocks.length > 0 ? art.sections[i].textBlocks : s.copy.split('\n').filter(Boolean),
  }));
}

const ISSUE_KINDS = new Set(['identity', 'copy', 'layout', 'typography', 'continuity']);

export function normalizeImageReview(raw: unknown): ImageReview {
  const r = (raw ?? {}) as Record<string, unknown>;
  const issues = arr(r.issues).map((x: any) => ({
    kind: (ISSUE_KINDS.has(x?.kind) ? x.kind : 'layout') as ImageReview['issues'][number]['kind'],
    message: str(x?.message, 300),
    severity: (x?.severity === 'error' ? 'error' : 'warning') as 'error' | 'warning',
  })).filter((x) => x.message).slice(0, 8);
  // 以问题清单为准：模型说通过但列了严重问题，按不通过算
  return { passed: !issues.some((x) => x.severity === 'error') && r.passed !== false, issues };
}

export function normalizeSetReview(raw: unknown, pageCount: number): SetReview {
  const r = (raw ?? {}) as Record<string, unknown>;
  const issues = arr(r.issues).map((x: any) => ({
    pages: arr(x?.pages).map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n < pageCount),
    message: str(x?.message, 300),
  })).filter((x) => x.message).slice(0, 8);
  return { passed: issues.length === 0 && r.passed !== false, issues };
}

/** 最终发给图片模型的提示词。图上文字单独成段，要求逐字照写。 */
export function imagePrompt(page: Page, art: ArtDirection | undefined, hasHeroReference: boolean): string {
  return [
    page.prompt,
    art?.concept ? `整套视觉概念：${art.concept}` : '',
    art?.palette.length ? `配色：${art.palette.join('、')}` : '',
    art?.typography ? `字体：${art.typography}` : '',
    '参考图是商品实物。必须保持商品的外形、颜色、图案、标志和部件与参考图完全一致，不增加也不减少任何部件。',
    '参考图里没有出现的包装袋、包装盒、标签和配件不要画出来。',
    hasHeroReference ? '最后一张参考图是这套详情页已经生成的首图，请延续它的风格、配色和字体。' : '',
    '这是中文电商详情图，竖版构图，文字清晰锐利、笔画完整。不要出现购物平台界面、按钮、水印、二维码。',
    page.copy.length > 0
      ? `图上只出现下面这些文字，逐字照写，不改写、不增删，不出现乱码或其他任何文字：\n${page.copy.map((t) => `「${t}」`).join('\n')}`
      : '图上不要出现任何文字。',
  ].filter(Boolean).join('\n');
}
