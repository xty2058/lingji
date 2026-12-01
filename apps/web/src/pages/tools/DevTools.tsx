import { useState } from 'react';
import { catalog, type Run } from './data';
import { Result, statuses } from './Result';
import s from './Tools.module.css';

export default function DevTools() {
  const [status, setStatus] = useState<Run['status']>();
  const url = '/dev-samples/detail-0.webp',
    source = '/dev-samples/detail-source.webp';
  const run: Run | undefined = status
    ? {
        id: 'sample', params: {},
        tool: 'change-background',
        status,
        mock: true,
        createdAt: '2026-01-01',
        inputs: [{ url: source, thumbUrl: source }],
        outputs: status === 'succeeded' ? [{ kind: 'image', url, thumbUrl: url, downloadUrl: url }] : [],
        error:
          status === 'failed' || status === 'uncertain'
            ? { message: '上游服务未返回处理结果', billed: 'unknown' }
            : undefined,
      }
    : undefined;
  return (
    <div className={s.page}>
      <h1>素材工具状态样例</h1>
      <div className={s.row}>
        <button onClick={() => setStatus(undefined)}>空状态</button>
        {(Object.keys(statuses) as Run['status'][]).map((k) => (
          <button key={k} aria-pressed={k === status} onClick={() => setStatus(k)}>
            {statuses[k]}
          </button>
        ))}
      </div>
      <section className={s.stage}>
        <Result run={run} tool={catalog[0]} act={() => setStatus('running')} />
      </section>
    </div>
  );
}
