import { kinds, type Version, type Event } from './registry.ts';

export function adoptionWindow() {
  const hours = Number(process.env.ADOPTION_WINDOW_HOURS ?? 72);
  if (!Number.isFinite(hours) || hours <= 0) throw new Error('ADOPTION_WINDOW_HOURS 必须为正数');
  return hours;
}
const day = 86400000;
const offset = 8 * 3600000;
export function weeklyAdoption(versions: Version[], events: Event[], options: { weekOf?: string; windowHours: number; now: Date }) {
  const now = options.now.getTime();
  const date = options.weekOf ?? new Date(now + offset).toISOString().slice(0, 10);
  const anchor = new Date(date + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(+anchor) || anchor.toISOString().slice(0, 10) !== date)
    throw Object.assign(new Error('week 应为有效日期 YYYY-MM-DD'), { status: 400 });
  const start = +anchor - (anchor.getUTCDay() + 6) % 7 * day - offset;
  const unique = new Map(versions.map(v => [v.versionId, v]));
  const chains = new Map<string, Version[]>();
  for (const v of unique.values()) {
    const chain = chains.get(v.chainId);
    if (chain) chain.push(v);
    else chains.set(v.chainId, [v]);
  }
  const application = (e: Event) => JSON.stringify([e.visitorId,e.versionId,e.detail]);
  const revoked = new Set(events.filter(e => e.event === 'rollback' && Date.parse(e.at) <= now).map(application));
  const first = new Map<string, number>();
  for (const e of events) {
    if (e.event === 'apply' && revoked.has(application(e))) continue;
    const at = Date.parse(e.at);
    if ((e.event === 'apply' || e.event === 'export') && unique.get(e.versionId)?.visitorId === e.visitorId && at <= now)
      first.set(e.versionId, Math.min(first.get(e.versionId) ?? Infinity, at));
  }
  const counts = () => ({ adopted: 0, pending: 0, redone: 0 });
  const total = counts();
  const byKind = Object.fromEntries(kinds.map(k => [k, counts()]));
  const items = [];
  for (const [id, at] of first) {
    if (at < start || at >= start + 7 * day) continue;
    const v = unique.get(id)!;
    const end = at + options.windowHours * 3600000;
    let status: 'pending' | 'adopted' | 'redone' = 'pending';
    if (now >= end) {
      const redone = chains.get(v.chainId)!.some(next => {
        const created = Date.parse(next.createdAt);
        return next.seq > v.seq && created >= at && created <= end;
      });
      status = redone ? 'redone' : 'adopted';
    }
    total[status]++;
    byKind[v.kind][status]++;
    items.push({ versionId: id, kind: v.kind, firstAt: new Date(at).toISOString(), status });
  }
  return { week: new Date(start + offset).toISOString().slice(0, 10), ...total, byKind, items };
}
