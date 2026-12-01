import { useEffect, useState } from 'react';
import {
  Link,
  useParams,
  useSearchParams,
  useLocation, useBlocker,
} from 'react-router-dom';
import buttons from '../../styles/buttons.module.css';
import { useInvite } from '../../lib/invite';
import {
  request,
  Picker,
  ShopSkeleton,
  Modal,
  upload,
  type Product,
  type Pic,
  type Decoration,
  type Block,
} from './common';
const labels: Record<string, string> = {
  banner: '店招',
  carousel: '轮播海报',
  products: '商品推荐',
  article: '图文',
};
const date = (s: string) => new Date(s).toLocaleString('zh-CN');
function relativeDate(value: string) {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(value)) / 60000));
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return minutes + ' 分钟前';
  if (minutes < 1440) return Math.floor(minutes / 60) + ' 小时前';
  return Math.floor(minutes / 1440) + ' 天前';
}
type History = {
  records: {
    id: string;
    rolledBackAt?: string;
    appliedAt: string;
    source: { type: string };
    imageCount: number;
  }[];
  canRollback: boolean;
};
export default function Shop() {
  const { authorized, requireInvite } = useInvite();
  const { id } = useParams();
  const [params] = useSearchParams();
  if (!authorized)
    return (
      <div className="shop">
        <h1>我的店铺</h1>
        <button onClick={() => void requireInvite()}>输入邀请码</button>
      </div>
    );
  return (
    <Workspace
      key={id ?? params.get('tab') ?? 'products'}
      id={id}
      decorating={params.get('tab') === 'decoration'}
    />
  );
}
function Workspace({ id, decorating }: { id?: string; decorating: boolean }) {
  const [products, setProducts] = useState<Product[]>(),
    [history, setHistory] = useState<History>(),
    [dec, setDecoration] = useState<Decoration>(),
    [blocks, setBlocks] = useState<Block[]>([]);
  const [editing, setEditing] = useState<Product | null>(),
    [picker, setPicker] = useState<number>(),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState('');
  const [publishedOpen, setPublishedOpen] = useState(false);
  const location = useLocation();
  const [pending, setPending] = useState<Pic | undefined>(location.state?.pic);
  const product = products?.find((p) => p.id === id);
  async function load() {
    const [list, h, d] = await Promise.all([
      request<Product[]>('shop/products'),
      id
        ? request<History>('shop/products/' + id + '/detail/history')
        : undefined,
      decorating ? request<Decoration>('shop/decoration') : undefined,
    ]);
    setProducts(list);
    setHistory(h);
    setDecoration(d);
    if (d) setBlocks(d.draft);
  }
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, []);
  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const dirty = !!dec && blocks !== dec.draft && JSON.stringify(blocks) !== JSON.stringify(dec.draft);
  const blocker = useBlocker(dirty);
  useEffect(() => {
    if (blocker.state === 'blocked') {
      if (window.confirm('装修修改尚未保存，确认离开？')) blocker.proceed();
      else blocker.reset();
    }
  }, [blocker]);
  useEffect(() => {
    if (!dirty) return;
    function warn(e: BeforeUnloadEvent) { e.preventDefault(); e.returnValue = ''; }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const change = (i: number, patch: Partial<Block>) =>
    setBlocks((old) => old.map((m, j) => (i === j ? { ...m, ...patch } : m)));
  const limit = (type: string) => (type === 'carousel' ? 5 : 1);
  async function save(publish: boolean) {
    const modules = blocks.map((m) => ({
      ...m,
      images: m.images.map((p) => (p.url.startsWith('data:') ? p.url : p)),
    }));
    if (new Blob([JSON.stringify({ modules })]).size > 24 * 1024 ** 2)
      throw Error('请求超过 24MB，请先减少直接上传的图片');
    const d = await request<Decoration>(
      publish ? 'shop/decoration/publish' : 'shop/decoration/draft',
      publish ? 'POST' : 'PUT',
      { modules },
    );
    setDecoration(d);
    setBlocks(d.draft);
    setNotice(publish ? '已发布' : '草稿已保存');
  }
  return (
    <div className="shop">
      <h1>我的店铺</h1>
      <nav>
        <Link aria-current={!decorating ? 'page' : undefined} to="/shop">
          商品
        </Link>
        <Link
          aria-current={decorating ? 'page' : undefined}
          to="/shop?tab=decoration"
        >
          店铺装修
        </Link>
      </nav>
      {error && (
        <p role="alert">
          {error}{' '}
          {!products && <button onClick={() => void act(load)}>重试</button>}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {!products && !error && <ShopSkeleton />}
      <fieldset disabled={busy}>
        {products && !id && !decorating && (
          <>
            <button className={buttons.primary} onClick={() => setEditing(null)}>新建商品</button>
            {!products.length && <p>暂无商品</p>}
            <div className="shopGrid">
              {products.map((p) => (
                <article key={p.id}>
                  <Link to={'/shop/products/' + p.id}>
                    <img src={p.mainImage} alt={p.name} />
                    <h3>{p.name}</h3>
                  <strong>¥{p.price}</strong>
                  <p>
                    {p.details.length} 张详情图 · {p.category}
                  </p>
                  <small title={date(p.updatedAt)}>{relativeDate(p.updatedAt)}更新</small>
                  </Link>
                  <details className="shopMenu"><summary aria-label={p.name + '的更多操作'}>•••</summary><div>
                    <button onClick={() => setEditing(p)}>编辑</button>
                    <button
                      onClick={() => {
                        if (confirm('删除「' + p.name + '」？'))
                          void act(async () => {
                            await request('shop/products/' + p.id, 'DELETE');
                            await load();
                          });
                      }}
                    >
                      删除
                    </button>
                  </div></details>
                </article>
              ))}
            </div>
          </>
        )}
        {products && id && !product && <p role="status">商品不存在</p>}
        {product && (
          <div className="shopSplit">
            <div className="shopPhone">
              <img src={product.mainImage} alt="商品主图" />
              <h2>{product.name}</h2>
              <p>¥{product.price}</p>
              {product.details.map((i, n) => (
                <img key={n} src={i.url} alt={'详情图 ' + (n + 1)} />
              ))}
            </div>
            <section>
              <button onClick={() => setPicker(-1)}>更换详情图</button>
              <h2>应用历史</h2>
              {!history?.records.length && <p>暂无应用记录</p>}
              {history?.records.map((a) => (
                <p key={a.id}>
                  {date(a.appliedAt)} ·{' '}
                  {a.source.type === 'product-detail'
                    ? '智能商详整套'
                    : '资产选图'}{' '}
                  · {a.imageCount} 张 {a.rolledBackAt && '· 已撤销'}
                </p>
              ))}
              <button
                disabled={!history?.canRollback}
                onClick={() =>
                  void act(async () => {
                    await request(
                      'shop/products/' + id + '/detail/rollback',
                      'POST',
                    );
                    await load();
                    setNotice('已恢复上一版');
                  })
                }
              >
                恢复上一版
              </button>
            </section>
          </div>
        )}
        {dec && products && (
          <>
            <p>
              {JSON.stringify(blocks) !== JSON.stringify(dec.published)
                ? '有未发布的修改'
                : dec.publishedAt
                  ? '已发布于 ' + date(dec.publishedAt)
                  : '尚未发布'}
            </p>
            <div className="shopRow">
              <button onClick={() => void act(() => save(false))}>
                保存草稿
              </button>
              <button onClick={() => void act(() => save(true))}>发布</button>
              <button
                onClick={() =>
                  void act(async () => {
                    const d = await request<Decoration>(
                      'shop/decoration/revert',
                      'POST',
                    );
                    setDecoration(d);
                    setBlocks(d.draft);
                    setNotice('已放弃修改');
                  })
                }
              >
                放弃修改
              </button>
            </div>
            {dec.publishedAt && (
              <button onClick={() => setPublishedOpen(true)}>
                查看已发布首页
              </button>
            )}
            {publishedOpen && (
              <Modal title="已发布首页" close={() => setPublishedOpen(false)}>
                <Storefront blocks={dec.published} products={products} />
              </Modal>
            )}
            <div className="shopSplit">
              <Storefront blocks={blocks} products={products} />
              <section>
                {pending && (
                  <div>
                    <strong>待选图片</strong>
                    <img width="64" src={pending.url} alt="来自资产" />
                  </div>
                )}
                {blocks.map((m, i) => (
                  <article key={i}>
                    <header>
                      <h3>{labels[m.type]}</h3>
                      <button
                        onClick={() =>
                          setBlocks(blocks.filter((_, j) => j !== i))
                        }
                      >
                        移除模块
                      </button>
                    </header>
                    {m.type === 'products' ? (
                      products.map((p) => (
                        <label key={p.id}>
                          <input
                            type="checkbox"
                            checked={m.productIds.includes(p.id)}
                            onChange={(e) =>
                              change(i, {
                                productIds: e.target.checked
                                  ? [...m.productIds, p.id]
                                  : m.productIds.filter((id) => id !== p.id),
                              })
                            }
                          />
                          {p.name}
                        </label>
                      ))
                    ) : (
                      <>
                        <button onClick={() => setPicker(i)}>从资产选图</button>
                        <label>
                          上传图片
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp"
                            multiple={m.type === 'carousel'}
                            onChange={(e) => {
                              const files = Array.from(e.target.files ?? []);
                              e.target.value = '';
                              const existing = m.type === 'carousel' ? m.images : [];
                              void act(async () => {
                                if (existing.length + files.length > limit(m.type))
                                  throw Error('所选图片过多');
                                change(i, {
                                  images: [...existing, ...await Promise.all(
                                    files.map(async (f) => ({
                                      url: await upload(f),
                                    })),
                                  )],
                                });
                              });
                            }}
                          />
                        </label>
                        {pending && (
                          <button
                            onClick={() => {
                              change(i, { images: [pending] });
                              setPending(undefined);
                            }}
                          >
                            使用待选图片
                          </button>
                        )}
                        {m.type === 'article' && (
                          <textarea
                            aria-label="图文正文"
                            value={m.text}
                            onChange={(e) =>
                              change(i, { text: e.target.value })
                            }
                          />
                        )}
                      </>
                    )}
                  </article>
                ))}
                <div className="shopRow">
                  {Object.entries(labels).map(([type, label]) => (
                    <button
                      key={type}
                      onClick={() =>
                        setBlocks([
                          ...blocks,
                          { type, images: [], productIds: [], text: '' },
                        ])
                      }
                    >
                      ＋{label}
                    </button>
                  ))}
                </div>
              </section>
            </div>
          </>
        )}
      </fieldset>
      {editing !== undefined && (
        <ProductForm
          item={editing}
          close={() => setEditing(undefined)}
          saved={async () => {
            await load();
            setEditing(undefined);
          }}
        />
      )}
      {picker !== undefined && (
        <Picker
          limit={picker === -1 ? 100 : limit(blocks[picker].type)}
          initial={
            picker === -1 ? [] : blocks[picker].images
          }
          close={() => setPicker(undefined)}
          choose={(pics) => {
            if (picker === -1 && !confirm('将替换该商品现有的 ' + product!.details.length + ' 张详情图，可恢复上一版')) return;
            setPicker(undefined);
            if (picker === -1)
              void act(async () => {
                await request('shop/products/' + id + '/detail', 'POST', {
                  source: { type: 'images', images: pics.map((p) => p.ref) },
                });
                await load();
                setNotice('详情图已替换');
              });
            else change(picker, { images: pics });
          }}
        />
      )}
    </div>
  );
}
function Storefront({
  blocks,
  products,
}: {
  blocks: Block[];
  products: Product[];
}) {
  return (
    <div className="shopPhone">
      <h2>我的店铺</h2>
      {!blocks.length && <p>添加模块后可预览店铺首页</p>}
      {blocks.map((m, i) => (
        <section key={i}>
          {m.type === 'products' ? (
            <>
              <h3>商品推荐</h3>
              <div className="shopRecs">
                {m.productIds.map((id) => {
                  const p = products.find((p) => p.id === id);
                  return (
                    p && (
                      <div key={id}>
                        <img src={p.mainImage} alt="" />
                        {p.name} · ¥{p.price}
                      </div>
                    )
                  );
                })}
              </div>
            </>
          ) : (
            <div className={m.type === 'carousel' ? 'shopCarousel' : ''}>
              {m.images.map((p, j) => (
                <img key={j} src={p.url} alt={labels[m.type]} />
              ))}
            </div>
          )}
          {m.type === 'article' && <p>{m.text}</p>}
        </section>
      ))}
    </div>
  );
}
function ProductForm({
  item,
  close,
  saved,
}: {
  item: Product | null;
  close: () => void;
  saved: () => Promise<void>;
}) {
  const [name, setName] = useState(item?.name ?? ''),
    [price, setPrice] = useState(String(item?.price ?? '')),
    [file, setFile] = useState<File>(),
    [err, setError] = useState(''),
    [busy, setBusy] = useState(false);
  return (
    <Modal
      busy={busy} title={item ? '编辑商品' : '新建商品'}
      close={() => {
        if (!busy) close();
      }}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await request(
              'shop/products' + (item ? '/' + item.id : ''),
              item ? 'PATCH' : 'POST',
              {
                name,
                price: Number(price),
                mainImage: file ? await upload(file) : undefined,
              },
            );
            await saved();
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          商品名称
          <input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          价格
          <input
            required
            type="number"
            min="0"
            step=".01"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
          />
        </label>
        <label>
          主图
          <input
            required={!item && !file}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={(e) => { setFile(e.target.files?.[0]); e.target.value = ''; }}
          />
        </label>
        <button disabled={busy}>保存</button>
        {err && <p role="alert">{err}</p>}
      </form>
    </Modal>
  );
}
