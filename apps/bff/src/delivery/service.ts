import { registry, type VersionRegistry } from '../metrics/registry.ts';
import { mkdirSync, existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { chinaDate, hash, type Content, type DeliverySource, type Metrics, type Day } from './source.ts';

export type PushRecord = Content & { visitorId: string; contentId: string; accountId: string; accountName: string; materialId: string; pushedAt: string };
export function contentId(c: Content) {
  return `${c.taskId}:${c.type}:${c.index}`;
}
const fail = (status: number, message: string): never => { throw Object.assign(new Error(message), { status }); };
export function parseContent(value: unknown): Content {
  const c = value as Content | null;
  if (!c || typeof c.taskId !== 'string' || !/^[A-Za-z0-9_.:-]{1,256}$/.test(c.taskId) || !['product-detail', 'product-video', 'live-clip'].includes(c.type) || !Number.isInteger(c.index) || c.index < 0 || c.index > 10000) return fail(400, '内容参数不合法');
  return { taskId: c.taskId, type: c.type, index: c.index };
}
export function effectiveSpend(value = process.env.DELIVERY_EFFECTIVE_SPEND): number {
  const n = Number(value ?? 100);
  if (!Number.isFinite(n) || n <= 0) throw new Error('DELIVERY_EFFECTIVE_SPEND 必须为正数');
  return n;
}
export function total(rows: Metrics[]) {
  const m = rows.reduce((a, b) => ({ spend: a.spend + b.spend, impressions: a.impressions + b.impressions, clicks: a.clicks + b.clicks, revenue: a.revenue + b.revenue }), { spend: 0, impressions: 0, clicks: 0, revenue: 0 });
  return { ...m, ctr: m.impressions ? m.clicks / m.impressions : null, roi: m.spend ? m.revenue / m.spend : null };
}
export class DeliveryService {
  private pending = new Map<string, Promise<PushRecord[]>>();
  private versions: VersionRegistry;
  private dataDir: string;
  private source: DeliverySource;
  private ownsCompleted: (visitorId: string, content: Content) => boolean;
  readonly threshold: number;
  private now: () => Date;
  constructor(dataDir: string, source: DeliverySource, ownsCompleted: (visitorId: string, content: Content) => boolean, threshold = effectiveSpend(), now = () => new Date()) {
    this.versions = registry(dataDir);
    this.dataDir = dataDir; this.source = source; this.ownsCompleted = ownsCompleted; this.threshold = threshold; this.now = now;
    mkdirSync(join(dataDir, 'delivery'), { recursive: true });
  }
  private file(visitorId: string) { return join(this.dataDir, 'delivery', `${hash(visitorId)}.json`); }
  records(visitorId: string): PushRecord[] { const f = this.file(visitorId); return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : []; }
  get mock() { return this.source.mock; }
  accounts(visitorId: string) { return this.source.accounts(visitorId); }
  async push(visitorId: string, input: unknown, ids: unknown): Promise<PushRecord[]> {
    const c = parseContent(input);
    if (!this.ownsCompleted(visitorId, c)) return fail(404, '内容不存在或尚未生成完成');
    const identity = { visitorId, kind: c.type, taskId: c.taskId, index: c.type === 'live-clip' ? c.index : undefined };
    const version = this.versions.lookup(identity) ?? this.versions.register(identity, this.now().toISOString());
    const id = version.versionId;
    const matches = (r: PushRecord) => r.index === c.index && (r.contentId === id || version.seq === 1 && r.contentId === contentId(c));
    if (!Array.isArray(ids) || !ids.length || ids.length > 10 || ids.some(id => typeof id !== 'string')) return fail(400, '请选择有效账户');
    // 同访客请求串行，避免并发多账户写入覆盖；不同访客互不阻塞。
    const previous = this.pending.get(visitorId) ?? Promise.resolve([]);
    const job = previous.catch(() => []).then(async () => {
      const accounts = await this.accounts(visitorId);
      if (ids.some(id => !accounts.some(a => a.id === id))) return fail(400, '账户不存在');
      for (const accountId of new Set<string>(ids)) {
        const records = this.records(visitorId);
        if (records.some(r => matches(r) && r.accountId === accountId)) continue;
        const pushedAt = this.now().toISOString();
        const materialId = await this.source.push({ visitorId, content: c, accountId, pushedAt, idempotencyKey: `${visitorId}:${id}:${c.index}:${accountId}` });
        records.push({ ...c, visitorId, contentId: id, accountId, accountName: accounts.find(a => a.id === accountId)!.name, materialId, pushedAt });
        const file = this.file(visitorId);
        writeFileSync(file + '.tmp', JSON.stringify(records, null, 2));
        renameSync(file + '.tmp', file);
      }
      return this.records(visitorId).filter(matches);
    });
    this.pending.set(visitorId, job);
    try { return await job; } finally { if (this.pending.get(visitorId) === job) this.pending.delete(visitorId); }
  }
  async content(visitorId: string, input: unknown) {
    const c = parseContent(input);
    const id = this.versions.lookup({ visitorId, kind: c.type, taskId: c.taskId, index: c.index })?.versionId ?? contentId(c);
    const history = new Map(this.versions.versions().filter(v => v.visitorId === visitorId).map(v => [v.versionId,v]));
    const chain = history.get(id)?.chainId;
    const matches = (r: PushRecord) => r.index === c.index && (r.contentId === id || r.contentId === contentId(c) ||
      !!chain && (history.get(r.contentId) ?? (r.contentId === contentId(r) ? this.versions.lookup({visitorId,kind:r.type,taskId:r.taskId,index:r.index}) : undefined))?.chainId === chain);
    const records = this.records(visitorId).filter(matches);
    if (!records.length) return fail(404, '没有这条内容的推送记录');
    const today = chinaDate(this.now());
    const monday = new Date(today + 'T00:00:00Z');
    monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
    const weekStart = monday.toISOString().slice(0, 10);
    const dates = Array.from({ length: 14 }, (_, i) => new Date(Date.parse(today) - (13 - i) * 86400000).toISOString().slice(0, 10));
    const accounts = await Promise.all(records.map(async r => {
      const report = await this.source.report(r.materialId);
      const plans = report.plans.map(p => ({ ...p, days: p.days.filter(d => dates.includes(d.date)) }));
      return { accountId: r.accountId, accountName: r.accountName, materialId: r.materialId, updatedAt: report.updatedAt, plans: plans.map(p => ({ ...p, metrics: total(p.days) })), metrics: total(plans.flatMap(p => p.days)), otherMaterials: report.otherMaterials };
    }));
    const days: Day[] = accounts.flatMap(a => a.plans.flatMap(p => p.days));
    const weeklySpend = total(days.filter(d => d.date >= weekStart)).spend;
    return { ...c, contentId: id, mock: this.source.mock, threshold: this.threshold, thresholdPlaceholder: true, updatedAt: accounts.map(a => a.updatedAt).sort()[0], metrics: total(days), weeklySpend, effective: weeklySpend >= this.threshold, accountCount: accounts.length, waiting: !days.length, trend: dates.map(date => ({ date, ...total(days.filter(d => d.date === date)) })), accounts };
  }
  async summary(visitorId: string) {
    const history = new Map(this.versions.versions().filter(v => v.visitorId === visitorId).map(v => [v.versionId,v]));
    const unmatched = [];
    const groups = new Map<string,Content>();
    for (const row of this.records(visitorId)) {
      const version = history.get(row.contentId) ?? (row.contentId === contentId(row)
        ? this.versions.lookup({visitorId,kind:row.type,taskId:row.taskId,index:row.index}) : undefined);
      if (!version) { unmatched.push({...row,unmatched:true}); continue; }
      groups.set(JSON.stringify([version.chainId,row.index]),row);
    }
    const items = await Promise.all([...groups.values()].map(c => this.content(visitorId,c)));
    return { mock: this.source.mock, threshold: this.threshold, thresholdPlaceholder: true, unmatched, updatedAt: items.map(i => i.updatedAt).sort()[0] ?? null, items: items.map(({ accounts, trend, ...item }) => item) };
  }
}
