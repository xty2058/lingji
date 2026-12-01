import { useEffect, useState } from 'react';
import { features, type FeatureKey } from '../config/features';
import styles from './FeatureCards.module.css';

interface Props {
  onSelect: (key: FeatureKey) => void;
}

export function FeatureCards({ onSelect }: Props) {
  const [hovered, setHovered] = useState<FeatureKey | null>(null);

  // 预加载悬停动图，避免第一次悬停时闪白
  useEffect(() => {
    features.forEach((f) => { new Image().src = f.hoverImage; });
  }, []);

  return (
    <section className={styles.list} aria-label="快捷创作入口">
      {features.map((f) => (
        <button
          key={f.key}
          type="button"
          className={styles.card}
          onMouseEnter={() => setHovered(f.key)}
          onMouseLeave={() => setHovered(null)}
          onClick={() => onSelect(f.key)}
        >
          <img className={styles.background} src={hovered === f.key ? f.hoverImage : f.image} alt="" />
          <span className={styles.content}>
            <strong>{f.title}</strong>
            <span>{f.subtitle}</span>
          </span>
        </button>
      ))}
    </section>
  );
}
