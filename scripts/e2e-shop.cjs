// 检查我的店铺：建店、用素材工具结果替换详情图、历史与回滚、装修草稿与发布、页面。
// 用法：先 scripts/start.sh demo，然后 INVITE=<邀请码> node scripts/e2e-shop.cjs
const { chromium } = require('playwright');
const sharp = require('sharp');
const fs = require('fs');
const OUT = process.env.OUT || '/tmp/lj-e2e-shop';
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const png = await sharp({ create: { width: 800, height: 1000, channels: 3, background: '#f1d9c4' } }).png().toBuffer();
  const dataUrl = 'data:image/png;base64,' + png.toString('base64');
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: 'http://127.0.0.1:5173' });
  const api = context.request;
  console.log('redeem', (await api.post('/bff/invite/redeem', { data: { code: process.env.INVITE } })).status());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('CONSOLE ' + m.text().slice(0, 200)); });
  const list = await (await api.get('/bff/shop/products')).json();
  const products = list.products || list;
  console.log('products', products.length, JSON.stringify(products[0]).slice(0, 300));
  const run = await (await api.post('/bff/tools/runs', { data: { tool: 'crop', params: {}, images: [dataUrl], outputs: [dataUrl] } })).json();
  const p = products[0];
  const before = await (await api.get(`/bff/shop/products/${p.id}`)).json();
  const rep = await api.post(`/bff/shop/products/${p.id}/detail`, { data: { source: { type: 'images', images: [{ taskId: run.id, type: 'tool', index: 0 }] } } });
  console.log('replace', rep.status(), JSON.stringify(await rep.json()).slice(0, 300));
  const hist = await api.get(`/bff/shop/products/${p.id}/detail/history`);
  console.log('history', hist.status(), JSON.stringify(await hist.json()).slice(0, 300));
  const foreign = await api.post(`/bff/shop/products/${p.id}/detail`, { data: { source: { type: 'images', images: [{ taskId: 'not-mine', type: 'tool', index: 0 }] } } });
  console.log('foreign content', foreign.status(), JSON.stringify(await foreign.json()));
  const deco = await (await api.get('/bff/shop/decoration')).json();
  console.log('decoration', JSON.stringify(deco).slice(0, 400));
  for (const path of ['/shop', `/shop/products/${p.id}`]) {
    await page.goto(path); await page.waitForTimeout(1800);
    const broken = await page.evaluate(() => [...document.querySelectorAll('img')].filter((i) => i.complete && i.naturalWidth === 0).length);
    console.log('page', path, 'h1', await page.locator('h1').first().textContent().catch(() => null), 'broken', broken);
    await page.screenshot({ path: `${OUT}/${path.replace(/\//g, '_')}.png`, fullPage: true });
  }
  await page.goto('/shop'); await page.waitForTimeout(800);
  await page.getByText('店铺装修').first().click().catch((e) => console.log('tab fail', e.message.slice(0, 80)));
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${OUT}/decoration.png`, fullPage: true });
  await page.goto(`/shop/products/${p.id}`); await page.waitForTimeout(1200);
  const rb = page.getByRole('button', { name: /恢复上一版/ });
  console.log('rollback btn', await rb.count());
  const back = await api.post(`/bff/shop/products/${p.id}/detail/rollback`);
  const after = await (await api.get(`/bff/shop/products/${p.id}`)).json();
  const count = (x) => (x.detailImages || x.product?.detailImages || x.details || []).length;
  console.log('rollback', back.status(), 'detail count before/after', count(before), count(after));
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ['/shop', `/shop/products/${p.id}`]) { await page.goto(path); await page.waitForTimeout(1000); console.log('mobile', path, 'overflow', await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)); }
  await api.delete(`/bff/tools/runs/${run.id}`);
  const still = await (await api.get(`/bff/shop/products/${p.id}`)).json();
  console.log('after deleting source run, product ok', !!still);
  console.log('errors', errors.length); errors.slice(0, 8).forEach((e) => console.log(' ', e));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
