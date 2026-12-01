import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { registry, type VersionRegistry } from '../metrics/registry.ts';
import { randomUUID, createHash } from 'node:crypto';
import { rm, mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { decode } from '../tools/validation.ts';
import sharp from 'sharp';

export type Ref = {
  versionId?: string;
  type: 'product-detail' | 'tool';
  taskId: string;
  index: number;
};
type Image = { url: string; ref?: Ref };
type Product = {
  id: string;
  name: string;
  category: string;
  price: number;
  mainImage: string;
  details: Image[];
  updatedAt: string;
};
type Module = {
  type: string;
  images: Image[];
  productIds: string[];
  text: string;
};
type Apply = {
  id: string;
  productId?: string;
  appliedAt: string;
  rolledBackAt?: string;
  source: unknown;
  contents: Ref[];
  imageCount: number;
};
type State = {
  name: string;
  products: Product[];
  previous: Record<string, Image[][]>;
  applies: Apply[];
  decoration: {
    draft: Module[];
    published: Module[];
    publishedAt: string | null;
  };
};
export const fail = (message: string, status = 400): never => {
  throw Object.assign(new Error(message), { status });
};
const now = () => new Date().toISOString();
const media = '/bff/shop/images/';
const names = [
  '棉麻收纳篮',
  '陶瓷马克杯',
  '帆布手提袋',
  '亚麻桌布',
  '玻璃花瓶',
  '软木杯垫',
];
export async function seedImages() {
  return Promise.all(
    names.map((name, i) =>
      Promise.all(
        ['商品主图', '设计细节', '材质展示', '使用场景'].map((label) =>
          sharp(
            Buffer.from(
              `<svg width="600" height="600"><rect width="600" height="600" fill="${['#dbe5da', '#f0ddca', '#dbe2ec', '#e8e2d7', '#d2e6e8', '#ebdbcb'][i]}"/><g fill="#303e42" text-anchor="middle" font-family="sans-serif"><text x="300" y="290" font-size="44">${name}</text><text x="300" y="355" font-size="25">${label}</text></g></svg>`,
            ),
          )
            .webp()
            .toBuffer(),
        ),
      ),
    ),
  );
}
export interface ShopStore {
  request(
    visitor: string,
    method: string,
    path: string,
    body?: any,
  ): Promise<unknown>;
  image(visitor: string, key: string): Promise<Buffer>;
}
export class FileShopStore implements ShopStore {
  private queues = new Map<string, Promise<unknown>>();
  private metrics: VersionRegistry;
  private root: string;
  private seeds: Promise<Buffer[][]>;
  private resolve: (visitor: string, ref: Ref) => Promise<Buffer>;
  private full: (visitor: string, id: string) => Ref[];
  constructor(
    root: string,
    seeds: Promise<Buffer[][]>,
    resolve: (v: string, r: Ref) => Promise<Buffer>,
    full: (v: string, id: string) => Ref[],
  ) {
    this.metrics = registry(root);
    this.root = join(root, 'shop');
    this.seeds = seeds;
    this.resolve = resolve;
    this.full = full;
    if (existsSync(this.root)) {
      for (const visitor of readdirSync(this.root)) {
        const path = join(this.root, visitor, 'shop.json');
        if (!existsSync(path)) continue;
        const state: State = JSON.parse(readFileSync(path, 'utf8'));
        for (const apply of state.applies) this.recordApply(visitor, apply);
      }
    }
  }
  private recordApply(visitorId: string, apply: Apply) {
    for (const ref of apply.contents) {
      const versionId = ref.versionId ?? this.metrics.lookup({ visitorId, kind: ref.type, taskId: ref.taskId })?.versionId;
      if (versionId && apply.rolledBackAt) this.metrics.record({visitorId,versionId,at:apply.rolledBackAt,event:'rollback',detail:apply.id});
      if (versionId) this.metrics.record({ visitorId, versionId, at: apply.appliedAt, event: 'apply', detail: apply.id });
    }
  }
  async image(visitor: string, key: string) {
    if (!/^[a-f0-9]{64}\.webp$/.test(key)) return fail('图片不存在', 404);
    return readFile(join(this.root, visitor, key)).catch(() =>
      fail('图片不存在', 404),
    );
  }
  async request(visitor: string, method: string, path: string, body: any = {}) {
    const work = (this.queues.get(visitor) ?? Promise.resolve())
      .catch(() => {})
      .then(() => this.handle(visitor, method, path, body));
    this.queues.set(visitor, work);
    try {
      return await work;
    } finally {
      if (this.queues.get(visitor) === work) this.queues.delete(visitor);
    }
  }
  private async handle(v: string, method: string, path: string, b: any) {
    const discarded: Image[] = [];
    const dir = join(this.root, v);
    await mkdir(dir, { recursive: true });
    async function atomic(name: string, data: string | Buffer) {
      const tmp = join(dir, randomUUID() + '.tmp');
      await writeFile(tmp, data);
      await rename(tmp, join(dir, name));
    }
    async function copy(bytes: Buffer) {
      const key = createHash('sha256').update(bytes).digest('hex') + '.webp';
      await atomic(key, bytes);
      return media + key;
    }
    const image = async (input: any): Promise<Image> => {
      if (
        typeof input === 'string' &&
        /^data:image\/(png|jpeg|webp|gif);base64,/.test(input)
      ) {
        const {data: bytes} = await decode(input, undefined, true);
        const output = await sharp(bytes, { limitInputPixels: 40000000 })
          .rotate()
          .webp()
          .toBuffer()
          .catch(() => fail('无法读取上传的图片'));
        return { url: await copy(output) };
      }
      const ref = input?.ref ?? input;
      if (
        !['product-detail', 'tool'].includes(ref?.type) ||
        typeof ref.taskId !== 'string' ||
        !Number.isSafeInteger(ref.index) ||
        ref.index < 0
      )
        return fail('图片来源无效');
      const bytes = await this.resolve(v, ref);
      return {
        url: await copy(await sharp(bytes).webp().toBuffer()),
        ref: { versionId: this.metrics.lookup({ visitorId: v, kind: ref.type, taskId: ref.taskId })?.versionId, taskId: ref.taskId, type: ref.type, index: ref.index },
      };
    };
    let state: State;
    try {
      state = JSON.parse(await readFile(join(dir, 'shop.json'), 'utf8'));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      const seeds = await this.seeds;
      const products = await Promise.all(
        names.map(async (name, i) => {
          const [mainImage, ...urls] = await Promise.all(seeds[i].map(copy));
          return {
            id: randomUUID(),
            name,
            category: ['收纳', '餐具', '箱包', '家纺', '家居', '餐具'][i],
            price: [49, 39, 59, 89, 69, 19][i],
            mainImage,
            details: urls.map((url) => ({ url })),
            updatedAt: now(),
          };
        }),
      );
      state = {
        name: '我的店铺',
        products,
        previous: {},
        applies: [],
        decoration: { draft: [], published: [], publishedAt: null },
      };
      await atomic('shop.json', JSON.stringify(state));
    }
    // shop.json 是事务快照。读写时同步日志，恢复两次原子重命名之间的中断。
    const log = () =>
      state.applies.map((a) => JSON.stringify(a) + '\n').join('');
    const existing = await readFile(join(dir, 'applies.jsonl'), 'utf8').catch(
      (e) => {
        if (e.code === 'ENOENT') return null;
        throw e;
      },
    );
    if (existing !== log()) await atomic('applies.jsonl', log());
    let result: unknown;
    const match =
      /^products\/([^/]+)(?:\/(detail(?:\/history|\/rollback)?))?$/.exec(path);
    const p = state.products.find((p) => p.id === match?.[1]);
    if (match && !p) return fail('商品不存在', 404);
    const action = match?.[2];
    const d = state.decoration;
    if (method === 'GET') {
      if (path === 'products') return state.products;
      if (path === 'decoration') return d;
      if (p && !action) return p;
      if (p && action === 'detail/history')
        return {
          records: state.applies.filter((a) => a.productId === p.id).reverse(),
          canRollback: !!state.previous[p.id]?.length,
        };
      return fail('页面不存在', 404);
    }
    if (
      (path === 'products' && method === 'POST') ||
      (p && !action && method === 'PATCH')
    ) {
      if (!b || typeof b !== "object" || Array.isArray(b)) return fail("请提供商品参数");
      const product = p ?? {
        id: randomUUID(),
        name: '',
        price: 0,
        category: '其他',
        mainImage: '',
        details: [],
        updatedAt: now(),
      };
      const name = b?.name ?? product.name,
        price = b?.price ?? (p ? p.price : undefined);
      if (
        typeof name !== 'string' ||
        !name.trim() ||
        name.length > 100 ||
        !Number.isFinite(price) ||
        price < 0
      )
        return fail('请输入有效的名称和价格');
      if (!p || b.mainImage !== undefined)
        product.mainImage = (await image(b?.mainImage)).url;
      Object.assign(product, { name: name.trim(), price, updatedAt: now() });
      if (!p) state.products.push(product);
      result = product;
    } else if (p && !action && method === 'DELETE') {
      if ([...d.draft, ...d.published].some((m) => m.productIds.includes(p.id)))
        return fail('请先从装修推荐中移除该商品并发布', 409);
      state.products = state.products.filter((item) => item !== p);
      delete state.previous[p.id];
    } else if (p && action === 'detail' && method === 'POST') {
      const s = b?.source;
      const refs =
        s?.type === 'product-detail'
          ? this.full(v, s.taskId)
          : s?.type === 'images'
            ? s.images
            : null;
      if (!Array.isArray(refs) || !refs.length || refs.length > 100)
        return fail('请选择 1–100 张图片');
      const images: Image[] = [];
      for (const ref of refs) {
        if (typeof ref !== 'object' || !ref) return fail('来源无效');
        images.push(await image(ref));
      }
      (state.previous[p.id] ??= []).push(p.details);
      const stack = state.previous[p.id];
      discarded.push(...stack.splice(0,Math.max(0,stack.length-10)).flat());
      p.details = images;
      p.updatedAt = now();
      result = {
        id: randomUUID(),
        productId: p.id,
        appliedAt: p.updatedAt,
        source: s.type === 'images' ? {type:'images', images:images.map(i => i.ref)} : {type:'product-detail', taskId:s.taskId},
        imageCount: images.length,
        contents: images.map((i) => i.ref!),
      };
      state.applies.push(result as Apply);
    } else if (p && action === 'detail/rollback' && method === 'POST') {
      const previous = state.previous[p.id]?.pop();
      if (!previous) return fail('没有上一版', 409);
      const undone = state.applies.findLast(a => a.productId === p.id && !a.rolledBackAt);
      if (undone) undone.rolledBackAt = now();
      p.details = previous;
      p.updatedAt = now();
      result = p;
    } else if (
      (path === 'decoration/draft' && method === 'PUT') ||
      (path === 'decoration/publish' && method === 'POST')
    ) {
      if (path.endsWith('/publish') && b?.modules === undefined)
        b = { modules: d.draft };
      if (!Array.isArray(b?.modules) || b.modules.length > 30)
        return fail('模块列表无效');
      const known = [...d.draft, ...d.published].flatMap((m) => m.images);
      const modules: Module[] = [];
      for (const m of b.modules) {
        if (!['banner', 'carousel', 'products', 'article'].includes(m?.type))
          return fail('模块类型无效');
        const ids = m.productIds ?? [],
          inputs = m.images ?? [],
          text = m.text ?? '';
        if (
          !Array.isArray(ids) ||
          !Array.isArray(inputs) ||
          typeof text !== 'string' ||
          text.length > 5000
        )
          return fail('模块内容无效');
        if (m.type === 'products') {
          if (
            inputs.length ||
            ids.length < 2 ||
            ids.length > 6 ||
            new Set(ids).size !== ids.length ||
            !ids.every((id) => state.products.some((p) => p.id === id))
          )
            return fail('请选择 2–6 件商品');
        } else if (
          ids.length ||
          inputs.length < 1 ||
          inputs.length > (m.type === 'carousel' ? 5 : 1) ||
          (m.type === 'article' && !text.trim())
        )
          return fail('请补全模块图片或文字');
        const images: Image[] = [];
        for (const input of inputs)
          images.push(
            known.find(
              (i) =>
                i.url === input?.url &&
                JSON.stringify(i.ref) === JSON.stringify(input?.ref),
            ) ?? (await image(input)),
          );
        modules.push({ type: m.type, images, productIds: ids, text });
      }
      d.draft = modules;
      result = d;
      if (path.endsWith('/publish')) {
        if (!d.draft.length) return fail('请先添加装修模块');
        d.published = d.draft;
        d.publishedAt = now();
        const images = d.published.flatMap((m) => m.images);
        state.applies.push({
          id: randomUUID(),
          appliedAt: d.publishedAt,
          source: { type: 'decoration', modules: d.published },
          imageCount: images.length,
          contents: images.flatMap((i) => (i.ref ? [i.ref] : [])),
        });
        result = d;
      }
    } else if (path === 'decoration/revert' && method === 'POST') {
      d.draft = d.published;
      result = d;
    } else return fail('页面不存在', 404);
    await atomic('shop.json', JSON.stringify(state));
    if (discarded.length) {
      const referenced = JSON.stringify(state);
      for (const url of new Set(discarded.map(i => i.url))) {
        const file = url.slice(media.length);
        if (/^[a-f0-9]{64}\.webp$/.test(file) && !referenced.includes(JSON.stringify(url)))
          await rm(join(dir,file),{force:true});
      }
    }
    if (action === 'detail/rollback') {
      for (const a of state.applies) if (a.rolledBackAt) this.recordApply(v,a);
    }
    if (existing !== log()) await atomic('applies.jsonl', log());
    const apply = state.applies.at(-1);
    if (apply && (action === 'detail' || path === 'decoration/publish') && method === 'POST') {
      this.recordApply(v, apply);
    }
    return result ?? { ok: true };
  }
}
