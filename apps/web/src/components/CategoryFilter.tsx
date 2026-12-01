import { useEffect, useRef, useState } from 'react';
import filters from '../mock/inspiration-filters.json';
import styles from './CategoryFilter.module.css';

const categories = filters.categories;

interface Props {
  value: string[]; // 选中的二级类目 path
  onChange: (paths: string[]) => void;
}

const Arrow = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" fillRule="evenodd" clipRule="evenodd" aria-hidden="true"><path d={d} /></svg>
);
const DOWN = 'M12 15.27a1 1 0 00.7-.3l4.54-4.53a1 1 0 10-1.41-1.41L12 12.85 8.17 9.03a1 1 0 10-1.41 1.41l4.53 4.53a1 1 0 00.71.3z';
const RIGHT = 'M15.27 12a1 1 0 01-.3.7l-4.53 4.54a1 1 0 11-1.42-1.41L12.85 12 9.02 8.17a1 1 0 011.42-1.41l4.53 4.53a1 1 0 01.3.71z';

export function CategoryFilter({ value, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [parent, setParent] = useState(categories[0].path);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  const toggle = (path: string) => onChange(value.includes(path) ? value.filter((p) => p !== path) : [...value, path]);
  const names = categories.flatMap((c) => c.children).filter((c) => value.includes(c.path)).map((c) => c.name);
  const children = categories.find((c) => c.path === parent)?.children ?? [];

  return (
    <div className={styles.wrapper} ref={ref}>
      <button type="button" className={`${styles.trigger} ${open ? styles.triggerOpen : ''}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className={names.length ? styles.label : styles.placeholder}>{names.length ? names.join('、') : '选择类目'}</span>
      </button>
      {names.length > 0 ? (
        <button type="button" className={styles.clear} aria-label="清空类目" onClick={() => onChange([])}>×</button>
      ) : (
        <span className={`${styles.arrow} ${open ? styles.arrowOpen : ''}`}><Arrow d={DOWN} /></span>
      )}
      {open && (
        <div className={styles.popover}>
          <div className={styles.column} role="menu" aria-label="一级商品类目">
            {categories.map((c) => (
              <button
                key={c.path}
                type="button"
                role="menuitem"
                className={`${styles.parentItem} ${c.path === parent ? styles.parentActive : ''} ${c.children.some((x) => value.includes(x.path)) ? styles.parentSelected : ''}`}
                onMouseEnter={() => setParent(c.path)}
                onFocus={() => setParent(c.path)}
              >
                <span className={styles.text}>{c.name}</span>
                <span className={styles.parentArrow}><Arrow d={RIGHT} /></span>
              </button>
            ))}
          </div>
          <div className={`${styles.column} ${styles.childColumn}`} role="menu" aria-label="二级商品类目">
            {children.map((c) => (
              <label key={c.path} className={styles.childItem}>
                <input type="checkbox" checked={value.includes(c.path)} onChange={() => toggle(c.path)} />
                <span className={styles.box} aria-hidden="true" />
                <span className={styles.text}>{c.name}</span>
              </label>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
