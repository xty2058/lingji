import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DeliveryService, effectiveSpend, parseContent, total } from './service.ts';
import { MockDeliverySource, type Content } from './source.ts';
import { ownsCompletedContent } from './ownership.ts';
import type { DetailRun } from '../detail/types.ts';
const c: Content = { taskId: 'task-1', type: 'product-detail', index: 0 };
function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'delivery-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = new MockDeliverySource();
  const create = (threshold = 100) => new DeliveryService(dir, source, (v, x) => v === 'owner' && x.taskId === c.taskId && x.index === 0, threshold, () => new Date('2026-11-22T10:00:00Z'));
  return { dir,source, service: create(), create };
}
test('推送并发幂等、重启后仍幂等，跨访客不可读写', async t => {
  const { service, create } = setup(t);
  await Promise.all([service.push('owner', c, ['demo-a']), service.push('owner', c, ['demo-a', 'demo-b'])]);
  assert.match(service.records('owner')[0].contentId, /^LJ-[0-9A-F]{8}$/);
  assert.equal(service.records('owner').length, 2);
  await create().push('owner', c, ['demo-a']);
  assert.equal(service.records('owner').length, 2);
  assert.equal((await service.summary('other')).items.length, 0);
  await assert.rejects(service.push('other', c, ['demo-a']), { status: 404 });
  await assert.rejects(service.content('other', c), { status: 404 });
});
test('未完成内容、非法序号、非法账户不能推送', async t => {
  const { service } = setup(t);
  await assert.rejects(service.push('owner', { ...c, index: 1 }, ['demo-a']), { status: 404 });
  await assert.rejects(service.push('owner', c, ['unknown']), { status: 400 });
  assert.throws(() => parseContent({ ...c, index: 0.5 }), { status: 400 });
  const run = { id: c.taskId, status: 'RUNNING', images: [{ state: 'generating', file: 'old.png' }] } as unknown as DetailRun;
  assert.equal(ownsCompletedContent(c, { details: [run], videos: [], clips: [] }), false);
  run.images[0].state = 'checked';
  assert.equal(ownsCompletedContent(c, { details: [run], videos: [], clips: [] }), true);
});
test('多账户多计划合并、加权比率、周门槛边界与等待数据', async t => {
  const { service, create } = setup(t);
  await service.push('owner', c, ['demo-a', 'demo-b', 'demo-c']);
  const d = await service.content('owner', c);
  assert.equal(d.accountCount, 3); assert.equal(d.trend.length, 14);
  close(d.metrics.spend, d.accounts.reduce((n, a) => n + a.metrics.spend, 0));
  assert.equal(d.metrics.ctr, d.metrics.clicks / d.metrics.impressions);
  assert.equal(d.metrics.roi, d.metrics.revenue / d.metrics.spend);
  assert.equal(d.effective, true);
  assert.equal((await create(d.weeklySpend).content('owner', c)).effective, true);
  assert.equal((await create(d.weeklySpend + 1).content('owner', c)).effective, false);
  assert.equal(d.accounts[2].metrics.roi, null);
  assert.equal(d.accounts[1].metrics.spend < 100, true);
  assert.equal((await service.summary('owner')).items.length, 1);
});
test('假数据确定性及无数据状态', async t => {
  const { source, service } = setup(t);
  const records = await service.push('owner', c, ['demo-c']);
  assert.deepEqual(await source.report(records[0].materialId), await new MockDeliverySource().report(records[0].materialId));
  const d = await service.content('owner', c);
  assert.equal(d.waiting, true); assert.equal(d.effective, false); assert.equal(d.metrics.ctr, null);
  assert.equal(effectiveSpend(undefined), 100); assert.equal(effectiveSpend('23'), 23); assert.throws(() => effectiveSpend('NaN'));
});
test('周门槛采用北京时间周一，不把前一周消耗计入', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'delivery-week-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  let now = new Date('2026-11-22T10:00:00Z');
  const service = new DeliveryService(dir, new MockDeliverySource(), () => true, 100, () => now);
  await service.push('owner', c, ['demo-a']);
  const sunday = await service.content('owner', c); assert.equal(sunday.effective, true);
  now = new Date('2026-11-22T16:00:00Z');
  const monday = await service.content('owner', c);
  assert.equal(monday.weeklySpend, 0); assert.equal(monday.effective, false); assert.ok(monday.metrics.spend > 100);
});

test('各层级按原始明细合计，比例来自合计分子与分母', async t => {
  const { service } = setup(t);
  await service.push('owner', c, ['demo-a', 'demo-b', 'demo-c']);
  const detail = await service.content('owner', c);
  const fields = ['spend', 'revenue', 'impressions', 'clicks'] as const;
  const check = (actual: typeof detail.metrics, rows: { spend: number; revenue: number; impressions: number; clicks: number }[]) => {
    for (const field of fields) close(actual[field], rows.reduce((sum, row) => sum + row[field], 0));
    assert.equal(actual.ctr, actual.impressions ? actual.clicks / actual.impressions : null);
    assert.equal(actual.roi, actual.spend ? actual.revenue / actual.spend : null);
  };
  check(detail.metrics, detail.accounts.map(a => a.metrics));
  check(detail.metrics, detail.trend);
  for (const account of detail.accounts) {
    check(account.metrics, account.plans.map(p => p.metrics));
    for (const plan of account.plans) check(plan.metrics, plan.days);
  }
  for (const day of detail.trend) check(day, detail.accounts.flatMap(a => a.plans.flatMap(p => p.days.filter(d => d.date === day.date))));
});

// 金额仍为原始 number；不同加法结合顺序允许 IEEE-754 误差，禁止分币级差额。
function close(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
}

test('假数据在素材、账户、计划与日期间波动且保持确定性', async () => {
  const source = new MockDeliverySource();
  for (let seed = 0; seed < 40; seed++) {
    for (const accountId of ['demo-a', 'demo-b']) {
      const id = await source.push({ accountId, idempotencyKey: `material-${seed}`, pushedAt: '2026-11-22T10:00:00Z' });
      const report = await source.report(id);
      assert.deepEqual(report, await new MockDeliverySource().report(id));
      const otherId = await source.push({ accountId, idempotencyKey: `material-${seed + 1}`, pushedAt: '2026-11-22T10:00:00Z' });
      assert.notDeepEqual(report.plans[0].days, (await source.report(otherId)).plans[0].days);
      const daily = report.plans[0].days.map((d, i) => d.spend + report.plans[1].days[i].spend);
      assert.ok(daily.some((n, i) => i > 0 && n > daily[i - 1]));
      assert.ok(daily.some((n, i) => i > 0 && n < daily[i - 1]));
      assert.ok(report.otherMaterials.ctr >= 0.015 && report.otherMaterials.ctr <= 0.05);
      assert.ok(!Number.isInteger(report.otherMaterials.roi));
      for (let i = 0; i < 14; i++) {
        assert.ok(report.plans[0].days[i].spend > report.plans[1].days[i].spend);
      }
      for (const plan of report.plans) {
        assert.ok(new Set(plan.days.map(d => d.revenue)).size > 10);
        assert.ok(new Set(plan.days.map(d => d.clicks / d.impressions)).size > 10);
        for (const d of plan.days) {
          assert.ok(Number.isInteger(d.impressions) && Number.isInteger(d.clicks));
          assert.ok(d.clicks / d.impressions >= 0.015 && d.clicks / d.impressions <= 0.05);
          assert.ok(!Number.isInteger(d.revenue / d.spend));
          assert.ok(accountId === 'demo-a' ? daily.every(n => n >= 100) : daily.reduce((a, b) => a + b, 0) < 100);
        }
      }
    }
  }
});


test('原始精度参与合计，不先把单行金额或比率格式化', () => {
  const rows = [
    { spend: 1.004, revenue: 2.008, clicks: 1, impressions: 31 },
    { spend: 2.004, revenue: 3.008, clicks: 7, impressions: 200 },
  ];
  const result = total(rows);
  assert.equal(result.spend, rows[0].spend + rows[1].spend);
  assert.equal(result.revenue, rows[0].revenue + rows[1].revenue);
  assert.equal(result.ctr, 8 / 231);
  assert.equal(result.roi, result.revenue / result.spend);
  assert.notEqual(result.spend, 3);
});

test('旧链推送与未匹配记录分别汇总',async t=>{
  const {dir,service}=setup(t);
  const {registry}=await import('../metrics/registry.ts');
  const {writeFileSync,readdirSync}=await import('node:fs');
  const store=registry(dir);
  const identity={visitorId:'owner',taskId:c.taskId,kind:c.type,group:'example'};
  store.register(identity,'2026-11-22T09:00:00Z');
  const [row]=await service.push('owner',c,['demo-a']);
  store.register({...identity,taskId:'next'},'2026-11-22T10:00:00Z');
  assert.equal((await service.content('owner',{...c,taskId:'next'})).accountCount,1);
  const folder=join(dir,'delivery');
  writeFileSync(join(folder,readdirSync(folder)[0]),JSON.stringify([row,{...row,contentId:'unknown'}]));
  const summary=await service.summary('owner');
  assert.equal(summary.items.length,1);assert.equal(summary.unmatched[0].contentId,'unknown');
});
