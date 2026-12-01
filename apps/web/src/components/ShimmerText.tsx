import type { ReactNode } from 'react';
import styles from './ShimmerText.module.css';

export function ShimmerText({ children }: { children: ReactNode }) {
  return <span className={styles.text}>{children}</span>;
}
