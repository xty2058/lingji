import type { ReactNode } from 'react';
import styles from './RunCardIdentity.module.css';

const FEATURE_ICONS = {
  material: 'M3 4h14v12H3z M4 14l4-5 3 3 2-2 3 4',
  detail: 'M5 2.75h10a1 1 0 0 1 1 1v12.5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V3.75a1 1 0 0 1 1-1Z M7 6h6v4H7z M7 13h6 M7 15h4',
  video: 'M3.75 4h12.5a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3.75a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z M8 7v6l5-3-5-3Z',
  live: 'M7.5 5a2.5 2.5 0 1 0-5 0 2.5 2.5 0 0 0 5 0Z M7.5 15a2.5 2.5 0 1 0-5 0 2.5 2.5 0 0 0 5 0Z M7 6.5 18 17 M7 13.5 18 3',
};

export interface RunCardStatus {
  text: string;
  tone: 'working' | 'ready' | 'warn' | 'error' | 'idle';
}

export const runStatuses = {
  detail: {
    RUNNING: { text: '进行中', tone: 'working' }, WAITING_INPUT: { text: '等你补充信息', tone: 'warn' }, WAITING_PROMPTS: { text: '等你确认', tone: 'warn' },
    COMPLETED: { text: '已完成', tone: 'ready' }, PARTIAL: { text: '部分完成', tone: 'warn' }, FAILED: { text: '已暂停', tone: 'error' },
    INTERRUPTED: { text: '已中断', tone: 'error' }, CANCELED: { text: '已取消', tone: 'idle' },
  },
  video: {
    WAITING_CONFIRM: { text: '等你确认', tone: 'warn' }, RUNNING: { text: '生成中', tone: 'working' }, COMPLETED: { text: '已完成', tone: 'ready' },
    FAILED: { text: '未生成', tone: 'error' }, INTERRUPTED: { text: '已暂停', tone: 'error' }, CANCELED: { text: '已取消', tone: 'idle' },
  },
  live: {
    WAITING_UPLOAD: { text: '等你上传录像', tone: 'warn' }, WAITING_CONFIRM: { text: '等你确认', tone: 'warn' }, RUNNING: { text: '处理中', tone: 'working' },
    WAITING_REVIEW: { text: '等你选片', tone: 'warn' }, COMPLETED: { text: '已完成', tone: 'ready' }, PARTIAL: { text: '部分完成', tone: 'warn' },
    FAILED: { text: '已暂停', tone: 'error' }, INTERRUPTED: { text: '已中断', tone: 'error' }, CANCELED: { text: '已取消', tone: 'idle' },
  },
} satisfies Partial<Record<keyof typeof FEATURE_ICONS, Record<string, RunCardStatus>>>;

export function RunFeatureIcon({ feature, size = 20 }: { feature: keyof typeof FEATURE_ICONS; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={FEATURE_ICONS[feature]} />
    </svg>
  );
}

export function RunStatusPill({ status }: { status: RunCardStatus }) {
  return <span className={`${styles.pill} ${styles[status.tone]}`}>{status.text}</span>;
}

export function RunTag({ children, brand = false, title }: { children: ReactNode; brand?: boolean; title?: string }) {
  return <span className={`${styles.tag} ${brand ? styles.brand : ''}`} title={title}>{children}</span>;
}
