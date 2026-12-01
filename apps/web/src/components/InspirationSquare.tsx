import { useMemo, useState } from 'react';
import data from '../mock/inspirations.json';
import filters from '../mock/inspiration-filters.json';
import { CategoryFilter } from './CategoryFilter';
import { InspirationCard, type Inspiration } from './InspirationCard';
import styles from './InspirationSquare.module.css';

const items = data as Inspiration[];
const TABS = [{ code: 'all', displayName: '全部' }, ...filters.videoTypes];

export function InspirationSquare() {
  const [tab, setTab] = useState('all');
  const [categoryPaths, setCategoryPaths] = useState<string[]>([]);
  const [keyword, setKeyword] = useState('');

  const list = useMemo(() => {
    const kw = keyword.trim();
    return items.filter(
      (it) =>
        // 置顶灵感在每个分类下都出现
        (tab === 'all' || it.pinned || it.types.includes(tab)) &&
        (categoryPaths.length === 0 || (it.categoryPath !== null && categoryPaths.includes(it.categoryPath))) &&
        (!kw || it.title.includes(kw)),
    );
  }, [tab, categoryPaths, keyword]);

  const reset = () => { setTab('all'); setCategoryPaths([]); setKeyword(''); };

  return (
    <section className={styles.square} aria-labelledby="inspiration-title">
      <div className={styles.stickyHeader}>
        <h2 id="inspiration-title" className={styles.title}>灵感广场</h2>
        <div className={styles.toolbar}>
          <div className={styles.tabs} role="tablist">
            {TABS.map((t) => (
              <button key={t.code} type="button" role="tab" aria-selected={t.code === tab} className={`${styles.tab} ${t.code === tab ? styles.tabActive : ''}`} onClick={() => setTab(t.code)}>
                {t.displayName}
              </button>
            ))}
          </div>
          <div className={styles.filters}>
            <CategoryFilter value={categoryPaths} onChange={setCategoryPaths} />
            <label className={styles.search}>
              <svg className={styles.searchIcon} viewBox="64 64 896 896" width="14" height="14" fill="currentColor" aria-hidden="true">
                <path d="M909.6 854.5L649.9 594.8C690.2 542.7 712 479 712 412c0-80.2-31.3-155.4-87.9-212.1-56.6-56.7-132-87.9-212.1-87.9s-155.5 31.3-212.1 87.9C143.2 256.5 112 331.8 112 412c0 80.1 31.3 155.5 87.9 212.1C256.5 680.8 331.8 712 412 712c67 0 130.6-21.8 182.7-62l259.7 259.6a8.2 8.2 0 0011.6 0l43.6-43.5a8.2 8.2 0 000-11.6zM570.4 570.4C528 612.7 471.8 636 412 636s-116-23.3-158.4-65.6C211.3 528 188 471.8 188 412s23.3-116.1 65.6-158.4C296 211.3 352.2 188 412 188s116.1 23.2 158.4 65.6S636 352.2 636 412s-23.3 116.1-65.6 158.4z" />
              </svg>
              <input value={keyword} placeholder="输入关键词搜索灵感" aria-label="搜索灵感" onChange={(e) => setKeyword(e.target.value)} />
            </label>
          </div>
        </div>
      </div>

      {list.length > 0 ? (
        <div className={styles.grid} role="list">
          {list.map((it) => <InspirationCard key={it.id} item={it} />)}
        </div>
      ) : (
        <div className={styles.empty}>
          没有找到相关灵感
          <button type="button" onClick={reset}>清空筛选</button>
        </div>
      )}
    </section>
  );
}
