import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { RunFeatureIcon, RunStatusPill, RunTag, runStatuses, type RunCardStatus } from '../components/RunCardIdentity';
import { brand } from '../config/brand';
import type { FeatureKey } from '../config/features';
import { apiFetch, readJson } from '../lib/api';
import { featureTitle, type ChatSummary, type ChatTaskSummary } from '../lib/chat';
import styles from './ChatPage.module.css';

interface AssetTask extends Pick<ChatTaskSummary, 'type' | 'status' | 'createdAt'> {
  chatId: string | null;
  images: Array<{ thumbUrl: string }>;
  sources: Array<{ thumbUrl: string }>;
}

const runFeature = { tool: 'material', 'product-detail': 'detail', 'product-video': 'video', 'live-clip': 'live' } as const;
const statuses: Record<(typeof runFeature)[FeatureKey | 'tool'], Record<string, RunCardStatus>> = { ...runStatuses, material: {
  draft: {text:'待确认',tone:'warn'}, running:{text:'处理中',tone:'working'}, succeeded:{text:'已完成',tone:'ready'},
  failed:{text:'处理失败',tone:'error'}, interrupted:{text:'已中断',tone:'warn'}, uncertain:{text:'结果不明',tone:'warn'},
} };

export async function fetchRecentTasks(): Promise<Map<string, ChatTaskSummary>> {
  const res = await apiFetch('/bff/assets');
  if (!res.ok) return new Map();
  const { groups }: { groups: AssetTask[] } = await readJson(res);
  const tasks = new Map<string, ChatTaskSummary>();
  // 资产接口按创建时间倒序，同一会话取最新的任务。
  for (const { chatId, type, status, createdAt, images, sources } of groups) {
    if (chatId && !tasks.has(chatId)) tasks.set(chatId, { type, status, createdAt, thumbUrl: images?.[0]?.thumbUrl || sources?.[0]?.thumbUrl });
  }
  return tasks;
}

const day = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric' });

function relativeTime(updatedAt: number) {
  const minutes = Math.floor((Date.now() - updatedAt) / 60_000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} 小时前`;
  return day.format(updatedAt);
}

function ChatThumbnail({ task }: { task?: ChatTaskSummary }) {
  const [failedUrl, setFailedUrl] = useState<string>();
  return (
    <div className={styles.recentThumb} aria-hidden="true">
      {task?.thumbUrl && task.thumbUrl !== failedUrl
        ? <img className={styles.recentImage} src={task.thumbUrl} alt="" loading="lazy" onError={() => setFailedUrl(task.thumbUrl)} />
        : task ? <RunFeatureIcon feature={Object.hasOwn(runFeature, task.type) ? runFeature[task.type] : 'material'} size={32} /> : <img className={styles.recentLogo} src={brand.logo} alt="" />}
    </div>
  );
}

export function RecentChats({ chats, tasks, feature, heading = '最近的会话' }: {
  chats: ChatSummary[];
  tasks: Map<string, ChatTaskSummary>;
  feature?: FeatureKey;
  heading?: string;
}) {
  const headingId = useId();
  const recent = chats.map(chat => {
    const asset = tasks.get(chat.id);
    const fallback = chat.taskFallback;
    const task = fallback && (!asset || fallback.createdAt > asset.createdAt) ? fallback : asset;
    return { ...chat, task };
  }).filter(chat => !feature || chat.task?.type === feature).slice(0, 8);
  if (recent.length === 0) return null;
  return (
    <section className={styles.recent} aria-labelledby={headingId}>
      <h2 id={headingId}>{heading}</h2>
      <ul className={styles.recentGrid}>
        {recent.map(({ id, title, updatedAt, task }) => {
          const status = task && statuses[runFeature[task.type]]?.[task.status];
          return (
            <li key={id}>
              <Link className={styles.recentCard} to={`/create/${id}`}>
                <ChatThumbnail task={task} />
                <div className={styles.recentContent}>
                  <h3>{title || '未命名会话'}</h3>
                  {task && (
                    <div className={styles.recentBadges}>
                      <RunTag brand>{task.type === 'tool' ? '素材工具' : featureTitle(task.type) ?? '任务'}</RunTag>
                      {status && <RunStatusPill status={status} />}
                    </div>
                  )}
                  <time dateTime={new Date(updatedAt).toISOString()}>{relativeTime(updatedAt)}</time>
                </div>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
