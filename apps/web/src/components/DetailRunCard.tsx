import { downloadUrl } from '../lib/download';
import {ApplyButton} from '../pages/shop/common';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { TASKS_CHANGED_EVENT, apiFetch, readJson } from '../lib/api';
import { RunCardActionIcon, RunCardPlaceholder, RunCardShell, RunCardSteps } from './RunCardShell';
import { runStatuses } from './RunCardIdentity';
import base from './RunCardShell.module.css';
import buttons from '../styles/buttons.module.css';
import styles from './DetailRunCard.module.css';

// 与 BFF 的 detail/view.ts 对应
type Status = 'RUNNING' | 'WAITING_INPUT' | 'WAITING_PROMPTS' | 'COMPLETED' | 'PARTIAL' | 'FAILED' | 'INTERRUPTED' | 'CANCELED';
type Stage = 'PLAN' | 'INPUT' | 'ART_DIRECTION' | 'PROMPTS' | 'GENERATE' | 'IMAGE_REVIEW' | 'SET_REVIEW' | 'DONE';
interface Issue { kind: string; message: string; severity: 'warning' | 'error' }
interface ImageView {
  state: 'pending' | 'generating' | 'generated' | 'checked' | 'uncertain' | 'rejected';
  url: string | null;
  error: { code: string; message: string } | null;
  review: { passed: boolean; issues: Issue[] } | null;
}
interface PageView { kind: 'HERO' | 'DETAIL'; title: string; copy: string[]; prompt?: string; thumbnail?: string }
export interface DetailRunView {
  versionLabel?: string;
  id: string; status: Status; stage: Stage; mock: boolean; productName: string; facts: string[]; concept: string;
  questions: Array<{ field: string; question: string; suggestions: string[] }>;
  pages: PageView[]; images: ImageView[];
  setReview: { passed: boolean; issues: Array<{ pages: number[]; message: string }> } | null;
  proposals: Array<{ id: string; page: number; title: string; currentCopy: string[]; copy: string[] | null; promptChanged: boolean }>;
  longImageUrl: string | null;
  updatedAt?: string;
  error: { code: string; message: string } | null;
}

const STEPS: Array<{ label: string; stages: Stage[] }> = [
  { label: '规划', stages: ['PLAN', 'INPUT'] },
  { label: '分镜', stages: ['ART_DIRECTION'] },
  { label: '确认', stages: ['PROMPTS'] },
  { label: '出图', stages: ['GENERATE'] },
  { label: '质检', stages: ['IMAGE_REVIEW', 'SET_REVIEW', 'DONE'] },
];
const RUNNING_TEXT: Record<Stage, string> = {
  PLAN: '正在看商品图，规划每一屏讲什么…', INPUT: '', ART_DIRECTION: '正在设计每一屏的画面和文字…', PROMPTS: '',
  GENERATE: '正在出图，先出首图，再出详情图…', IMAGE_REVIEW: '正在逐张检查商品是否变形、文字是否正确…', SET_REVIEW: '正在检查整套图的风格是否统一…', DONE: '',
};

interface Props {
  chatId: string;
  toolCallId: string;
  /** 找不到对应任务时显示的内容（这个功能上线之前的旧会话） */
  fallback: ReactNode;
}

export function DetailRunCard({ chatId, toolCallId, fallback }: Props) {
  const base = `/bff/chats/${chatId}/detail-runs/${encodeURIComponent(toolCallId)}`;
  const [run, setRun] = useState<DetailRunView | null>(null);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const misses = useRef(0);

  // 任务在后台推进，卡片定时来取最新状态；停在等用户或已结束时不再轮询
  const [tick, setTick] = useState(0);
  const active = !missing && (!run || run.status === 'RUNNING');
  const hasRun = run !== null;
  useEffect(() => {
    if (!active) return;
    let alive = true;
    const timer = setTimeout(async () => {
      try {
        const res = await apiFetch(base);
        if (!alive) return;
        if (res.ok) { const data = await readJson(res); if (alive) { misses.current = 0; setActionError(''); setRun(data); } }
        else if (res.status === 404) {
          // 任务是在 Agent 调用工具时创建的，刚开始可能还没建好，多等几次
          misses.current += 1;
          if (misses.current > 8) setMissing(true);
        }
      } catch { if (alive) setActionError('服务暂时不可用，请稍后重试'); }
      if (alive) setTick((t) => t + 1);
    }, hasRun ? 1500 : 400);
    return () => { alive = false; clearTimeout(timer); };
  }, [active, base, hasRun, tick]);

  // 对话有新进展时重新取一次状态（卡片平时只在任务进行中才轮询）
  useEffect(() => {
    const refresh = () => { apiFetch(base).then((r) => (r.ok ? readJson(r) : null)).then((d) => { if (d) setRun(d); }).catch(() => {}); };
    window.addEventListener(TASKS_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(TASKS_CHANGED_EVENT, refresh);
  }, [base]);

  const act = useCallback(async (action: string, body: unknown) => {
    setBusy(true);
    setActionError('');
    try {
      const res = await apiFetch(`${base}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await readJson(res);
      if (res.ok) setRun(data); else setActionError(data.error || '操作失败，请重试');
    } catch (e) { setActionError(e instanceof Error ? e.message : '网络出错，请重试'); }
    setBusy(false);
  }, [base]);

  if (missing) return <>{fallback}</>;
  if (!run && actionError) return <p role="alert">{actionError}</p>;
  if (!run) return <RunCardShell feature="detail" />;
  return <DetailRunCardView run={run} busy={busy} actionError={actionError} act={act} sourceImage={`${base}/sources/0/thumb`} />;
}

function detailHeadline(run: DetailRunView, generated: number) {
  const total = <strong>{run.pages.length || run.images.length}</strong>;
  switch (run.status) {
    case 'WAITING_INPUT': return '还差一点信息';
    case 'WAITING_PROMPTS': return <>已规划 {total} 张详情图，确认后开始出图</>;
    case 'COMPLETED': return <>成功生成 <strong>{generated}</strong> 张详情图</>;
    case 'PARTIAL': return <>已生成 <strong>{generated}</strong> 张详情图，可以继续补齐</>;
    case 'FAILED':
    case 'INTERRUPTED': return '出图中断，可以继续';
    case 'CANCELED': return '详情图任务已取消';
    case 'RUNNING':
      if (run.stage === 'GENERATE') return <>正在生成 {total} 张详情图</>;
      if (run.stage === 'IMAGE_REVIEW' || run.stage === 'SET_REVIEW') return <>正在质检 <strong>{generated}</strong> 张详情图</>;
      if (run.stage === 'ART_DIRECTION') return '正在设计详情图分镜…';
      return '正在规划详情图…';
  }
}

export function DetailRunCardView({ run, busy = false, actionError, act, sourceImage }: {
  run: DetailRunView;
  busy?: boolean;
  actionError?: string;
  act: (action: string, body: unknown) => void;
  sourceImage?: string;
}) {
  const stepIndex = STEPS.findIndex((s) => s.stages.includes(run.stage));
  const finished = run.status === 'COMPLETED' || run.status === 'PARTIAL';
  const running = run.status === 'RUNNING';
  const failed = run.status === 'FAILED' || run.status === 'INTERRUPTED';
  const generated = run.images.filter((image) => image.url).length;
  const attention = run.images.filter(needsAttention).length;
  const allPassed = run.images.length > 0 && run.images.every((image) => image.url && image.review?.passed);
  const longImage = finished ? run.longImageUrl : null;
  const [retryIndex, setRetryIndex] = useState<number | null>(null);
  const retryCostId = useId();
  const retryTrigger = useRef<HTMLButtonElement | null>(null);

  return (
    <RunCardShell feature="detail" name={run.productName} thumbnail={sourceImage} updatedAt={run.updatedAt}
      status={runStatuses.detail[run.status]} headline={detailHeadline(run, generated)}
      success={run.status === 'COMPLETED' ? `成功生成 ${generated} 张详情图` : undefined}
      summary={<>
        {running && run.images.length > 0 && <span>已出 {generated} 张</span>}
        {attention > 0 ? <span className={base.warning}>{attention} 张需留意</span>
          : finished && allPassed && <span>{run.images.length} 张全部通过质检</span>}
      </>}
      progress={<RunCardSteps labels={STEPS.map((step) => step.label)} current={stepIndex} finished={finished}
        failed={failed} canceled={run.status === 'CANCELED'} activity={running && RUNNING_TEXT[run.stage]} />}
      demo={run.mock && '演示模式：还没有接入真实的生成模型，下面的规划和图片都是占位内容，用来演示流程。'}>
      {run.versionLabel && <small className="version-label">{run.versionLabel}</small>}

      {run.status === 'COMPLETED' && <ApplyButton taskId={run.id}/>}
      {run.status === 'WAITING_INPUT' && <Questions run={run} busy={busy} onSubmit={(answers) => act('answer', { answers })} />}
      {run.status === 'WAITING_PROMPTS' && <PromptReview run={run} busy={busy} onApprove={(pages) => act('approve', { pages })} onCancel={() => act('cancel', {})} />}

      {run.proposals.length > 0 && (
        <div className={`${base.section} ${styles.proposals}`}>
          <h4 className={base.decision}>助手建议的修改</h4>
          {run.proposals.map((p) => (
            <div key={p.id} className={styles.proposal}>
              <p className={styles.proposalHead}>第 {p.page + 1} 张：{p.title}</p>
              {p.copy && (
                <div className={styles.diff}>
                  <div><span>现在的文字</span>{p.currentCopy.length > 0 ? p.currentCopy.map((t, i) => <p key={i}>{t}</p>) : <p>（无）</p>}</div>
                  <div><span>改成</span>{p.copy.map((t, i) => <p key={i}>{t}</p>)}</div>
                </div>
              )}
              {p.promptChanged && <p className={styles.proposalNote}>{p.copy ? '同时会调整画面描述。' : '会调整这一张的画面描述，文字不变。'}</p>}
              <div className={base.footer}>
                <button type="button" className={buttons.primary} disabled={busy || run.status === 'RUNNING'} onClick={() => act('proposal', { id: p.id, accept: true })}>确认并重新生成这一张</button>
                <span className={base.cost}>会消耗<strong>一次</strong>出图额度</span>
                <button type="button" className={base.ghost} disabled={busy} onClick={() => act('proposal', { id: p.id, accept: false })}>不改了</button>
              </div>
            </div>
          ))}
        </div>
      )}

      {(run.images.length > 0 || longImage) && (
        <div className={base.section}>
          <div className={longImage ? styles.deliverables : undefined}>
            {longImage && <>
              <div className={styles.phone}>
                <div className={styles.longPreview} tabIndex={0} role="region" aria-label="手机预览">
                  <img src={longImage} alt="详情长图预览" loading="lazy" />
                </div>
              </div>
              <div className={styles.longDownload}><a className={buttons.primary} href={downloadUrl(longImage)} download>下载详情长图</a></div>
            </>}
            {run.images.length > 0 && (
              <div className={`${base.grid} ${styles.grid}${longImage ? ` ${styles.deliveryGrid}` : ''}`} aria-label="单张详情图">
                {run.images.map((image, i) => (
                  <ImageCell key={i} index={i} image={image} page={run.pages[i]} busy={busy} running={running}
                    onRetry={(trigger) => {
                      if (image.state === 'rejected') {
                        act('resume', { retry: [i] });
                        return;
                      }
                      retryTrigger.current = trigger;
                      setRetryIndex(i);
                    }} />
                ))}
              </div>
            )}
          </div>
          {retryIndex !== null && !running && (
            <div className={base.section}>
              <h4 className={base.decision}>重新生成第 {retryIndex + 1} 张图？</h4>
              <div className={base.footer}>
                <button autoFocus type="button" className={buttons.primary} disabled={busy} aria-describedby={retryCostId} onClick={() => {
                  act('resume', { retry: [retryIndex] });
                  setRetryIndex(null);
                }}>确认并重新生成这一张</button>
                <span id={retryCostId} className={base.cost}>{run.images[retryIndex]?.state === 'uncertain' ? '可能再次计费' : '会再次计费'}</span>
                <button type="button" className={base.ghost} onClick={() => {
                  setRetryIndex(null);
                  retryTrigger.current?.focus();
                }}>取消</button>
              </div>
            </div>
          )}
        </div>
      )}

      {run.setReview && run.setReview.issues.length > 0 && (
        <div className={styles.setReview}>
          <strong>整套检查发现的问题</strong>
          <ul>{run.setReview.issues.map((issue, i) => <li key={i}>{issue.pages.length > 0 && `第 ${issue.pages.map((p) => p + 1).join('、')} 张：`}{issue.message}</li>)}</ul>
        </div>
      )}
      {finished && run.images.some((image) => image.url && !image.review) && <p className={base.note}>有图片没有完成质检，请自己检查一遍商品和文字是否正确。</p>}

      {run.error && <p className={base.errorBox} role="alert">{run.error.message}</p>}
      {actionError && <p className={base.errorBox} role="alert">{actionError}</p>}

      <div className={base.footer}>
        {(run.status === 'FAILED' || run.status === 'INTERRUPTED') && <button type="button" className={buttons.primary} disabled={busy} onClick={() => act('resume', { retry: [] })}>继续</button>}
        {run.status === 'PARTIAL' && run.images.some((image) => image.state === 'uncertain' || image.state === 'rejected') && (
          <button type="button" className={base.ghost} disabled={busy} onClick={() => act('resume', { retry: [] })}>查询并补齐未完成的图（不会重复计费）</button>
        )}
        {run.status === 'RUNNING' && <button type="button" className={base.ghost} disabled={busy} onClick={() => act('cancel', {})}>取消</button>}
      </div>
    </RunCardShell>
  );
}

function Questions({ run, busy, onSubmit }: { run: DetailRunView; busy: boolean; onSubmit: (answers: Record<string, string>) => void }) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  return (
    <div className={base.section}>
      <h4 className={base.decision}>需要补充商品信息</h4>
      <p className={base.lead}>补充下面的信息，详情图会更准确。不清楚的可以留空。</p>
      {run.questions.map((q) => (
        <div key={q.field} className={styles.question}>
          <label htmlFor={`${run.id}-${q.field}`}>{q.question}</label>
          <div className={base.chips}>
            {q.suggestions.map((s) => (
              <button key={s} type="button" aria-pressed={answers[q.field] === s} className={answers[q.field] === s ? base.chipOn : base.chip} onClick={() => setAnswers((a) => ({ ...a, [q.field]: s }))}>{s}</button>
            ))}
          </div>
          <input id={`${run.id}-${q.field}`} value={answers[q.field] ?? ''} maxLength={300} placeholder="也可以自己填写" onChange={(e) => setAnswers((a) => ({ ...a, [q.field]: e.target.value }))} />
        </div>
      ))}
      <div className={base.footer}>
        <button type="button" className={buttons.primary} disabled={busy} onClick={() => onSubmit(answers)}>提交并继续</button>
        <button type="button" className={base.ghost} disabled={busy} onClick={() => onSubmit({})}>按现有信息继续</button>
      </div>
    </div>
  );
}

function PromptReview({ run, busy, onApprove, onCancel }: { run: DetailRunView; busy: boolean; onApprove: (pages: Array<{ prompt: string; copy: string[] }>) => void; onCancel: () => void }) {
  const [pages, setPages] = useState(() => run.pages.map((p) => ({ prompt: p.prompt ?? '', copy: p.copy.join('\n') })));
  const update = (i: number, patch: Partial<{ prompt: string; copy: string }>) => setPages((list) => list.map((p, k) => (k === i ? { ...p, ...patch } : p)));
  return (
    <div className={base.section}>
      <h4 className={base.decision}>确认分镜与图上文字</h4>
      <p className={base.lead}>请检查每张图上的文字，确认后才会开始出图。</p>
      {run.concept && <p className={styles.concept}>整体风格：{run.concept}</p>}
      <ol className={styles.pages}>
        {run.pages.map((page, i) => (
          <li key={i}>
            {page.thumbnail ? <img className={styles.pageThumb} src={page.thumbnail} alt="" />
              : <span className={styles.pageThumb} aria-hidden="true">{i + 1}</span>}
            <div className={styles.pageEdit}>
              <div className={styles.pageHead}>{page.title}{page.kind === 'HERO' && <span className={base.tag}>首图</span>}</div>
              <label className={styles.fieldLabel} htmlFor={`${run.id}-copy-${i}`}>图上的文字（一行一条）</label>
              <textarea id={`${run.id}-copy-${i}`} rows={Math.min(6, Math.max(2, pages[i].copy.split('\n').length))} value={pages[i].copy} onChange={(e) => update(i, { copy: e.target.value })} />
              <details>
                <summary>画面描述</summary>
                <textarea aria-label={`第 ${i + 1} 张的画面描述`} rows={5} value={pages[i].prompt} onChange={(e) => update(i, { prompt: e.target.value })} />
              </details>
            </div>
          </li>
        ))}
      </ol>
      <div className={base.footer}>
        <button type="button" className={buttons.primary} disabled={busy} onClick={() => onApprove(pages.map((p) => ({ prompt: p.prompt, copy: p.copy.split('\n').map((s) => s.trim()).filter(Boolean) })))}>
          确认并生成 {run.pages.length} 张图
        </button>
        <span className={base.cost}>确认后开始出图，会消耗生成额度</span>
        <button type="button" className={base.ghost} disabled={busy} onClick={onCancel}>取消</button>
      </div>
    </div>
  );
}

function needsAttention(image: ImageView) {
  return Boolean(image.error || (image.review && (!image.review.passed || image.review.issues.length > 0)));
}

function ImageCell({ index, image, page, busy, running, onRetry }: {
  index: number;
  image: ImageView;
  page?: PageView;
  busy: boolean;
  running: boolean;
  onRetry: (trigger: HTMLButtonElement) => void;
}) {
  const attention = needsAttention(image);
  const generating = running && (image.state === 'generating' || image.state === 'pending');
  // 结果不明或已有结果时，先确认计费提示，再提交原来的单张重试请求。
  let retry: string | null = null;
  if (image.state === 'uncertain') retry = '重新生成（可能再次计费）';
  else if (image.state === 'rejected') retry = '重试';
  else if (image.url && (image.state === 'checked' || image.state === 'generated')) retry = '重新生成这一张（会再次计费）';
  return (
    <figure className={base.cell}>
      <div className={`${base.frame} ${styles.thumb}`} tabIndex={!image.url && attention ? 0 : undefined}>
        {image.url
          ? <a className={styles.imageLink} href={image.url} target="_blank" rel="noreferrer"><img src={image.url} alt={`第 ${index + 1} 张：${page?.title ?? ''}`} loading="lazy" /></a>
          : <RunCardPlaceholder animated={generating}>{generating && image.state === 'generating' ? '生成中…' : image.state === 'pending' ? '排队中' : '未生成'}</RunCardPlaceholder>}
        {image.url && image.state === 'generating' && <span className={styles.overlay}>重新生成中…</span>}
        {attention && <span className={styles.attention}>需留意</span>}
        <div className={base.caption}>
          <span>{index + 1}. {page?.title}</span>
          {image.review && image.review.issues.length > 0 && <ul className={styles.issues}>{image.review.issues.map((issue, i) => <li key={i}>{issue.message}</li>)}</ul>}
          {image.review && !image.review.passed && image.review.issues.length === 0 && <span>这张图未通过质检</span>}
          {image.error && <span>{image.error.message}</span>}
        </div>
        {(image.url || (retry && !running)) && (
          <div className={base.actions}>
            {retry && !running && <button type="button" aria-label={retry} disabled={busy} onClick={(event) => onRetry(event.currentTarget)}>{image.state === 'rejected' ? retry : '重新生成'}</button>}
            {image.url && <>
              <a href={image.url} target="_blank" rel="noreferrer" aria-label="放大" title="放大"><RunCardActionIcon action="expand" /></a>
              <a href={downloadUrl(image.url)} download aria-label="下载" title="下载"><RunCardActionIcon action="download" /></a>
            </>}
          </div>
        )}
      </div>
    </figure>
  );
}
