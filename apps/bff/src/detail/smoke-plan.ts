// 用真实的文本模型看一张商品图并做规划，检查它能不能看图、能不能按格式返回。只花一次文本请求的钱（很少）。
// 用法（在仓库根目录）：npm run plan:smoke -- <商品图路径> ["商品和卖点的描述"]
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import sharp from 'sharp';
import { classify } from './errors.ts';
import { createModels } from './models.ts';
import { PLAN_SYSTEM, normalizePlan } from './prompts.ts';

const [file, description] = process.argv.slice(2);
if (!file) { console.error('用法：npm run plan:smoke -- <商品图路径> ["商品和卖点的描述"]'); process.exit(1); }
if (process.env.DETAIL_MOCK === '1') { console.error('当前是演示模式（DETAIL_MOCK=1），不会调用真实模型。请先在 apps/bff/.env 里去掉这一行。'); process.exit(1); }

const image = await sharp(readFileSync(resolve(process.env.INIT_CWD ?? '.', file))).rotate().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
try {
  const started = Date.now();
  const raw = await createModels().text.structured({
    task: 'plan', system: PLAN_SYSTEM, images: [image], timeoutMs: 180_000,
    input: { request: { product: description ?? '', sellingPoints: '', requirements: '' }, allowQuestions: true, maxPages: 12 },
  });
  const plan = normalizePlan(raw, true);
  console.log(`完成，用时 ${Math.round((Date.now() - started) / 1000)} 秒\n`);
  console.log(`商品：${plan.productName}（${plan.category}）`);
  console.log(`\n识别到的事实（用来判断它是不是真的看了图）：\n${plan.facts.map((f) => `- ${f}`).join('\n')}`);
  if (plan.missingFields.length > 0) console.log(`\n会追问：\n${plan.missingFields.map((m) => `- ${m.question}（${m.suggestions.join(' / ')}）`).join('\n')}`);
  console.log(`\n规划了 ${plan.sections.length} 张：`);
  for (const [i, s] of plan.sections.entries()) console.log(`\n${i + 1}. ${s.title}${s.kind === 'HERO' ? '（首图）' : ''}\n   目的：${s.objective}\n   文案：${s.copy.replace(/\n/g, ' / ')}`);
} catch (err) {
  const info = classify(err);
  console.error(`失败：${info.code} ${info.message}`);
  process.exit(1);
}
