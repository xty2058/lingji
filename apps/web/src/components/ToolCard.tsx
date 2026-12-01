import { lazy, Suspense } from 'react';
const MaterialCard = lazy(() => import('../pages/tools/Workspace').then(m => ({default: m.ToolRunCard})));
import { DetailRunCard } from './DetailRunCard';
import { VideoRunCard } from './VideoRunCard';
import { ClipRunCard } from './ClipRunCard';
import { RunCardShell } from './RunCardShell';
import styles from './ToolCard.module.css';

// 三个业务工具在界面上的名称和字段说明
const TOOLS: Record<string, { title: string; noun: string }> = {
  create_product_video: { title: '商品成片', noun: '视频' },
  create_product_detail: { title: '智能商详', noun: '详情图' },
  create_live_clips: { title: '直播切片', noun: '切片' },
};
const FIELDS: Record<string, string> = {
  product: '商品', imageSource: '素材', sellingPoints: '卖点', requirements: '要求', ratio: '比例', source: '直播素材', criteria: '高光标准',
};

export interface ToolPartView {
  toolName: string;
  state: string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
  chatId?: string;
  toolCallId?: string;
}

// 查看和修改任务的工具：结果体现在任务卡片上，对话里只留一行说明
const QUIET: Record<string, { working: string; done: string }> = {
  get_task_detail: { working: '正在查看任务内容…', done: '已查看任务内容' },
  request_detail_edit: { working: '正在整理修改…', done: '修改已放到任务卡片上，等你确认' },
  adjust_live_clip: { working: '正在调整片段…', done: '片段已调整，见任务卡片' },
};

export function ToolCard({ part }: { part: ToolPartView }) {
  if (part.toolName === 'use_material_tool') {
    const output = part.output as {runId?: string; error?: string} | undefined;
    return output?.runId ? <Suspense fallback={<RunCardShell feature="material" />}><MaterialCard id={output.runId} chatId={part.chatId} /></Suspense>
      : (output?.error || part.errorText) ? <p className={styles.error} role="alert">{output?.error || part.errorText}</p> : <RunCardShell feature="material" />;
  }
  const quiet = QUIET[part.toolName];
  if (quiet) {
    const result = part.output as { ok?: boolean } | undefined;
    const failed = part.state === 'output-error' || (part.state === 'output-available' && result?.ok === false);
    return <p className={styles.quiet}>{failed ? '这一步没有成功' : part.state === 'output-available' ? quiet.done : quiet.working}</p>;
  }
  // 智能商详已经接入生成流程：参数齐了就显示任务卡片（进度、确认、结果都在里面）
  if (part.toolName === 'create_product_detail' && part.chatId && part.toolCallId && part.state !== 'input-streaming' && part.state !== 'output-error') {
    return <DetailRunCard chatId={part.chatId} toolCallId={part.toolCallId} fallback={<PlainToolCard part={part} />} />;
  }
  if (part.toolName === 'create_live_clips' && part.chatId && part.toolCallId && part.state !== 'input-streaming' && part.state !== 'output-error') {
    return <ClipRunCard chatId={part.chatId} toolCallId={part.toolCallId} fallback={<PlainToolCard part={part} />} />;
  }
  if (part.toolName === 'create_product_video' && part.chatId && part.toolCallId && part.state !== 'input-streaming' && part.state !== 'output-error') {
    return <VideoRunCard chatId={part.chatId} toolCallId={part.toolCallId} fallback={<PlainToolCard part={part} />} />;
  }
  return <PlainToolCard part={part} />;
}

function PlainToolCard({ part }: { part: ToolPartView }) {
  const tool = TOOLS[part.toolName] ?? { title: part.toolName, noun: '内容' };
  const output = (part.output ?? null) as { status?: string; request?: Record<string, unknown> } | null;
  const fields = Object.entries((output?.request ?? part.input ?? {}) as Record<string, unknown>).filter(([k, v]) => k in FIELDS && typeof v === 'string' && v);

  let status: { text: string; tone: 'working' | 'ready' | 'error' };
  if (part.state === 'output-error') status = { text: '整理失败', tone: 'error' };
  else if (part.state === 'output-available') status = { text: output?.status === 'awaiting_api' || output?.status === 'submitted' ? '需求已整理' : '已完成', tone: 'ready' };
  else status = { text: '正在整理需求…', tone: 'working' };

  return (
    <div className={styles.card}>
      <div className={styles.header}>
        <span className={styles.title}>{tool.title}</span>
        <span className={`${styles.status} ${styles[status.tone]}`}>{status.text}</span>
      </div>
      {fields.length > 0 && (
        <dl className={styles.fields}>
          {fields.map(([k, v]) => (
            <div key={k} className={styles.field}>
              <dt>{FIELDS[k]}</dt>
              <dd>{String(v)}</dd>
            </div>
          ))}
        </dl>
      )}
      {part.state === 'output-error' && <p className={styles.error}>{part.errorText || '出了点问题，请调整需求后重试。'}</p>}
      {output?.status === 'awaiting_api' && <p className={styles.note}>生成功能即将上线，当前还不会产出{tool.noun}。</p>}
    </div>
  );
}
