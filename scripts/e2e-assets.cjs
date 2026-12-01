// 检查资产页：列表、分类、搜索、大图预览、下载链接、访客隔离。
// 用法：INVITE=<邀请码> COOKIE_FROM=<已有任务的会话地址，可选> node scripts/e2e-assets.cjs
const { chromium } = require('playwright');
const OUT = process.env.OUT || '/tmp/lj-e2e';
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: 'http://127.0.0.1:5173' });
  if (process.env.VISITOR) await context.addCookies([{ name: 'lj_vid', value: process.env.VISITOR, url: 'http://127.0.0.1:5173' }]);
  const redeem = await context.request.post('/bff/invite/redeem', { data: { code: process.env.INVITE } });
  console.log('redeem', redeem.status());
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 200)); });
  await page.goto('/assets');
  await page.getByRole('heading', { name: '我的资产' }).waitFor();
  await page.waitForTimeout(2500);
  const groups = page.locator('section[aria-label]');
  console.log('groups', await groups.count(), 'thumbs', await page.locator('li img').count());
  await page.screenshot({ path: `${OUT}/assets-all.png`, fullPage: true });
  const broken = await page.evaluate(() => [...document.querySelectorAll('img')].filter((i) => i.complete && i.naturalWidth === 0).length);
  console.log('broken images', broken);
  if (await groups.count()) {
    await page.locator('li button').first().click();
    await page.locator('.yarl__container').waitFor();
    await page.waitForTimeout(1200);
    await page.screenshot({ path: `${OUT}/assets-lightbox.png` });
    await page.keyboard.press('Escape');
    const zip = await page.getByRole('link', { name: '下载全部' }).first().getAttribute('href');
    const r = await context.request.get(zip);
    console.log('zip', r.status(), r.headers()['content-type'], (await r.body()).length, r.headers()['content-disposition']);
  }
  for (const tab of ['视频', '原始素材', '图片']) { await page.getByRole('tab', { name: tab }).click(); await page.waitForTimeout(300); console.log('tab', tab, 'groups', await groups.count()); }
  await page.getByRole('tab', { name: '全部' }).click();
  await page.getByRole('searchbox').fill('不存在的商品'); await page.waitForTimeout(300);
  console.log('search miss groups', await groups.count());
  await page.setViewportSize({ width: 390, height: 844 }); await page.getByRole('searchbox').fill(''); await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}/assets-mobile.png` });
  const other = await browser.newContext({ baseURL: 'http://127.0.0.1:5173' });
  console.log('other visitor', (await other.request.get('/bff/assets')).status());
  await browser.close();
})().catch((e) => { console.error('E2E FAILED:', e.message.split('\n')[0]); process.exit(1); });
