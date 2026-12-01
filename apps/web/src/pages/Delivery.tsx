import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { readJson, apiFetch } from '../lib/api';
import { formatMoney, formatCount, formatCtr, formatRoi } from '../lib/deliveryFormat';
import buttons from '../styles/buttons.module.css';
import styles from './AssetsPage.module.css';
export type Content = { taskId: string; type: string; index: number };
type Metrics = { spend: number; impressions: number; clicks: number; revenue: number; ctr: number | null; roi: number | null };
export type DeliveryItem = Content & { contentId: string; metrics: Metrics; weeklySpend: number; effective: boolean; accountCount: number; waiting: boolean; updatedAt: string; threshold: number };
type Detail = DeliveryItem & { trend: (Metrics & { date: string })[]; accounts: { accountId: string; accountName: string; metrics: Metrics; plans: { id: string; name: string; metrics: Metrics }[]; otherMaterials: { ctr: number; roi: number } }[] };
export const keyOf = (c: Content) => `${c.taskId}:${c.type}:${c.index}`;
async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await apiFetch(url, init); const data = await readJson(res);
  if (!res.ok) throw new Error(data.error || '投放数据加载失败'); return data;
}
export function useDelivery(authorized: boolean) {
  const [items, setItems] = useState<DeliveryItem[]>([]);
  const [error, setError] = useState('');
  const refresh = useCallback(async () => {
    try { const data = await request<{ items: DeliveryItem[] }>('/bff/delivery/summary'); setItems(data.items); setError(''); }
    catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { if (!authorized) { setItems([]); return; } void refresh(); const id = setInterval(() => void refresh(), 60000); return () => clearInterval(id); }, [authorized, refresh]);
  return { items, error, refresh };
}
export function DeliveryBadge() { return <strong className={styles.demoBadge}>演示数据</strong>; }
export function DeliveryStatus({ item, onDetail }: { item: DeliveryItem; onDetail: () => void }) {
  const summaryId = useId();
  return (
    <div className={styles.deliveryStatus}>
      <button type="button" className={styles.deliveryTrigger} aria-describedby={summaryId} aria-haspopup="dialog" onClick={onDetail}>投放中</button>
      <div id={summaryId} role="tooltip" className={styles.deliverySummary}>
        <DeliveryBadge />
        <span>{item.waiting ? '等待数据' : `${formatCount(item.accountCount)} 个账户`}</span>
        {!item.waiting && <span>消耗 {formatMoney(item.metrics.spend)} · ROI {formatRoi(item.metrics.roi)}</span>}
      </div>
    </div>
  );
}
export function DeliveryModal({ mode, content, close, refreshed }: { mode: 'push' | 'detail'; content: Content; close: () => void; refreshed: () => Promise<void> }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [accounts, setAccounts] = useState<{ id: string; name: string }[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setError(''); setLoading(true);
    try {
      if (mode === 'push') setAccounts((await request<{ accounts: { id: string; name: string }[] }>('/bff/delivery/accounts')).accounts);
      else setDetail(await request<Detail>(`/bff/delivery/content?${new URLSearchParams({ taskId: content.taskId, type: content.type, index: String(content.index) })}`));
    } catch (e) { setError((e as Error).message); } finally { setLoading(false); }
  }, [mode, content]);
  useEffect(() => { ref.current?.showModal(); void load(); }, [load]);
  async function push() {
    setBusy(true); setError('');
    try { await request('/bff/delivery/push', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content, accountIds: selected }) }); await refreshed(); close(); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <dialog onClose={e => { if (!e.currentTarget.open) close(); }} ref={ref} className={styles.deliveryDialog} onCancel={e => { e.preventDefault(); if (!busy) close(); }} aria-labelledby="delivery-title">
    <header className={styles.dialogHead}><h2 id="delivery-title">{mode === 'push' ? '推送到磁力金牛' : '投放数据'}</h2><button className={styles.action} onClick={close} disabled={busy} aria-label="关闭投放弹窗">关闭</button></header>
    <DeliveryBadge />
    <p className={styles.deliveryNote}>仅统计经灵机推送的内容。当前使用假数据，不会推送至真实账户。</p>
    {error && <p role="alert">{error} <button className={styles.action} onClick={() => void load()} disabled={busy}>重新加载</button></p>}
    {loading && <p role="status">加载中…</p>}
    {mode === 'push' && <><p>选择账户（可多选）。推送不消耗生成额度。</p><fieldset className={styles.accountChoices} disabled={busy || loading}><legend>演示金牛账户</legend>{accounts.map(a => <label key={a.id}><input type="checkbox" checked={selected.includes(a.id)} onChange={e => setSelected(e.target.checked ? [...selected, a.id] : selected.filter(id => id !== a.id))} />{a.name}</label>)}</fieldset><p className={styles.deliveryNote}>A、B 演示近 14 天历史回填；C 固定为等待数据。演示数据不会随时间自动增长。</p><button className={buttons.primary} disabled={busy || !selected.length} onClick={() => void push()}>{busy ? '推送中…' : '确认推送'}</button></>}
    {mode === 'detail' && detail && <>
      <p className={styles.deliveryNote}>数据更新于 {new Date(detail.updatedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Shanghai' })}（磁力金牛报表约延迟 1 小时）<br />报表日期：{new Date(detail.updatedAt).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })}。北京时间；演示历史回填固定在首次推送时。</p>
      <h3>近 14 天汇总{detail.waiting ? ' · 等待数据' : ''}</h3>
      <div className={styles.metricGrid}>{[['消耗（元）', formatMoney(detail.metrics.spend)], ['曝光', formatCount(detail.metrics.impressions)], ['点击率', formatCtr(detail.metrics.ctr)], ['成交金额（元）', formatMoney(detail.metrics.revenue)], ['ROI', formatRoi(detail.metrics.roi)], ['账户数', formatCount(detail.accountCount)]].map(([name, value]) => <div key={name}><span>{name}</span><strong>{detail.waiting && name !== '账户数' ? '—' : value}</strong></div>)}</div>
      <p>本周消耗 {formatMoney(detail.waiting ? null : detail.weeklySpend)} · {detail.waiting ? '等待数据' : detail.effective ? '已达有效投放门槛' : '未达有效投放门槛'}<br /><small>北京时间周一至今，门槛 ≥ {formatMoney(detail.threshold)}（门槛为占位值）。每张图、每条视频、每个切片各计 1 条，多账户与多计划合并后去重。</small></p>
      <h3>近 14 天消耗趋势（元）</h3>
      {detail.waiting ? <p>刚推送，尚无效果数据。</p> : <Trend days={detail.trend} />}
      <h3>账户 / 计划明细</h3><div className={styles.tableScroll}><table className={styles.deliveryTable}><thead><tr><th>账户 / 计划</th><th>消耗（元）</th><th>曝光</th><th>点击率</th><th>成交金额（元）</th><th>ROI</th></tr></thead><tbody>{detail.accounts.map(a => <AccountRows key={a.accountId} account={a} />)}</tbody></table></div>
      <h3>同账户其他素材均值对比</h3><p className={styles.deliveryNote}>近 14 天同账户非灵机素材均值，仅展示数字。</p><div className={styles.tableScroll}><table className={styles.deliveryTable}><thead><tr><th>账户</th><th>本内容点击率</th><th>其他素材点击率均值</th><th>本内容 ROI</th><th>其他素材 ROI 均值</th></tr></thead><tbody>{detail.accounts.map(a => <tr key={a.accountId}><td>{a.accountName}</td><td>{formatCtr(a.metrics.ctr)}</td><td>{formatCtr(a.otherMaterials.ctr)}</td><td>{formatRoi(a.metrics.roi)}</td><td>{formatRoi(a.otherMaterials.roi)}</td></tr>)}</tbody></table></div>
    </>}
  </dialog>;
}
function AccountRows({ account: a }: { account: Detail['accounts'][number] }) {
  const row = (name: string, m: Metrics, id: string) => <tr key={id}><td>{name}</td><td>{formatMoney(a.plans.length ? m.spend : null)}</td><td>{formatCount(a.plans.length ? m.impressions : null)}</td><td>{formatCtr(m.ctr)}</td><td>{formatMoney(a.plans.length ? m.revenue : null)}</td><td>{formatRoi(m.roi)}</td></tr>;
  return <>{row(`${a.accountName}（合计）${a.plans.length ? '' : ' · 等待数据'}`, a.metrics, a.accountId)}{a.plans.map(p => row(`↳ ${p.name}`, p.metrics, p.id))}</>;
}
function Trend({ days }: { days: Detail['trend'] }) {
  const max = Math.max(1, ...days.map(d => d.spend));
  const points = days.map((d, i) => `${50 + i * 36},${150 - d.spend / max * 120}`).join(' ');
  return <><svg viewBox="0 0 560 190" role="img" aria-label="近 14 天每日消耗折线图，逐日数值见下方表格" className={styles.trend}><path d="M50 20V150H530" fill="none" stroke="currentColor" opacity=".3" /><text x="4" y="30">{formatMoney(max)}</text><text x="24" y="154">{formatMoney(0)}</text><polyline points={points} fill="none" stroke="var(--color-brand)" strokeWidth="2" />{days.map((d, i) => <circle key={d.date} cx={50 + i * 36} cy={150 - d.spend / max * 120} r="3" fill="var(--color-brand)"><title>{d.date}：{formatMoney(d.spend)}</title></circle>)}<text x="50" y="180">{days[0].date.slice(5)}</text><text x="480" y="180">{days[13].date.slice(5)}</text></svg><details><summary>查看每日数值</summary><div className={styles.tableScroll}><table className={styles.deliveryTable}><thead><tr><th>日期</th><th>消耗（元）</th></tr></thead><tbody>{days.map(d => <tr key={d.date}><td>{d.date}</td><td>{formatMoney(d.spend)}</td></tr>)}</tbody></table></div></details></>;
}
