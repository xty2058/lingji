import { createHash } from 'node:crypto';

export type Content = { taskId: string; type: 'product-detail' | 'product-video' | 'live-clip'; index: number };
export type Account = { id: string; name: string };
export type Metrics = { spend: number; impressions: number; clicks: number; revenue: number };
export type Day = Metrics & { date: string };
export type Report = { updatedAt: string; plans: { id: string; name: string; days: Day[] }[]; otherMaterials: { ctr: number; roi: number } };
export interface DeliverySource {
  readonly mock: boolean;
  accounts(visitorId: string): Promise<Account[]>;
  push(input: { visitorId: string; content: Content; accountId: string; idempotencyKey: string; pushedAt: string }): Promise<string>;
  report(materialId: string): Promise<Report>;
}
export const hash = (s: string) => createHash('sha256').update(s).digest('hex');
export const chinaDate = (date: Date) => new Date(date.getTime() + 8 * 3600000).toISOString().slice(0, 10);

/** 纯演示协议；这里的 ID 和字段不是磁力金牛真实 API。素材 ID 固定报表日期和随机种子。 */
export class MockDeliverySource implements DeliverySource {
  readonly mock = true;
  async accounts(): Promise<Account[]> {
    return [{ id: 'demo-a', name: '演示店铺 A（有消耗）' }, { id: 'demo-b', name: '演示店铺 B（小额消耗）' }, { id: 'demo-c', name: '演示店铺 C（等待数据）' }];
  }
  async push(input: { accountId: string; idempotencyKey: string; pushedAt: string }): Promise<string> {
    return `${input.accountId}_${Date.parse(input.pushedAt)}_${hash(input.idempotencyKey).slice(0, 12)}`;
  }
  async report(materialId: string): Promise<Report> {
    const [account, timestamp] = materialId.split('_');
    const updated = new Date(Math.floor(Number(timestamp) / 3600000) * 3600000 - 3600000);
    // 每个维度独立取种子，读取顺序不影响结果；不依赖系统随机数或当前日期。
    const random = (key: string) => parseInt(hash(`${materialId}:${key}`).slice(0, 8), 16) / 0x100000000;
    const share = 0.60 + random('plan-share') * 0.16;
    const phase = random('phase') * Math.PI * 2;
    const days = Array.from({ length: 14 }, (_, i) => {
      // 周期起伏叠加日噪声；A 每日超过默认门槛，B 即使整周也低于门槛。
      const wave = Math.sin(i * Math.PI / 3 + phase);
      const spend = account === 'demo-a' ? 155 + wave * 30 + random(`spend:${i}`) * 24 : 2.4 + wave * 0.8 + random(`spend:${i}`);
      return { date: chinaDate(new Date(updated.getTime() - (13 - i) * 86400000)), cents: Math.round(spend * 100) };
    });
    // 演示历史回填，日期固定在首次推送；C 固定模拟尚未回收报表，不冒充实时数据。
    return {
      updatedAt: updated.toISOString(),
      plans: account === 'demo-c' ? [] : [0, 1].map(plan => ({
        id: `${materialId}-plan-${plan}`, name: `演示计划 ${plan + 1}`,
        days: days.map((d, i) => {
          const firstCents = Math.round(d.cents * (share + (random(`share:${i}`) - 0.5) * 0.06));
          const spend = (plan === 0 ? firstCents : d.cents - firstCents) / 100;
          const key = `${plan}:${i}`;
          const impressions = Math.round(spend * (90 + random(`impressions:${key}`) * 130));
          // 对小额计划约束整数点击边界，实际点击 / 曝光仍处于 1.5%–5%。
          const clicks = Math.max(Math.ceil(impressions * 0.015), Math.min(Math.floor(impressions * 0.05), Math.round(impressions * (0.021 + random(`ctr:${key}`) * 0.023))));
          const roi = (account === 'demo-a' ? 1.13 : 2.13) + random(`roi:${key}`) * 0.70;
          return { date: d.date, spend, impressions, clicks, revenue: Math.round(spend * roi * 100) / 100 };
        }),
      })),
      otherMaterials: { ctr: 0.01813 + random('other-ctr') * 0.025, roi: 1.137 + random('other-roi') * 0.70 },
    };
  }
}
