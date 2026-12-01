import { useEffect, useState } from 'react';
import { readJson, apiFetch } from '../lib/api';
import { useInvite } from '../lib/invite';
import styles from './AssetsPage.module.css';

const kinds = { 'product-detail': '智能商详', 'product-video': '商品视频', 'live-clip': '直播切片', tool: '素材工具' };
const statuses = { adopted: '有效采纳', pending: '待定', redone: '推倒重做' };
type Report = {
  week: string;
  byKind: Record<keyof typeof kinds, Record<keyof typeof statuses, number>>;
  items: { versionId: string; kind: keyof typeof kinds; firstAt: string; status: keyof typeof statuses }[];
};

export function MetricsPage() {
  const { authorized, requireInvite } = useInvite();
  const [date, setDate] = useState('');
  const [report, setReport] = useState<Report>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!authorized) return;
    const controller = new AbortController();
    setReport(undefined);
    setFailed(false);
    async function load() {
      try {
        const response = await apiFetch('/bff/metrics/mine' + (date ? '?week=' + date : ''), { signal: controller.signal });
        if (!response.ok) throw new Error();
        const data = await readJson(response);
        if (!controller.signal.aborted) setReport(data);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => controller.abort();
  }, [date, authorized]);
  return <div className={styles.page}>
    <h1>我的采纳明细</h1>
    {authorized === false && <button onClick={() => void requireInvite()}>输入邀请码</button>}
    {authorized && <>
      <label>选择周内日期 <input type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
      {failed && <p role="alert">服务暂时不可用，请稍后重试</p>}
      {report && <>
        <h2>{report.week} 当周</h2>
        <table><thead><tr><th>内容类型</th><th>有效采纳</th><th>待定</th><th>推倒重做</th></tr></thead>
          <tbody>{Object.entries(kinds).map(([kind, name]) => {
            const count = report.byKind[kind as keyof typeof kinds];
            return <tr key={kind}><th>{name}</th><td>{count.adopted}</td><td>{count.pending}</td><td>{count.redone}</td></tr>;
          })}</tbody></table>
        {report.items.length ? <ul>{report.items.map(item => <li key={item.versionId}>{item.versionId} · {kinds[item.kind]} · {statuses[item.status]} · 首次采纳 {new Date(item.firstAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}</li>)}</ul> : <p>该周没有首次采纳记录。</p>}
      </>}
    </>}
  </div>;
}
