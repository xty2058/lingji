import { useState, type ReactNode } from 'react';
import { RunFeatureIcon, RunStatusPill, RunTag, type RunCardStatus } from './RunCardIdentity';
import { ShimmerText } from './ShimmerText';
import shimmer from './ShimmerText.module.css';
import styles from './RunCardShell.module.css';

const FEATURES = {
  detail: '智能商详',
  video: '商品成片',
  live: '直播切片', material: '素材工具',
};

const DATE_FORMAT = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });

export function RunCardShell({ feature, name, thumbnail, filename, updatedAt, status, demo, headline, success, summary, progress, children }: {
  feature: keyof typeof FEATURES;
  name?: string;
  thumbnail?: string;
  filename?: string;
  updatedAt?: string;
  status?: RunCardStatus;
  demo?: string | false;
  headline?: ReactNode;
  success?: string;
  summary?: ReactNode;
  progress?: ReactNode;
  children?: ReactNode;
}) {
  const pill = status ?? { text: '正在创建任务…', tone: 'working' };
  const [brokenThumbnail, setBrokenThumbnail] = useState<string>();
  const date = updatedAt ? new Date(updatedAt) : null;
  const timestamp = date && Number.isFinite(date.getTime()) ? DATE_FORMAT.format(date) : null;
  return (
    <div className={`${styles.card} ${styles.runCard}`}>
      <header>
        <div className={styles.statusRow}>
          <h4 className={styles.headline} aria-label={success && `已完成！${success}`}>
            {/* 完成前缀由样式呈现，保持原有状态胶囊的文本查找唯一。 */}
            {success && <span aria-hidden="true" className={styles.successPrefix} />}
            {headline ?? '正在准备任务…'}
          </h4>
          <div className={styles.statusMeta}>
            {summary}
            <RunStatusPill status={pill} />
          </div>
        </div>
        {progress}
        <div className={styles.record}>
          <span className={styles.thumbnail} aria-hidden="true">
            {thumbnail && thumbnail !== brokenThumbnail
              ? <img src={thumbnail} alt="" onError={() => setBrokenThumbnail(thumbnail)} />
              : <RunFeatureIcon feature={feature} />}
          </span>
          <div className={styles.identity}>
            <span className={styles.product} title={name}>{name || FEATURES[feature]}</span>
            <div className={styles.recordMeta}>
              <span className={styles.featureTag}>{FEATURES[feature]}</span>
              {demo && <RunTag title={demo}>演示</RunTag>}
              {filename && <span className={styles.filename} title={filename}>{filename}</span>}
              {!filename && timestamp && <time dateTime={updatedAt}>{timestamp}</time>}
            </div>
          </div>
        </div>
      </header>
      {children}
    </div>
  );
}

export function RunCardSteps({ labels, current, finished, failed = false, canceled = false, activity }: {
  labels: readonly string[];
  current: number;
  finished: boolean;
  failed?: boolean;
  canceled?: boolean;
  activity?: ReactNode;
}) {
  return (
    <div className={styles.progressLine}>
      <ol className={styles.breadcrumbs} aria-label="任务进度">
        {labels.map((label, i) => {
          const done = finished || i < current;
          const active = i === current && !done && !canceled;
          const state = done ? styles.stepDone : active ? (failed ? styles.stepFailed : styles.stepCurrent) : '';
          return (
            <li key={label} className={state} aria-current={active ? 'step' : undefined}>
              {i > 0 && <span className={styles.stepSeparator} aria-hidden="true">·</span>}
              {label}
            </li>
          );
        })}
      </ol>
      {activity && <span className={styles.activity}><ShimmerText>{activity}</ShimmerText></span>}
    </div>
  );
}

export function RunCardPlaceholder({ children, animated = false }: { children: ReactNode; animated?: boolean }) {
  return <span className={`${styles.placeholder} ${animated ? shimmer.surface : ''}`}><span>{children}</span></span>;
}

const ACTION_ICONS = {
  expand: 'M6 2.5H2.5V6m7.5-3.5h3.5V6m0 4v3.5H10m-4 0H2.5V10',
  download: 'M8 2v9m-3-3 3 3 3-3M3 11v3h10v-3',
};

export function RunCardActionIcon({ action }: { action: keyof typeof ACTION_ICONS }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d={ACTION_ICONS[action]} stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
