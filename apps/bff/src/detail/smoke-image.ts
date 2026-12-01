// 用真实的图片模型出一张图，检查接入是否正确、看一眼真实效果。会消耗一张图的额度。
// 用法（在仓库根目录）：npm run image:smoke -- <商品图路径> ["自定义提示词"]
// 结果保存在 apps/bff/data/smoke/ 下。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { classify } from './errors.ts';
import { createModels } from './models.ts';

const [file, custom] = process.argv.slice(2);
if (!file) { console.error('用法：npm run image:smoke -- <商品图路径> ["自定义提示词"]'); process.exit(1); }
if (process.env.DETAIL_MOCK === '1') { console.error('当前是演示模式（DETAIL_MOCK=1），不会调用真实模型。请先在 apps/bff/.env 里去掉这一行。'); process.exit(1); }

const source = await sharp(readFileSync(resolve(process.env.INIT_CWD ?? '.', file))).rotate().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
const prompt = custom ?? [
  '电商详情图，竖版构图。商品居中偏下，干净明亮的浅色背景，柔和的侧光，画面上方留出标题区域。',
  '参考图是商品实物。必须保持商品的外形、颜色、图案、标志和部件与参考图完全一致。',
  '图上只出现下面这些文字，逐字照写，不改写、不增删，不出现乱码或其他任何文字：',
  '「匠心好物 品质之选」', '「精选材质 · 细节考究 · 安心使用」',
].join('\n');
const requestId = randomUUID();
console.log(`请求编号 ${requestId}，正在出图（通常需要几十秒）…`);
try {
  const started = Date.now();
  const data = await createModels().image.generate({ prompt, references: [source], size: process.env.IMAGE_SIZE_DETAIL ?? '1024x1536', timeoutMs: 300_000, requestId });
  const dir = join(import.meta.dirname, '..', '..', 'data', 'smoke');
  mkdirSync(dir, { recursive: true });
  const out = join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}.png`);
  writeFileSync(out, data);
  const meta = await sharp(data).metadata();
  console.log(`完成，用时 ${Math.round((Date.now() - started) / 1000)} 秒，尺寸 ${meta.width}x${meta.height}\n${out}`);
} catch (err) {
  // 只打印分类后的结果，不打印原始错误（里面可能带密钥）
  const info = classify(err);
  console.error(`失败：${info.code} ${info.message}`);
  console.error(info.definite ? '这次请求没有产出，不会计费。' : `这次请求结果不确定，可能已经计费。请求编号：${requestId}`);
  process.exit(1);
}
