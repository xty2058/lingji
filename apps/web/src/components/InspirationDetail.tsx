import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Inspiration } from './InspirationCard';
import { useStructure } from '../lib/inspiration';
import buttons from '../styles/buttons.module.css';
import styles from '../pages/Similar.module.css';

export function InspirationDetail({item, close}: {item: Inspiration; close: () => void}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [playError, setPlayError] = useState(false);
  const result = useStructure(item.id,true);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return <dialog onClose={e => { if (!e.currentTarget.open) close(); }} ref={dialog} aria-labelledby="reference-title" className={styles.dialog}
    onCancel={close} onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <div className={styles.detail}>
      <div className={styles.player}>
        <video ref={video} controls={playing} playsInline src={item.video} poster={item.cover}
          onPlay={() => { setPlaying(true); setPlayError(false); }} />
        {!playing && <button aria-label="播放视频" onClick={() => video.current?.play().catch(() => setPlayError(true))}>▶</button>}
        {playError && <small role="alert">视频暂时无法播放</small>}
      </div>
      <section><button className={styles.close} onClick={close} aria-label="关闭">×</button>
        <h2 id="reference-title">{item.title}</h2><div className={styles.tags}><span>{item.tag}</span><span>{item.duration}</span>{result?.data && <span>{result.data.ratio}</span>}</div>
        <h3>镜头结构</h3>
        {!result && <div aria-label="正在读取镜头结构" className={styles.skeleton} />}
        {result?.error && <p>暂时无法读取镜头结构（{result.error}），仍可参考标题和类型创作。</p>}
        {result?.data && <><ol>{result.data.shots.map(s => <li key={s.index}><b>{s.role}</b>　{s.description}</li>)}</ol><small>{result.data.mock && '示例结构 · '}{result.data.style}</small></>}
        <footer><Link className={buttons.primary} to={'/similar/'+item.id} state={{titleOnly:!!result?.error}}>创作同款</Link><button className={buttons.secondary} onClick={close}>返回灵感广场</button></footer>
      </section>
    </div>
  </dialog>;
}
