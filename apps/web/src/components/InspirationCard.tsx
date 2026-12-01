import { useNavigate } from 'react-router-dom';
import { useInvite } from '../lib/invite';
import { InspirationDetail } from './InspirationDetail';
import { useEffect, useRef, useState } from 'react';
import styles from './InspirationSquare.module.css';

export interface Inspiration {
  id: string;
  tag: string;
  duration: string;
  title: string;
  cover: string;
  video: string;
  pinned: boolean;
  types: string[];
  categoryPath: string | null;
}

// 鼠标停留超过这个时间才开始加载预览，避免划过时白白加载视频
const PREVIEW_DELAY_MS = 150;

export function InspirationCard({ item }: { item: Inspiration }) {
  const [detail, setDetail] = useState(false);
  const { requireInvite } = useInvite();
  const navigate = useNavigate();
  const [active, setActive] = useState(false); // 是否挂载预览视频
  const [ready, setReady] = useState(false);   // 视频是否已经出画面
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const enter = () => {
    timer.current = window.setTimeout(() => setActive(true), PREVIEW_DELAY_MS);
  };
  const leave = () => {
    window.clearTimeout(timer.current);
    setActive(false);
    setReady(false);
  };

  return (
    <><article className={`${styles.card} ${ready ? styles.cardPreviewReady : ''}`} role="listitem" onMouseEnter={enter} onMouseLeave={leave}>
      {active && (
        <video
          className={styles.preview}
          src={item.video}
          muted
          loop
          autoPlay
          playsInline
          preload="auto"
          disablePictureInPicture
          onPlaying={() => setReady(true)}
          onError={() => setActive(false)}
        />
      )}
      <img className={styles.cover} src={item.cover} alt="" loading="lazy" draggable={false} />
      <span className={styles.scrim} aria-hidden="true" />
      <span className={styles.videoType}>{item.tag}</span>
      <span className={styles.videoDuration}>{item.duration}</span>
      <span className={styles.cardTitle}>{item.title}</span>
      <button type="button" className={styles.detailTrigger} aria-label={`查看${item.title}灵感详情`} onClick={async () => { if (await requireInvite()) { leave(); setDetail(true); } }} />
      <button type="button" onClick={() => navigate('/similar/'+item.id)} className={styles.createSimilar} aria-label={`使用${item.title}创作同款视频`}>
        <img src="/brand/similar-icon.svg" alt="" width={16} height={16} />
        <span className={styles.similarText}>一键同款</span>
      </button>
    </article>{detail && <InspirationDetail item={item} close={() => setDetail(false)} />}</>
  );
}
