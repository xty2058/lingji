// 检查素材工具：总览页、每个工具页能打开、云端类工具在演示模式下跑通、浏览器类工具保存、资产页出现结果。
// 用法：先 scripts/start.sh demo，然后 INVITE=<邀请码> node scripts/e2e-tools.cjs
const { chromium } = require('playwright');
const sharp = require('sharp');
const fs = require('fs');
const OUT = process.env.OUT || '/tmp/lj-e2e-tools';
const TOOLS = ['change-background', 'try-on', 'pose-variation', 'garment-detail', 'detail-draft', 'image-to-video', 'expand', 'crop', 'upscale', 'cutout', 'remove-watermark', 'selling-points', 'compose', 'image-test'];
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const png = await sharp({ create: { width: 800, height: 800, channels: 4, background: { r: 230, g: 140, b: 60, alpha: 1 } } })
    .composite([{ input: Buffer.from('<svg width="800" height="800"><circle cx="400" cy="400" r="220" fill="#2b6cb0"/><text x="400" y="420" font-size="60" text-anchor="middle" fill="#fff">TEST</text></svg>') }]).png().toBuffer();
  const file = `${OUT}/input.png`; fs.writeFileSync(file, png);
  const dataUrl = 'data:image/png;base64,' + png.toString('base64');
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: 'http://127.0.0.1:5173' });
  console.log('redeem', (await context.request.post('/bff/invite/redeem', { data: { code: process.env.INVITE } })).status());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('CONSOLE ' + m.text().slice(0, 200)); });

  const cfg = await (await context.request.get('/bff/tools')).json();
  console.log('tools', cfg.tools.length, 'all mock', cfg.tools.every((t) => t.mock), 'unconfigured', cfg.tools.filter((t) => !t.configured).map((t) => t.id).join(',') || '无');

  await page.goto('/tools');
  await page.getByRole('heading', { name: '素材工具' }).first().waitFor();
  await page.waitForTimeout(800);
  console.log('overview cards', await page.locator('a[href^="/tools/"], a[href="/create"]').count());
  await page.screenshot({ path: `${OUT}/overview.png`, fullPage: true });

  // 接口层：每个云端工具在演示模式下跑到结束
  const bodies = {
    'change-background': { params: { prompt: '木质桌面，自然光' }, images: [dataUrl] },
    'try-on': { params: {}, images: [dataUrl, dataUrl] },
    'pose-variation': { params: { poses: ['正面站立', '侧身回望'] }, images: [dataUrl] },
    'detail-draft': { params: { product: '商品', facts: '红色' }, images: [dataUrl] },
    'garment-detail': { params: { details: ['领口', '拉链'] }, images: [dataUrl] },
    'image-to-video': { params: { prompt: '', duration: 5 }, images: [dataUrl] },
    'expand': { params: { top: 1.5, bottom: 1, left: 1.2, right: 1.2 }, images: [dataUrl] },
    'upscale': { params: { factor: 2 }, images: [dataUrl] },
    'remove-watermark': { params: {}, images: [dataUrl] },
    'image-test': { params: { product: '保温杯' }, images: [dataUrl, dataUrl, dataUrl] },
    'crop': { params: {}, images: [dataUrl], outputs: [dataUrl] },
    'cutout': { params: {}, images: [dataUrl], outputs: [dataUrl] },
    'selling-points': { params: {}, images: [dataUrl], outputs: [dataUrl] },
    'compose': { params: {}, images: [dataUrl], outputs: [dataUrl] },
  };
  const made = {};
  for (const tool of TOOLS) {
    const res = await context.request.post('/bff/tools/runs', { data: { tool, ...bodies[tool] } });
    let run = await res.json();
    for (let i = 0; i < 40 && run.status === 'running'; i++) { await page.waitForTimeout(500); run = await (await context.request.get(`/bff/tools/runs/${run.id}`)).json(); }
    made[tool] = run.id;
    let fileOk = '-';
    if (run.outputs?.[0]) { const f = await context.request.get(run.outputs[0].url); const t = await context.request.get(run.outputs[0].thumbUrl); fileOk = `${f.status()} ${f.headers()['content-type']} ${(await f.body()).length}B thumb ${t.status()}`; }
    console.log('api', tool.padEnd(18), res.status(), run.status, 'outputs', run.outputs?.length, fileOk, run.result ? `recommended ${run.result.recommended}` : '', run.error ? JSON.stringify(run.error) : '');
  }
  const sp = await context.request.post('/bff/tools/selling-points/suggest', { data: { image: dataUrl, product: '防晒喷雾', hints: '' } });
  console.log('suggest', sp.status(), JSON.stringify(await sp.json()));
  const bad = await context.request.post('/bff/tools/runs', { data: { tool: 'expand', params: { top: 3 }, images: [dataUrl] } });
  console.log('bad params', bad.status(), JSON.stringify(await bad.json()));
  const other = await browser.newContext({ baseURL: 'http://127.0.0.1:5173' });
  console.log('other visitor', (await other.request.get(`/bff/tools/runs/${made.expand}`)).status());

  // 页面层：每个工具页能打开、历史里能看到刚才的记录
  for (const tool of TOOLS) {
    await page.goto(`/tools/${tool}`);
    await page.waitForTimeout(900);
    const h = await page.locator('h1').first().textContent().catch(() => null);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    console.log('page', tool.padEnd(18), 'h1', h, 'overflow', overflow);
    await page.screenshot({ path: `${OUT}/page-${tool}.png` });
  }

  // 走一遍真实界面流程：高清修复
  await page.goto('/tools/upscale');
  await page.locator('input[type=file]').first().setInputFiles(file);
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${OUT}/upscale-uploaded.png` });
  const main = page.locator('button').filter({ hasText: /生成|开始|修复|处理/ }).last();
  console.log('main button', await main.textContent(), 'disabled', await main.isDisabled());
  await main.click();
  await page.waitForTimeout(5000);
  await page.screenshot({ path: `${OUT}/upscale-result.png` });
  console.log('result imgs', await page.locator('img[src*="/outputs/"]').count());

  // 裁剪：真实界面保存
  await page.goto('/tools/crop');
  await page.locator('input[type=file]').first().setInputFiles(file);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${OUT}/crop-uploaded.png` });
  const save = page.locator('button').filter({ hasText: /保存|裁剪|导出/ }).last();
  console.log('crop button', await save.textContent().catch(() => null));
  await save.click().catch((e) => console.log('crop click fail', e.message.slice(0, 80)));
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${OUT}/crop-result.png` });

  await page.goto('/tools/compose');
  await page.locator('input[type=file]').first().setInputFiles(file);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${OUT}/compose-uploaded.png` });

  await page.goto('/assets');
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${OUT}/assets.png`, fullPage: true });
  const assets = await (await context.request.get('/bff/assets')).json();
  console.log('asset tool groups', assets.groups.filter((g) => g.type === 'tool').length);
  const broken = await page.evaluate(() => [...document.querySelectorAll('img')].filter((i) => i.complete && i.naturalWidth === 0).map((i) => i.src));
  console.log('broken images', broken.length, broken.slice(0, 3));

  await page.setViewportSize({ width: 390, height: 844 });
  for (const p of ['/tools', '/tools/expand']) { await page.goto(p); await page.waitForTimeout(800); console.log('mobile', p, 'overflow', await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)); await page.screenshot({ path: `${OUT}/mobile-${p.replace(/\//g, '_')}.png`, fullPage: true }); }

  // 清理这次检查产生的记录
  for (const id of Object.values(made)) await context.request.delete(`/bff/tools/runs/${id}`);
  console.log('errors', errors.length); errors.slice(0, 10).forEach((e) => console.log(' ', e));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
