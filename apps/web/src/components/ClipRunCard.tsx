import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { TASKS_CHANGED_EVENT, apiFetch, readJson } from '../lib/api';
import { RunCardActionIcon, RunCardPlaceholder, RunCardShell, RunCardSteps } from './RunCardShell';
import { runStatuses } from './RunCardIdentity';
import base from './RunCardShell.module.css';
import buttons from '../styles/buttons.module.css';
import styles from './ClipRunCard.module.css';

// 与 BFF 的 clip/view.ts 对应
type Status = 'WAITING_UPLOAD' | 'WAITING_CONFIRM' | 'RUNNING' | 'WAITING_REVIEW' | 'COMPLETED' | 'PARTIAL' | 'FAILED' | 'INTERRUPTED' | 'CANCELED';
type Stage = 'UPLOAD' | 'AUDIO' | 'ASR' | 'FIND' | 'REVIEW' | 'RENDER' | 'DONE';
interface Candidate { id: number; start: number; end: number; title: string; kind: string; product: string; reason: string; score: number; selected: boolean }
interface Clip { versionLabel?: string; id: number; state: 'pending' | 'rendering' | 'done' | 'failed'; title: string; start: number; end: number; error: string | null; url: string | null }
export interface ClipRunView {
  id: string; status: Status; stage: Stage; mock: boolean; criteria: string; keywords?: string[];
  upload: { name: string; size: number; partSize: number; partCount: number; received: number[] } | null;
  source: { name: string; durationSec: number; width: number; height: number; removed: boolean; expiresAt: string | null } | null;
  progress: { chunksDone: number; chunksTotal: number; windowsDone: number; windowsTotal: number; clipsDone: number; clipsTotal: number };
  updatedAt?: string;
  hasUncertain: boolean; candidates: Candidate[]; clips: Clip[]; error: { code: string; message: string } | null;
}

const STEPS: Array<{ label: string; stages: Stage[] }> = [
  { label: '上传', stages: ['UPLOAD'] }, { label: '识别讲解', stages: ['AUDIO', 'ASR'] }, { label: '挑片段', stages: ['FIND'] },
  { label: '选片', stages: ['REVIEW'] }, { label: '剪辑', stages: ['RENDER', 'DONE'] },
];

const clock = (sec: number) => {
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor(s / 60) % 60).padStart(2, '0');
  return `${h > 0 ? `${h}:` : ''}${mm}:${String(s % 60).padStart(2, '0')}`;
};
const formatDay = (iso: string) => { const d = new Date(iso); return `${d.getMonth() + 1} 月 ${d.getDate()} 日`; };
const sizeText = (bytes: number) => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(2)} GB` : `${Math.max(1, Math.round(bytes / 1024 / 1024))} MB`);

interface Props { chatId: string; toolCallId: string; fallback: ReactNode }

export function ClipRunCard({ chatId, toolCallId, fallback }: Props) {
  const url = `/bff/chats/${chatId}/clip-runs/${encodeURIComponent(toolCallId)}`;
  const [run, setRun] = useState<ClipRunView | null>(null);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [uploading, setUploading] = useState<{ sent: number; total: number } | null>(null);
  const [tick, setTick] = useState(0);
  const misses = useRef(0);

  const active = !missing && !uploading && (!run || run.status === 'RUNNING');
  const hasRun = run !== null;
  useEffect(() => {
    if (!active) return;
    let alive = true;
    const timer = setTimeout(async () => {
      try {
        const res = await apiFetch(url);
        if (!alive) return;
        if (res.ok) { const data = await readJson(res); if (alive) { misses.current = 0; setActionError(''); setRun(data); } }
        else if (res.status === 404) { misses.current += 1; if (misses.current > 8) setMissing(true); }
      } catch { if (alive) setActionError('服务暂时不可用，请稍后重试'); }
      if (alive) setTick((t) => t + 1);
    }, hasRun ? 2000 : 400);
    return () => { alive = false; clearTimeout(timer); };
  }, [active, url, hasRun, tick]);

  // 对话有新进展时重新取一次状态（卡片平时只在任务进行中才轮询）
  useEffect(() => {
    const refresh = () => { apiFetch(url).then((r) => (r.ok ? readJson(r) : null)).then((d) => { if (d) setRun(d); }).catch(() => {}); };
    window.addEventListener(TASKS_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(TASKS_CHANGED_EVENT, refresh);
  }, [url]);

  const post = useCallback(async (action: string, body: unknown): Promise<ClipRunView> => {
    const res = await apiFetch(`${url}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await readJson(res);
    if (!res.ok) throw new Error(data.error || '操作失败，请重试');
    return data;
  }, [url]);

  const act = useCallback(async (action: string, body: unknown = {}) => {
    setBusy(true);
    setActionError('');
    try { setRun(await post(action, body)); } catch (err) { setActionError((err as Error).message); }
    setBusy(false);
  }, [post]);

  // 录像很大：切成小片一片一片传，传断了可以接着传
  const upload = useCallback(async (file: File) => {
    setActionError('');
    try {
      const started = await post('upload/start', { name: file.name, size: file.size });
      const { partSize, partCount, received } = started.upload!;
      const have = new Set(received);
      setUploading({ sent: have.size, total: partCount });
      for (let i = 0; i < partCount; i += 1) {
        if (have.has(i)) continue;
        const blob = file.slice(i * partSize, Math.min(file.size, (i + 1) * partSize));
        let ok = false;
        // 上传不花钱，单片失败自动重试几次
        for (let attempt = 0; attempt < 4 && !ok; attempt += 1) {
          try {
            const res = await apiFetch(`${url}/upload/parts/${i}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: blob });
            if (res.status === 401 || res.status === 404 || res.status === 409) throw Object.assign(new Error((await readJson(res).catch(() => ({}))).error || '上传被拒绝'), { fatal: true });
            ok = res.ok;
          } catch (err) { if ((err as { fatal?: boolean }).fatal) throw err; }
          if (!ok) await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
        }
        if (!ok) throw new Error('上传中断了。重新选择同一个文件可以接着传。');
        have.add(i);
        setUploading({ sent: have.size, total: partCount });
      }
      setRun(await post('upload/finish', {}));
    } catch (err) {
      setActionError((err as Error).message);
      apiFetch(url).then((r) => (r.ok ? readJson(r) : null)).then((d) => d && setRun(d)).catch(() => {});
    }
    setUploading(null);
  }, [post, url]);

  if (missing) return <>{fallback}</>;
  if (!run && actionError) return <p role="alert">{actionError}</p>;
  if (!run) return <RunCardShell feature="live" />;
  return <ClipRunCardView run={run} busy={busy} actionError={actionError} uploading={uploading} upload={upload} act={act} />;
}

function clipHeadline(run: ClipRunView, count: number) {
  switch (run.status) {
    case 'WAITING_UPLOAD': return '上传直播录像，开始挑选精彩片段';
    case 'WAITING_CONFIRM': return '录像已上传，确认后开始识别';
    case 'WAITING_REVIEW': return <>已挑出 <strong>{run.candidates.length}</strong> 个片段，选好就能开始剪辑</>;
    case 'COMPLETED': return <>成功剪出 <strong>{count}</strong> 条短视频</>;
    case 'PARTIAL': return <>已剪出 <strong>{count}</strong> 条短视频，可以继续剪辑</>;
    case 'FAILED':
    case 'INTERRUPTED': return '直播切片中断，可以继续';
    case 'CANCELED': return '直播切片任务已取消';
    case 'RUNNING':
      if (run.stage === 'RENDER') return <>正在剪辑 <strong>{run.progress.clipsTotal || run.clips.length}</strong> 条短视频</>;
      if (run.stage === 'FIND') return '正在挑选精彩片段…';
      return '正在识别直播讲解…';
  }
}

export function ClipRunCardView({ run, busy = false, actionError, uploading, upload, act, posters }: {
  run: ClipRunView;
  busy?: boolean;
  actionError?: string;
  uploading?: { sent: number; total: number } | null;
  upload: (file: File) => void;
  act: (action: string, body?: unknown) => void;
  posters?: Record<number, string>;
}) {
  const stepIndex = STEPS.findIndex((s) => s.stages.includes(run.stage));
  const finished = run.status === 'COMPLETED';
  const running = run.status === 'RUNNING';
  const p = run.progress;
  const done = run.clips.filter((clip) => clip.url || posters?.[clip.id]);

  const activity = uploading ? `正在上传，请不要关闭页面（${Math.round((uploading.sent / uploading.total) * 100)}%）`
    : running && (run.stage === 'FIND' ? `已检查 ${p.windowsDone} / ${p.windowsTotal} 段讲解`
      : run.stage === 'RENDER' ? '每条短视频大约需要几十秒'
      : `已识别 ${p.chunksDone} / ${p.chunksTotal} 段讲解，可以稍后回来查看。`);

  return (
    <RunCardShell feature="live" name={run.candidates.find((candidate) => candidate.product)?.product || '直播录像'}
      filename={run.source?.name ?? run.upload?.name} updatedAt={run.updatedAt} thumbnail={Object.values(posters ?? {})[0]}
      status={uploading ? { text: '上传中', tone: 'working' } : runStatuses.live[run.status]}
      headline={uploading ? '正在上传直播录像' : clipHeadline(run, done.length)}
      success={finished ? `成功剪出 ${done.length} 条短视频` : undefined}
      summary={running && run.stage === 'RENDER' && <span>已出 {done.length} 条</span>}
      progress={<RunCardSteps labels={STEPS.map((step) => step.label)} current={stepIndex} finished={finished}
        failed={run.status === 'FAILED' || run.status === 'INTERRUPTED'} canceled={run.status === 'CANCELED'} activity={activity} />}
      demo={run.mock && '演示模式：没有调用语音识别和大模型，字幕和挑出的片段是编的，只有裁剪是真实的。'}>

      {run.status === 'WAITING_UPLOAD' && (
        <div className={base.section}>
          {uploading ? (
            <progress className={styles.bar} value={uploading.sent} max={uploading.total} aria-label="上传进度" />
          ) : (
            <>
              <h4 className={base.decision}>选择要剪辑的直播录像</h4>
              <p className={base.lead}>上传一段直播录像（mp4、mov 等，最长 6 小时）。文件较大时需要一些时间，中途断了重新选同一个文件可以接着传。</p>
              {run.upload && run.upload.received.length > 0 && <p className={base.note}>上次传到 {Math.round((run.upload.received.length / run.upload.partCount) * 100)}%（{run.upload.name}），重新选择这个文件可以接着传。</p>}
              <label className={`${buttons.primary} ${styles.pick}`}>
                选择录像文件
                <input type="file" accept="video/*,.mkv,.flv,.ts" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload(f); }} />
              </label>
            </>
          )}
        </div>
      )}

      {run.status === 'WAITING_CONFIRM' && run.source && (
        <div className={base.section}>
          <h4 className={base.decision}>确认开始识别录像</h4>
          <p className={base.lead}>录像已上传：时长 {clock(run.source.durationSec)}，{run.source.width}×{run.source.height}{run.upload && `，${sizeText(run.upload.size)}`}。</p>
          <p className={styles.hint}>接下来会识别全部讲解内容并挑选片段。{run.criteria && `你的要求：${run.criteria}`}</p>
          <Keywords key={run.id} initial={run.keywords ?? []} disabled={busy} onConfirm={(keywords) => act('confirm', { keywords })} onCancel={() => act('cancel')} />
        </div>
      )}

      {run.status === 'WAITING_REVIEW' && <Review run={run} busy={busy} onRender={(ids) => act('render', { ids })} />}

      {run.clips.length > 0 && run.status !== 'WAITING_REVIEW' && (
        <div className={base.section}>
          <div className={`${base.grid} ${styles.clips}`} aria-label="切片结果">
            {run.clips.map((clip) => {
              const poster = posters?.[clip.id];
              const generating = running && (clip.state === 'pending' || clip.state === 'rendering');
              return (
                <figure key={clip.id} className={base.cell}>
                  <div className={`${base.frame} ${styles.frame}`} tabIndex={clip.url ? undefined : 0}>
                    {clip.url ? <video src={`${clip.url}#t=0.1`} poster={poster} controls playsInline preload="metadata" aria-label={clip.title} />
                      : poster ? <img src={poster} alt={clip.title} />
                      : <RunCardPlaceholder animated={generating}>{generating && clip.state === 'rendering' ? '生成中' : clip.state === 'failed' ? '没有生成' : '排队中'}</RunCardPlaceholder>}
                    <div className={`${base.caption} ${styles.caption}`}>
                      <span className={base.cellTitle}>{clip.title}</span>
                      <small className="version-label">{clip.versionLabel}</small>
                      <span>{clock(clip.start)} – {clock(clip.end)}</span>
                    </div>
                    {(clip.url || poster) && (
                      <div className={base.actions}>
                        {clip.url
                          ? <a href={`${clip.url}?download=1`} download aria-label="下载" title="下载"><RunCardActionIcon action="download" /></a>
                          : <button type="button" disabled aria-label="下载" title="下载"><RunCardActionIcon action="download" /></button>}
                      </div>
                    )}
                  </div>
                </figure>
              );
            })}
          </div>
        </div>
      )}

      {run.source?.removed && <p className={styles.hint}>录像原文件已经清理。剪好的短片可以继续下载，但不能再调整时间或重新剪辑。</p>}
      {run.source?.expiresAt && ['WAITING_REVIEW', 'COMPLETED', 'PARTIAL', 'WAITING_CONFIRM'].includes(run.status) && (
        <p className={styles.hint}>录像原文件会保留到 {formatDay(run.source.expiresAt)}，之后自动清理；剪好的短片不受影响。</p>
      )}

      {run.error && <p className={base.errorBox} role="alert">{run.error.message}</p>}
      {actionError && <p className={base.errorBox} role="alert">{actionError}</p>}

      <div className={base.footer}>
        {['FAILED', 'INTERRUPTED', 'PARTIAL'].includes(run.status) && run.source && (
          <button type="button" className={buttons.primary} disabled={busy} onClick={() => act('resume')}>{run.hasUncertain ? '继续（有请求结果不明，重试可能再次计费）' : '继续（只补做没完成的部分）'}</button>
        )}
        {finished && done.length > 0 && <span className={styles.hint}>也可以在「资产」里查看。</span>}
      </div>
    </RunCardShell>
  );
}

function Review({ run, busy, onRender }: { run: ClipRunView; busy: boolean; onRender: (ids: number[]) => void }) {
  const [picked, setPicked] = useState<Set<number>>(() => new Set(run.candidates.filter((c) => c.selected).map((c) => c.id)));
  const toggle = (id: number) => setPicked((s) => { const next = new Set(s); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  return (
    <div className={base.section}>
      <h4 className={base.decision}>选择要剪成短视频的片段</h4>
      <p className={base.lead}>挑出了 {run.candidates.length} 个片段。勾选想要的，再生成竖版带字幕的短视频。</p>
      <ul className={styles.candidates}>
        {run.candidates.map((c) => (
          <li key={c.id}>
            <label>
              <input type="checkbox" checked={picked.has(c.id)} onChange={() => toggle(c.id)} />
              <span className={styles.check} aria-hidden="true" />
              <span className={styles.body}>
                <span className={styles.head}><strong>{c.title}</strong><span className={base.tag}>{c.kind}</span>{c.product && <span className={styles.time}>{c.product}</span>}</span>
                <span className={styles.time}>{clock(c.start)} – {clock(c.end)}（{Math.round(c.end - c.start)} 秒）· 推荐分 {c.score}</span>
                {c.reason && <span className={styles.reason}>{c.reason}</span>}
              </span>
            </label>
          </li>
        ))}
      </ul>
      <div className={base.footer}>
        <button type="button" className={buttons.primary} disabled={busy || picked.size === 0} onClick={() => onRender([...picked])}>生成选中的 {picked.size} 条短视频</button>
        <span className={base.cost}>剪辑在服务器上完成，不消耗模型额度</span>
      </div>
    </div>
  );
}

/** 确认开始识别前，让用户补充或修改直播里的品牌名、商品名（作为语音识别的热词）。 */
function Keywords({ initial, disabled, onConfirm, onCancel }: { initial: string[]; disabled: boolean; onConfirm: (keywords: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState(initial.join('，'));
  return (
    <>
      <label className={styles.keywords}>
        <span>直播里的品牌名、商品名（选填）</span>
        <input value={value} maxLength={300} placeholder="例如：韩束，金刚侠面膜，377 美白面膜" disabled={disabled} onChange={(e) => setValue(e.target.value)} />
        <small>用逗号分隔。填了能让字幕里的品牌名、商品名少出错别字。</small>
      </label>
      <div className={base.footer}>
        <button type="button" className={buttons.primary} disabled={disabled} onClick={() => onConfirm(value)}>开始识别并挑选片段</button>
        <span className={base.cost}>会按录像时长消耗语音识别和大模型的额度</span>
        <button type="button" className={base.ghost} disabled={disabled} onClick={onCancel}>取消</button>
      </div>
    </>
  );
}
