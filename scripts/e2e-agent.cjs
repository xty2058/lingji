// 端到端检查"Agent 看得到、改得动、串得起来"：用真实的 Agent 对话，生成部分用演示模式（BFF 以 DETAIL_MOCK=1 TOOLS_MOCK=1 启动，商品图宽高各 512–4096 像素）。
// 用法：INVITE=<邀请码> IMAGE_PATH=<商品图> node scripts/e2e-agent.cjs
const { chromium } = require('playwright');
const OUT = process.env.OUT || '/tmp/lj-e2e';
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: 'http://127.0.0.1:5173' });
  const redeem = await context.request.post('/bff/invite/redeem', { data: { code: process.env.INVITE } });
  if (!redeem.ok()) throw new Error('邀请码兑换失败 ' + redeem.status());
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  const say = async (text) => {
    const before = await page.locator('[class*=markdown]').count();
    await page.locator('textarea').last().fill(text);
    await page.getByRole('button', { name: '发送' }).click();
    await page.getByRole('button', { name: '发送' }).waitFor({ timeout: 240000 });   // 生成中时是"停止"按钮，回到"发送"说明这一轮结束
    await page.waitForTimeout(800);
    const all = await page.locator('[class*=markdown]').allInnerTexts();
    return all.slice(before).join(' | ').replace(/\s+/g, ' ');
  };
  const shot = async (name) => { await page.waitForTimeout(500); await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true }); };

  // 准备：做一套详情图
  await page.goto('/create');
  await page.locator('input[type=file]').first().setInputFiles(process.env.IMAGE_PATH);
  await page.locator('textarea').first().fill('这是一款不锈钢保温杯，卖点：316 不锈钢内胆、保温 12 小时、500ml。帮我生成商品详情图。信息已经齐全，请直接提交任务。');
  await page.getByRole('button', { name: '发送' }).click();
  await page.waitForURL(/\/create\/.+/);
  const detail = page.locator('[class*=_card_]').filter({ hasText: '智能商详' }).first();
  await detail.getByText(/等你补充信息|等你确认/).first().waitFor({ timeout: 180000 });
  if (await detail.getByText('等你补充信息').count()) await detail.getByRole('button', { name: '按现有信息继续' }).click();
  await detail.getByText('等你确认').waitFor({ timeout: 60000 });
  await detail.getByRole('button', { name: /确认并生成/ }).click();
  await detail.getByText('已完成').waitFor({ timeout: 120000 });
  await page.getByRole('button', { name: '发送' }).waitFor({ timeout: 120000 });
  console.log('准备完成：详情图已生成', await detail.locator('figure img').count(), '张');

  // 1：Agent 能看到卡片里的结果
  console.log('\n[看] 问：', '第 3 张图的标题是什么？质检结果怎么样？');
  console.log('答：', (await say('第 3 张图的标题是什么？质检结果怎么样？')).slice(0, 300));

  // 2：多轮修改，Agent 只提议，用户确认后才重新生成
  console.log('\n[改] 说：', '把第 3 张的标题改成「办公室必备」');
  console.log('答：', (await say('把第 3 张的标题改成「办公室必备」，其他文字不变')).slice(0, 300));
  const proposal = detail.locator('[class*=proposals]');
  await proposal.waitFor({ timeout: 20000 });
  console.log('卡片上的修改：', (await proposal.innerText()).replace(/\s+/g, ' ').slice(0, 260));
  await detail.scrollIntoViewIfNeeded(); await shot('agent-1-proposal');
  const third = detail.locator('figure').nth(2).locator('img');
  const srcBefore = await third.getAttribute('src');
  await proposal.getByRole('button', { name: '确认并重新生成这一张' }).click();
  await page.waitForFunction((old) => { const img = document.querySelectorAll('[class*=_card_] figure img')[2]; return img && img.getAttribute('src') !== old; }, srcBefore, { timeout: 60000 });
  await detail.getByText('已完成').waitFor({ timeout: 60000 });
  console.log('确认后：第 3 张换了新版本', srcBefore.split('?')[1], '→', (await third.getAttribute('src')).split('?')[1], '| 卡片上的修改提示已消失：', (await proposal.count()) === 0);

  // 3：跨功能串联，不重新上传图片
  console.log('\n[串] 说：', '用这个商品的卖点再做一条带货短视频');
  console.log('答：', (await say('用这个商品的卖点再做一条带货短视频')).slice(0, 300));
  const video = page.locator('[class*=_card_]').filter({ hasText: '商品成片' }).last();
  await video.getByText('等你确认').waitFor({ timeout: 30000 });
  console.log('视频卡片：商品图', await video.locator('[class*=sources] img').count(), '张 | 描述：', (await video.locator('[class*=desc]').innerText().catch(() => '（无）')).replace(/\s+/g, ' ').slice(0, 160));
  await video.scrollIntoViewIfNeeded(); await shot('agent-2-video');

  await say('用 T1 的商品原图做高清修复，放大 2 倍。请创建素材工具卡片。');
  const card = page.locator('[class*=_runCard_]').filter({hasText: '高清修复'}).last();
  await card.getByText('待确认', {exact:true}).waitFor();
  await card.getByText('演示', {exact:true}).waitFor();
  await card.getByRole('button', {name:'开始生成'}).click();
  await card.getByText('已完成', {exact:true}).first().waitFor({timeout:60000});

  // 刷新后：任务动态不出现在对话里
  await page.reload();
  await page.locator('[class*=_card_]').first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(1500);
  console.log('\n刷新后对话里出现"任务动态"字样：', (await page.locator('body').innerText()).includes('任务动态'));
  await browser.close();
})().catch((e) => { console.error('E2E FAILED:', e.message.split('\n')[0]); process.exit(1); });
