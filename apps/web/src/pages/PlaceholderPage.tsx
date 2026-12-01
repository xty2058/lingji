import styles from './PlaceholderPage.module.css';

export function PlaceholderPage({ title }: { title: string }) {
  return (
    <div className={styles.page}>
      <h1>{title}</h1>
      <p>该页面还在开发中。</p>
    </div>
  );
}
