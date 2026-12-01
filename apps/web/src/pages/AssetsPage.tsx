import { downloadUrl } from '../lib/download';
import {ApplyButton} from './shop/common';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import Lightbox from 'yet-another-react-lightbox';
import 'yet-another-react-lightbox/styles.css';
import categoryStyles from '../components/CategoryFilter.module.css';
import inspirationStyles from '../components/InspirationSquare.module.css';
import { RunFeatureIcon, RunStatusPill, RunTag, runStatuses, type RunCardStatus } from '../components/RunCardIdentity';
import cardStyles from '../components/RunCardShell.module.css';
import buttons from '../styles/buttons.module.css';
import { ShimmerText } from '../components/ShimmerText';
import { readJson, apiFetch } from '../lib/api';
import { localTools } from './tools/data';
import { featureTitle } from '../lib/chat';
import { useInvite } from '../lib/invite';
import { DeliveryBadge, DeliveryModal, DeliveryStatus, keyOf, useDelivery, type Content } from './Delivery';
import styles from './AssetsPage.module.css';

// 与 BFF 的 detail/view.ts（viewAssets）对应
interface AssetImage { deliveryReady: boolean; index: number; title: string; url: string; thumbUrl: string; downloadName: string; passed: boolean | null }
interface AssetSource { index: number; url: string; thumbUrl: string }
interface AssetGroup {
  versionLabel?: string;
  id: string; chatId: string | null; toolId?: string; inspirationId?: string; referenceTitle?: string; type: 'tool' | 'product-detail' | 'product-video' | 'live-clip'; productName: string; status: string; mock: boolean; pageCount: number;
  createdAt: string; updatedAt: string; images: AssetImage[]; sources: AssetSource[]; longImageUrl: string | null; zipUrl: string | null;
  videos: Array<{ versionLabel?: string; index: number; deliveryReady: boolean; url: string; downloadUrl: string; durationSec: number | null; ratio: string; title: string }>;
}

type Tab = 'all' | 'image' | 'video' | 'source' | 'delivery';
const TABS: Array<{ key: Tab; label: string }> = [
  { key: 'all', label: '全部' }, { key: 'video', label: '视频' }, { key: 'image', label: '图片' }, { key: 'source', label: '原始素材' }, { key: 'delivery', label: '投放中' },
];
const WORKING = new Set(['RUNNING', 'WAITING_INPUT', 'WAITING_PROMPTS', 'WAITING_UPLOAD', 'WAITING_CONFIRM', 'WAITING_REVIEW']);
const FEATURE = { tool: 'detail', 'product-detail': 'detail', 'product-video': 'video', 'live-clip': 'live' } as const;
const STATUS: Record<(typeof FEATURE)[AssetGroup['type']], Record<string, RunCardStatus>> = runStatuses;

function AssetEmptyIcon() {
  return (
    <div className={styles.emptyIcon} aria-hidden="true">
      <RunFeatureIcon feature="detail" size={36} />
      <span><RunFeatureIcon feature="video" size={24} /></span>
    </div>
  );
}

function formatTime(iso: string) {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function AssetsPage() {
  const { authorized, requireInvite } = useInvite();
  const [groups, setGroups] = useState<AssetGroup[] | null>(null);
  const [overview, setOverview] = useState<{ adopted: number; pending: number; windowHours: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState<Tab>('all');
  const delivery = useDelivery(authorized === true);
  const [sort, setSort] = useState('newest');
  const [modal, setModal] = useState<{ mode: 'push' | 'detail'; content: Content } | null>(null);
  const contentOf = (g: AssetGroup, index: number): Content => ({ taskId: g.id, type: g.type, index });
  const deliveryItems = useMemo(() => new Map(delivery.items.map(item => [keyOf(item), item])), [delivery.items]);
  const deliveryStatus = (g: AssetGroup, index: number) => {
    const content = contentOf(g, index);
    const item = deliveryItems.get(keyOf(content));
    return item && <DeliveryStatus item={item} onDetail={() => setModal({ mode: 'detail', content })} />;
  };
  const mediaActions = (g: AssetGroup, index: number, ready: boolean, url: string, download: string | true = true) => (
    <div className={`${cardStyles.actions} ${styles.mediaActions}`}>
      <a href={downloadUrl(url)} download={download}>下载</a>
      {g.type !== 'tool' && ready && <button type="button" onClick={() => setModal({ mode: 'push', content: contentOf(g, index) })}>推送到磁力金牛</button>}
    </div>
  );
  const [query, setQuery] = useState('');
  const [viewer, setViewer] = useState<{ slides: Array<{ src: string; alt: string }>; index: number } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch('/bff/assets');
      if (!res.ok) { if (res.status !== 401) setFailed(true); return; }
      setFailed(false);
      setGroups((await readJson(res)).groups);
    } catch { setFailed(true); }
  }, []);

  useEffect(() => { if (authorized) void load(); }, [authorized, load]);

  useEffect(() => {
    if (!authorized) return;
    const controller = new AbortController();
    async function loadOverview() {
      try {
        const response = await apiFetch('/bff/metrics/mine', { signal: controller.signal });
        if (response.ok) setOverview(await readJson(response));
      } catch {
        if (!controller.signal.aborted) setOverview(null);
      }
    }
    void loadOverview();
    window.addEventListener('focus', loadOverview);
    return () => {
      controller.abort();
      window.removeEventListener('focus', loadOverview);
    };
  }, [authorized]);

  // 有任务还在进行时，隔一会儿刷新一次
  const anyWorking = groups?.some((g) => g.status === 'RUNNING') ?? false;
  useEffect(() => {
    if (!anyWorking) return;
    const timer = setInterval(() => void load(), 4000);
    return () => clearInterval(timer);
  }, [anyWorking, load]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const metric = (g: AssetGroup) => {
      const index = g.images[0]?.index ?? g.videos[0]?.index;
      const item = deliveryItems.get(keyOf({ taskId: g.id, type: g.type, index }));
      return sort === 'roi' ? item?.metrics.roi ?? -1 : item?.metrics.spend ?? -1;
    };
    const result = (groups ?? []).flatMap(g => {
      if (tab !== 'delivery' && (sort === 'newest' || tab === 'source')) return [g];
      return [...g.images.map(image => ({ ...g, images: [image], videos: [], sources: [] })), ...g.videos.map(video => ({ ...g, images: [], videos: [video], sources: [] }))].filter(g => tab !== 'delivery' || deliveryItems.has(keyOf({ taskId: g.id, type: g.type, index: g.images[0]?.index ?? g.videos[0]?.index })));
    }).filter((g) => {
      const isVideo = g.type === 'tool' ? g.videos.length > 0 : g.type !== 'product-detail';
      if (tab === 'video' && !isVideo) return false;
      if (tab === 'image' && (isVideo || (g.images.length === 0 && !WORKING.has(g.status)))) return false;
      if (tab === 'source' && g.sources.length === 0) return false;
      return !q || g.productName.toLowerCase().includes(q) || g.images.some((image) => image.title.toLowerCase().includes(q)) || g.videos.some((v) => v.title.toLowerCase().includes(q));
    });
    return sort === 'newest' || tab === 'source' ? result : result.sort((a, b) => metric(b) - metric(a));
  }, [groups, tab, query, sort, deliveryItems]);

  if (!authorized) {
    return (
      <div className={styles.page}>
        <h1 className={styles.title}>我的资产</h1>
        <div className={styles.empty}>
          <p>输入邀请码后，这里会显示你生成的内容和上传的素材。</p>
          <button type="button" className={buttons.primary} onClick={() => void requireInvite()}>输入邀请码</button>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <h1 className={styles.title}>我的资产</h1>
      {overview && <p>本周有效采纳 {overview.adopted} 条 · 待定 {overview.pending} 条 <button type="button" aria-label="查看统计口径" popoverTarget="adoption-rule">ⓘ</button>
        <span popover="auto" id="adoption-rule">按北京时间统计本周首次导出或应用的版本，满 {overview.windowHours} 小时且期间未全量重做计为有效，每个版本只算一次。 <Link to="/metrics">查看明细</Link></span></p>}
      <div className={styles.toolbar}>
        <div className={`${inspirationStyles.tabs} ${styles.tabs}`} role="tablist" aria-label="资产类型">
          {TABS.map((t) => (
            <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} className={`${inspirationStyles.tab} ${tab === t.key ? inspirationStyles.tabActive : ''}`} onClick={() => setTab(t.key)}>{t.label}</button>
          ))}
        </div>
        <div className={styles.filters}>
          <div className={`${categoryStyles.wrapper} ${styles.sort}`}>
            <select className={`${categoryStyles.trigger} ${styles.sortTrigger}`} aria-label="资产排序" value={sort} disabled={tab === 'source'} onChange={e => setSort(e.target.value)}>
              <option value="newest">最新生成</option>
              <option value="spend">消耗从高到低</option>
              <option value="roi">ROI 从高到低</option>
            </select>
            <span className={categoryStyles.arrow} aria-hidden="true">
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="m3 4.5 3 3 3-3" /></svg>
            </span>
          </div>
          <label className={`${inspirationStyles.search} ${styles.search}`}>
            <svg className={inspirationStyles.searchIcon} viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3 3" />
            </svg>
            <input type="search" value={query} placeholder="搜索商品名或素材标题" aria-label="搜索资产" onChange={(e) => setQuery(e.target.value)} />
          </label>
        </div>
      </div>

      <p className={styles.summaryNote}><DeliveryBadge /> 投放指标为近 14 天汇总，仅统计经灵机推送的内容。
        {delivery.items.length > 0 && <> 数据更新于 {new Date(delivery.items.map(i => i.updatedAt).sort()[0]).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Shanghai' })}（报表约延迟 1 小时）。演示数据固定于首次推送，完整日期见详情。</>}
      </p>
      {delivery.error && <p role="alert">投放数据加载失败：{delivery.error} <button className={styles.action} onClick={() => void delivery.refresh()}>重试</button></p>}
      {failed && <div className={styles.empty} role="alert"><p>加载失败。</p><button type="button" className={buttons.primary} onClick={() => void load()}>重试</button></div>}
      {!failed && groups === null && <div className={styles.empty} role="status"><ShimmerText>加载中…</ShimmerText></div>}
      {!failed && groups !== null && visible.length === 0 && (
        <div className={styles.empty}>
          <AssetEmptyIcon />
          <p>{query.trim() ? `没有找到和「${query.trim()}」相关的内容。`
            : tab === 'delivery' ? (delivery.error ? '投放记录暂时无法加载，请重试。' : '素材推送到磁力金牛后，演示投放数据会显示在这里。')
            : tab === 'video' ? '商品成片和直播切片生成的视频会保存在这里。'
            : '生成的内容和上传的素材会自动保存在这里。'}</p>
          <Link className={buttons.primary} to="/create">去创作</Link>
        </div>
      )}

      {visible.map((g) => {
        const feature = FEATURE[g.type];
        const status = g.type === 'tool' ? { text: '已完成', tone: 'ready' as const } : STATUS[feature][g.status] ?? { text: g.status, tone: 'idle' as const };
        const showImages = tab !== 'source';
        const showSources = tab === 'all' || tab === 'source';
        const slides = g.images.map((image) => ({ src: image.url, alt: image.title }));
        const sourceSlides = g.sources.map((s, i) => ({ src: s.url, alt: `商品原图 ${i + 1}` }));
        return (
          <section key={`${g.id}-${g.images[0]?.index ?? g.videos[0]?.index ?? 'group'}`} className={`${cardStyles.card} ${styles.group}`} aria-label={g.productName}>
            <header className={styles.groupHead}>
              <div className={styles.groupInfo}>
                <span className={cardStyles.featureIcon}><RunFeatureIcon feature={feature} /></span>
                <div className={styles.groupText}>
                  <div className={styles.groupTitle}><h2>{g.productName}</h2>{g.type !== 'live-clip' && <small className="version-label">{g.versionLabel}</small>}<RunStatusPill status={status} /></div>
                  <div className={styles.groupMeta}>
                    <RunTag>{g.type === 'tool' ? '素材工具' : featureTitle(g.type)}</RunTag>
                    {g.referenceTitle && <span>参考：{g.referenceTitle}</span>}
                    {showImages && g.images.length > 0 && <span>{g.images.length} 张图</span>}
                    {showImages && g.videos.length > 0 && <span>{g.videos.length} 条视频</span>}
                    {tab === 'source' && <span>{g.sources.length} 张原图</span>}
                    <time dateTime={g.createdAt}>{formatTime(g.createdAt)}</time>
                    {g.mock && !(g.type === 'tool' && localTools.includes(g.toolId ?? '')) && <RunTag>演示内容</RunTag>}
                  </div>
                </div>
              </div>
              <div className={styles.actions}>
                {g.type==='product-detail' && g.status==='COMPLETED' && <ApplyButton taskId={g.id}/>}
                {g.zipUrl && <a className={buttons.primary} href={g.zipUrl} download>下载全部</a>}
                {g.videos.length === 1 && <a className={cardStyles.ghost} href={g.videos[0].downloadUrl} download>下载视频</a>}
                {g.longImageUrl && <a className={cardStyles.ghost} href={downloadUrl(g.longImageUrl)} download>下载长图</a>}
                <Link className={cardStyles.ghost} to={g.inspirationId ? `/similar/${g.inspirationId}?run=${encodeURIComponent(g.id)}` : g.type === 'tool' ? `/tools/${g.toolId}` : `/create/${g.chatId}`}>{g.inspirationId ? '回到同款任务' : g.type === 'tool' ? '回到工具' : WORKING.has(g.status) ? '查看进度' : '打开对话'}</Link>
              </div>
            </header>

            {showImages && g.videos.length === 0 && g.type !== 'product-detail' && tab === 'video' && <p className={styles.none}>这个任务还没有生成视频。</p>}
            {showImages && g.videos.length > 0 && (
              <ul className={styles.videos}>
                {g.videos.map((v, i) => (
                  <li key={v.url} className={`${styles.video} ${v.ratio === '16:9' ? styles.videoWide : v.ratio === '1:1' ? styles.videoSquare : ''}`}>
                    <div className={`${cardStyles.frame} ${styles.frame} ${styles.videoFrame}`}>
                      <video src={`${v.url}#t=0.1`} controls playsInline preload="metadata" aria-label={v.title || `${g.productName} 的视频 ${i + 1}`} />
                      {mediaActions(g, v.index, v.deliveryReady, v.downloadUrl)}
                      {deliveryStatus(g, v.index)}
                    </div>
                    <small className="version-label">{v.versionLabel}</small>
                    <div className={styles.cellTitle} title={v.title}>{v.title || `片段 ${i + 1}`}</div>
                  </li>
                ))}
              </ul>
            )}
            {showImages && g.images.length > 0 && (
              <ul className={styles.grid}>
                {g.images.map((image, i) => (
                  <li key={image.index} className={styles.cell}>
                    <div className={`${cardStyles.frame} ${styles.frame}`}>
                      <button type="button" className={styles.thumb} onClick={() => setViewer({ slides, index: i })} aria-label={`预览：${image.title}`}>
                        <img src={image.thumbUrl} alt="" loading="lazy" />
                      </button>
                      {image.passed === false && <span className={styles.flag}>质检有问题</span>}
                      {mediaActions(g, image.index, image.deliveryReady, image.url, `${g.productName}-${image.downloadName}`)}
                      {deliveryStatus(g, image.index)}
                    </div>
                    {(g.status==='COMPLETED'||g.status==='succeeded') && <Link to="/shop?tab=decoration" state={{pic:{url:image.url,ref:{type:g.type,taskId:g.id,index:image.index}}}}>用于店铺装修</Link>}
                    <div className={styles.cellTitle} title={image.title}>{image.title}</div>
                  </li>
                ))}
              </ul>
            )}
            {showImages && g.type === 'product-detail' && g.images.length === 0 && tab !== 'all' && <p className={styles.none}>这个任务还没有生成图片。</p>}

            {showSources && g.sources.length > 0 && (
              <div className={styles.sources}>
                <span className={styles.sourcesLabel}>原始素材</span>
                {g.sources.map((s, i) => (
                  <button key={s.index} type="button" className={styles.sourceThumb} onClick={() => setViewer({ slides: sourceSlides, index: i })} aria-label={`预览商品原图 ${i + 1}`}>
                    <img src={s.thumbUrl} alt="" loading="lazy" />
                  </button>
                ))}
              </div>
            )}
          </section>
        );
      })}

      {modal && <DeliveryModal key={`${modal.mode}-${keyOf(modal.content)}`} {...modal} close={() => setModal(null)} refreshed={delivery.refresh} />}
      <Lightbox open={viewer !== null} close={() => setViewer(null)} slides={viewer?.slides ?? []} index={viewer?.index ?? 0} controller={{ closeOnBackdropClick: true }} />
    </div>
  );
}
