import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { TASKS_CHANGED_EVENT, apiFetch, readJson } from '../lib/api';
import { RunCardPlaceholder, RunCardShell, RunCardSteps } from './RunCardShell';
import { runStatuses } from './RunCardIdentity';
import base from './RunCardShell.module.css';
import buttons from '../styles/buttons.module.css';
import styles from './VideoRunCard.module.css';

// 与 BFF 的 video/view.ts 对应
type Status = 'WAITING_CONFIRM' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'INTERRUPTED' | 'CANCELED';
interface Settings { duration: 15 | 30 | 60; ratio: '9:16' | '1:1' | '16:9'; resolution: '720p' | '1080p' }
export interface VideoRunView {
  versionLabel?: string;
  id: string; status: Status; mock: boolean; title: string; description: string; settings: Settings;
  estimatedUnits: number; billedUnits: number | null; submitted: boolean;
  sources: Array<{ url: string; thumbUrl: string }>; videoUrl: string | null; durationSec: number | null;
  updatedAt?: string;
  error: { code: string; message: string } | null;
}

// 可灵公布的单价：720P 每秒 1.7 积分，1080P 每秒 2.0 积分
const estimate = (s: Settings) => Math.round(s.duration * (s.resolution === '1080p' ? 2.0 : 1.7) * 10) / 10;

interface Props { chatId?: string; toolCallId: string; fallback: ReactNode; onLoad?: (run: VideoRunView) => void }

export function VideoRunCard({ chatId, toolCallId, fallback, onLoad }: Props) {
  const url = !chatId ? `/bff/similar/${encodeURIComponent(toolCallId)}` : `/bff/chats/${chatId}/video-runs/${encodeURIComponent(toolCallId)}`;
  const [run, setRun] = useState<VideoRunView | null>(null);
  useEffect(() => { if (run?.settings?.ratio && Array.isArray(run.sources) && typeof run.description === 'string') onLoad?.(run); }, [run, onLoad]);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [tick, setTick] = useState(0);
  const misses = useRef(0);

  // 任务在后台推进，卡片定时取最新状态；等用户操作或已结束时不再轮询
  const active = !missing && (!run || run.status === 'RUNNING');
  const hasRun = run !== null;
  useEffect(() => {
    if (!active) return;
    let alive = true;
    const timer = setTimeout(async () => {
      try {
        const res = await apiFetch(url);
        if (!alive) return;
        if (res.ok) { const data = await readJson(res); if (alive) { misses.current = 0; setActionError(''); setRun(data); } }
        else if (res.status === 404) { misses.current += 1; if (!chatId || misses.current > 8) setMissing(true); }
      } catch { if (alive) setActionError('服务暂时不可用，请稍后重试'); }
      if (alive) setTick((t) => t + 1);
    }, hasRun ? 3000 : 400);
    return () => { alive = false; clearTimeout(timer); };
  }, [active, url, hasRun, tick]);

  // 对话有新进展时重新取一次状态（卡片平时只在任务进行中才轮询）
  useEffect(() => {
    const refresh = () => { apiFetch(url).then((r) => (r.ok ? readJson(r) : null)).then((d) => { if (d) setRun(d); }).catch(() => {}); };
    window.addEventListener(TASKS_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(TASKS_CHANGED_EVENT, refresh);
  }, [url]);

  const act = useCallback(async (action: string, body: unknown) => {
    setBusy(true);
    setActionError('');
    try {
      const res = await apiFetch(`${url}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await readJson(res);
      if (res.ok) setRun(data); else setActionError(data.error || '操作失败，请重试');
    } catch (e) { setActionError(e instanceof Error ? e.message : '网络出错，请重试'); }
    setBusy(false);
  }, [url]);

  if (missing) return <>{fallback}</>;
  if (!run && actionError) return <p role="alert">{actionError}</p>;
  if (!run) return <RunCardShell feature="video" />;
  return <VideoRunCardView run={run} busy={busy} actionError={actionError} act={act} />;
}

const STEPS = ['商品图', '确认设置', '生成视频', '交付'];
const STEP_INDEX: Record<Status, number> = {
  WAITING_CONFIRM: 1, RUNNING: 2, COMPLETED: 3, FAILED: 2, INTERRUPTED: 2, CANCELED: 1,
};

function videoHeadline(run: VideoRunView) {
  switch (run.status) {
    case 'WAITING_CONFIRM': return '确认设置后开始生成视频';
    case 'RUNNING': return <>正在生成 <strong>{run.settings.duration}</strong> 秒的商品视频</>;
    case 'COMPLETED': return <>成功生成 <strong>1</strong> 条商品视频</>;
    case 'FAILED': return '视频生成失败，可以重试';
    case 'INTERRUPTED': return '视频生成中断，可以继续查询';
    case 'CANCELED': return '商品视频任务已取消';
  }
}

export function VideoRunCardView({ run, busy = false, actionError, act, poster }: {
  run: VideoRunView;
  busy?: boolean;
  actionError?: string;
  act: (action: string, body: unknown) => void;
  poster?: string;
}) {
  if (!run.settings?.ratio || !Array.isArray(run.sources) || !Object.hasOwn(STEP_INDEX, run.status)) return <p>任务信息不完整</p>;
  const player = `${base.frame} ${styles.player} ${styles[`r${run.settings.ratio.replace(':', 'x')}`]}`;
  return (
    <RunCardShell feature="video" name={run.title} thumbnail={run.sources[0]?.thumbUrl} updatedAt={run.updatedAt}
      status={runStatuses.video[run.status]} headline={videoHeadline(run)}
      success={run.status === 'COMPLETED' ? '成功生成 1 条商品视频' : undefined}
      progress={<RunCardSteps labels={STEPS} current={STEP_INDEX[run.status]} finished={run.status === 'COMPLETED'}
        failed={run.status === 'FAILED' || run.status === 'INTERRUPTED'} canceled={run.status === 'CANCELED'}
        activity={run.status === 'RUNNING' && '通常需要几分钟，完成后可在这里和「资产」里查看。'} />}
      demo={run.mock && '演示模式：没有调用真实的视频模型，下面的视频是占位内容，用来演示流程。'}>
      {run.versionLabel && <small className="version-label">{run.versionLabel}</small>}

      {run.sources.length > 1 && run.status !== 'COMPLETED' && (
        <div className={styles.sources}>
          {run.sources.slice(1).map((s, i) => <img key={i} src={s.thumbUrl} alt={`商品图 ${i + 2}`} />)}
          <span>共 {run.sources.length} 张商品图</span>
        </div>
      )}

      {run.status === 'WAITING_CONFIRM' && <Confirm run={run} busy={busy} onConfirm={(settings) => act('confirm', { settings })} onCancel={() => act('cancel', {})} />}

      {run.status === 'RUNNING' && !run.videoUrl && (
        <div className={`${base.section} ${player}`}><RunCardPlaceholder animated>正在生成</RunCardPlaceholder></div>
      )}

      {(run.videoUrl || poster) && (
        <div className={`${base.section} ${player}`}>
          {run.videoUrl
            ? <video src={`${run.videoUrl}#t=0.1`} poster={poster} controls playsInline preload="metadata" aria-label="成片视频" />
            : <img src={poster} alt="成片视频预览" />}
        </div>
      )}
      {run.status === 'COMPLETED' && (
        <p className={styles.meta}>
          {run.durationSec ?? run.settings.duration} 秒 · {run.settings.ratio} · {run.settings.resolution}
          {run.billedUnits !== null && <> · 实际消耗 <strong className={base.warning}>{run.billedUnits}</strong> 积分</>}
        </p>
      )}

      {run.error && <p className={base.errorBox} role="alert">{run.error.message}</p>}
      {actionError && <p className={base.errorBox} role="alert">{actionError}</p>}

      <div className={base.footer}>
        {run.videoUrl && <a className={buttons.primary} href={`${run.videoUrl}?download=1`} download>下载视频</a>}
        {!run.videoUrl && poster && <a className={buttons.primary} href={poster} download>下载视频</a>}
        {run.status === 'INTERRUPTED' && <button type="button" className={buttons.primary} disabled={busy} onClick={() => act('resume', {})}>继续查询结果（不会重复计费）</button>}
        {run.status === 'FAILED' && run.sources.length > 0 && <button type="button" className={buttons.primary} disabled={busy} onClick={() => act('resume', {})}>重试（约 {run.estimatedUnits} 积分）</button>}
      </div>
    </RunCardShell>
  );
}

function Confirm({ run, busy, onConfirm, onCancel }: { run: VideoRunView; busy: boolean; onConfirm: (s: Settings) => void; onCancel: () => void }) {
  const [settings, setSettings] = useState<Settings>(run.settings);
  const group = <K extends keyof Settings>(label: string, key: K, options: Array<{ value: Settings[K]; text: string }>) => (
    <fieldset className={styles.field}>
      <legend>{label}</legend>
      <div className={base.chips}>
        {options.map((o) => (
          <button key={String(o.value)} type="button" aria-pressed={settings[key] === o.value} className={settings[key] === o.value ? base.chipOn : base.chip} onClick={() => setSettings((s) => ({ ...s, [key]: o.value }))}>{o.text}</button>
        ))}
      </div>
    </fieldset>
  );
  return (
    <div className={base.section}>
      <h4 className={base.decision}>确认成片设置与费用</h4>
      {run.description && <p className={styles.desc}>{run.description}</p>}
      {group('时长', 'duration', [{ value: 15, text: '15 秒' }, { value: 30, text: '30 秒' }, { value: 60, text: '60 秒' }])}
      {group('比例', 'ratio', [{ value: '9:16', text: '9:16 竖版' }, { value: '1:1', text: '1:1 方形' }, { value: '16:9', text: '16:9 横版' }])}
      {group('清晰度', 'resolution', [{ value: '720p', text: '720P' }, { value: '1080p', text: '1080P' }])}
      <p className={styles.generationNote}>视频由模型根据商品图和描述自动创作，开始后无法取消。</p>
      <div className={base.footer}>
        <button type="button" className={buttons.primary} disabled={busy} onClick={() => onConfirm(settings)}>确认并生成视频</button>
        <span className={base.cost}>预计消耗 <strong>{estimate(settings)}</strong> 积分</span>
        <button type="button" className={base.ghost} disabled={busy} onClick={onCancel}>取消</button>
      </div>
    </div>
  );
}
