// 端到端检查智能商详：真实 Agent 对话触发任务，卡片里走完 追问 → 确认 → 出图 → 质检。
// 用法：INVITE=<邀请码> node scripts/e2e-detail.cjs   （需要前端 5173 和 BFF 已启动，BFF 为演示模式）
const { chromium } = require('playwright');
const path = require('node:path');
const OUT = process.env.OUT || '/tmp/lj-e2e';
const IMAGE = path.join(__dirname, '..', 'apps/web/public/dev-samples', process.env.IMAGE || '');

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: 'http://127.0.0.1:5173' });
  const redeem = await context.request.post('/bff/invite/redeem', { data: { code: process.env.INVITE } });
  if (!redeem.ok()) throw new Error('邀请码兑换失败 ' + redeem.status());
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  await page.goto('/create');
  await page.locator('input[type=file]').first().setInputFiles(process.env.IMAGE_PATH || IMAGE);
  await page.locator('textarea').first().fill(process.env.PROMPT || '[测试] 这是一款不锈钢保温杯，卖点：316 不锈钢内胆、保温 12 小时、500ml。帮我生成商品详情图，简洁明亮的风格。信息已经齐全，请直接提交任务。');
  await page.getByRole('button', { name: '发送' }).click();
  await page.waitForURL(/\/create\/.+/);
  console.log('chat', page.url());

  const card = page.locator('[class*=DetailRunCard], [class*=_card_]').filter({ hasText: '智能商详' }).last();
  await card.waitFor({ timeout: 120000 });
  const step = async (name) => { await page.waitForTimeout(400); await card.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true }); console.log('shot', name); };

  if (process.env.REAL) {
    // 真实模型：追问有没有不一定，等到"补充信息"或"确认"任一出现
    await card.getByText(/等你补充信息|等你确认|已暂停/).first().waitFor({ timeout: 240000 });
    await step('1-after-plan');
    if (await card.getByText('等你补充信息').count()) { await card.getByRole('button', { name: '按现有信息继续' }).click(); }
    await card.getByText(/等你确认|已暂停/).first().waitFor({ timeout: 300000 });
    await step('2-prompts');
    await card.getByRole('button', { name: /确认并生成/ }).click();
    await card.getByText(/已完成|部分完成|已暂停/).first().waitFor({ timeout: 900000 });
    await step('4-done');
    console.log('card text:', (await card.innerText()).replace(/\n+/g, ' | ').slice(0, 1500));
    await browser.close();
    return;
  }
  await card.getByText('等你补充信息').waitFor({ timeout: 60000 });
  await step('1-questions');
  await card.getByRole('button', { name: '上班族' }).click();
  await card.getByRole('button', { name: '提交并继续' }).click();

  await card.getByText('等你确认').waitFor({ timeout: 60000 });
  await step('2-prompts');
  const firstCopy = card.locator('textarea').first();
  await firstCopy.fill('316 不锈钢保温杯\n12 小时长效保温');
  await card.getByRole('button', { name: /确认并生成/ }).click();

  await card.getByText('生成中…').first().waitFor({ timeout: 30000 });
  await step('3-generating');
  await card.getByText('已完成').waitFor({ timeout: 120000 });
  await step('4-done');
  console.log('images', await card.locator('img').count(), 'long', await card.getByRole('link', { name: '下载详情长图' }).count());
  console.log('assistant text:', (await page.locator('[class*=markdown]').allInnerTexts()).join(' | ').slice(0, 300));

  // 刷新后卡片应从历史恢复
  await page.reload();
  await page.locator('[class*=_card_]').filter({ hasText: '已完成' }).waitFor({ timeout: 30000 });
  console.log('reload ok, images', await page.locator('[class*=_card_] img').count());

  // 别的访客拿不到这个任务
  const other = await browser.newContext({ baseURL: 'http://127.0.0.1:5173' });
  const chatId = page.url().split('/').pop();
  const r = await other.request.get(`/bff/chats/${chatId}/detail-runs/anything`);
  console.log('other visitor status', r.status());
  await browser.close();
})().catch((e) => { console.error('E2E FAILED:', e.message.split('\n')[0]); process.exit(1); });
