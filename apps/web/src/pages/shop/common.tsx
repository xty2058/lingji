import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { apiFetch, readJson } from '../../lib/api';
import './shop.css';
export type RefImage = {
  type: 'tool' | 'product-detail';
  taskId: string;
  index: number;
};
export type Pic = { url: string; ref?: RefImage };
export type Product = {
  id: string;
  name: string;
  price: number;
  category: string;
  updatedAt: string;
  mainImage: string;
  details: Pic[];
};
export type Block = {
  type: string;
  images: Pic[];
  text: string;
  productIds: string[];
};
export type Decoration = {
  draft: Block[];
  published: Block[];
  publishedAt: string | null;
};
export async function request<T>(
  path: string,
  method = 'GET',
  body?: unknown,
): Promise<T> {
  const res = await apiFetch('/bff/' + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await readJson(res);
  if (!res.ok) throw Error(data.error || '请求失败');
  return data;
}
export function Modal({
  title,
  close,
  busy = false,
  children,
}: {
  title: string;
  close: () => void;
  busy?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog className="shopDialog" ref={ref} onCancel={e => { if (busy) e.preventDefault(); }} onClose={e => { if (!e.currentTarget.open) close(); }}>
      <header>
        <h2>{title}</h2>
        <button disabled={busy} onClick={close} aria-label="关闭">
          ×
        </button>
      </header>
      {children}
    </dialog>
  );
}
type Group = {
  id: string;
  type: RefImage['type'];
  status: string;
  productName: string;
  images: { index: number; title: string; url: string; thumbUrl: string }[];
};
export function ShopSkeleton() {
  return <div className="shopSkeleton" role="status" aria-label="加载中"><i /><i /><i /></div>;
}
function samePic(a: Pic, b: Pic) {
  return a.url === b.url || !!(a.ref && b.ref && a.ref.type === b.ref.type && a.ref.taskId === b.ref.taskId && a.ref.index === b.ref.index);
}
export function Picker({
  close,
  choose,
  limit = 100,
  initial = [],
}: {
  close: () => void;
  choose: (pics: Pic[]) => void;
  limit?: number;
  initial?: Pic[];
}) {
  const [groups, set] = useState<Group[]>(),
    [filter, setFilter] = useState('all'),
    [pics, setPics] = useState(initial),
    [error, setError] = useState('');
  useEffect(() => {
    request<{ groups: Group[] }>('assets')
      .then((d) =>
        set(
          d.groups.filter(
            (g) =>
              ((g.type === 'tool' && g.status === 'succeeded') ||
                (g.type === 'product-detail' && g.status === 'COMPLETED')) &&
              g.images.length,
          ),
        ),
      )
      .catch((e) => setError(e.message));
  }, []);
  const visible = groups?.filter((g) => filter === 'all' || g.type === filter);
  return (
    <Modal title="从资产选图" close={close}>
      <select
        aria-label="筛选来源"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      >
        <option value="all">全部</option>
        <option value="product-detail">智能商详</option>
        <option value="tool">素材工具</option>
      </select>
      {error ? <p role="alert">{error}</p> : !groups ? <ShopSkeleton /> : !visible?.length && <p>暂无可用图片</p>}
      {visible?.map((g) => {
        const items = g.images.map((i) => ({
          url: i.url,
          ref: { type: g.type, taskId: g.id, index: i.index },
        }));
        const merged = [...pics, ...items.filter(i => !pics.some(p => samePic(p,i)))];
        return (
          <section key={g.id}>
            <h3>{g.productName}</h3>
            <button
              disabled={merged.length > limit}
              onClick={() => setPics(merged)}
            >
              选择整套
            </button>
            <div className="shopThumbs">
              {items.map((i, n) => (
                <button
                  key={i.url}
                  aria-pressed={pics.some((p) => samePic(p,i))}
                  onClick={() =>
                    setPics((old) =>
                      old.some((p) => samePic(p,i))
                        ? old.filter((p) => !samePic(p,i))
                        : limit === 1
                          ? [i]
                          : old.length < limit
                            ? [...old, i]
                            : old,
                    )
                  }
                >
                  <img src={g.images[n].thumbUrl} alt={g.images[n].title} />
                </button>
              ))}
            </div>
          </section>
        );
      })}
      <h3>已选 {pics.length} 张</h3>
      {pics.map((p, i) => (
        <div className="shopRow" key={p.url}>
          <img width="44" src={p.url} alt={`第 ${i + 1} 张`} />
          <button
            disabled={!i}
            onClick={() => {
              const next = [...pics];
              [next[i - 1], next[i]] = [next[i], next[i - 1]];
              setPics(next);
            }}
          >
            上移
          </button>
          <button onClick={() => setPics(pics.filter((_, j) => j !== i))}>
            移除
          </button>
        </div>
      ))}
      <button
        disabled={!pics.length || pics.length > limit}
        onClick={() => choose(pics)}
      >
        使用所选图片
      </button>
    </Modal>
  );
}
export function ApplyButton({ taskId }: { taskId: string }) {
  const [open, setOpen] = useState(false),
    [products, setProducts] = useState<Product[]>(),
    [id, setId] = useState(''),
    [done, setDone] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const selected = products?.find((p) => p.id === id);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
          setProducts(undefined);
          setError('');
          setId('');
          setDone('');
          request<Product[]>('shop/products')
            .then(setProducts)
            .catch((e) => setError(e.message));
        }}
      >
        应用到商品
      </button>
      {open && (
        <Modal
          title="应用到商品" busy={busy}
          close={() => {
            if (!busy) setOpen(false);
          }}
        >
          {done ? (
            <p>
              详情图已替换 ·{' '}
              <Link
                to={'/shop/products/' + done}
                onClick={() => setOpen(false)}
              >
                去看商品
              </Link>
            </p>
          ) : (
            <>
              {products ? (
                <select
                  aria-label="选择商品"
                  value={id}
                  onChange={(e) => setId(e.target.value)}
                >
                  <option value="">
                    {products.length ? '请选择商品' : '暂无商品'}
                  </option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              ) : (
                !error && <ShopSkeleton />
              )}
              {selected && (
                <p>
                  将替换该商品现有的 {selected.details.length}{' '}
                  张详情图，可在商品页恢复上一版
                </p>
              )}
              <button
                disabled={!selected || busy}
                onClick={async () => {
                  setBusy(true);
                  setError('');
                  try {
                    await request('shop/products/' + id + '/detail', 'POST', {
                      source: { type: 'product-detail', taskId },
                    });
                    setDone(id);
                  } catch (e) {
                    setError((e as Error).message);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                确认替换
              </button>
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </Modal>
      )}
    </>
  );
}
export async function upload(file: File) {
  if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 10 * 1024 ** 2)
    throw Error('请上传 JPG、PNG 或 WEBP 图片，单张不超过 10MB');
  return new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(Error('读取图片失败'));
    r.readAsDataURL(file);
  });
}
