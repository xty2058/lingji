import { registry } from './metrics/registry.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileShopStore, seedImages } from './shop/store.ts';
import { shopAssets } from './shop/assets.ts';
import type { DetailRun } from './detail/types.ts';
test('访客店铺、应用历史与图片独立存储', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'shop-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const seeds = seedImages(),
    bytes = (await seeds)[0][0];
  const task = {
    id: 'task',
    status: 'COMPLETED',
    images: [{ state: 'checked' }],
  } as DetailRun;
  let runs = [task];
  const assets = shopAssets(
    { listByVisitor: (v) => (v === 'a' ? runs : []), imageFile: () => bytes },
    {
      get: () => {
        throw Error();
      },
      file: () => {
        throw Error();
      },
    },
  );
  const metrics = registry(dir);
  const { versionId } = metrics.register({ visitorId: 'a', kind: 'product-detail', taskId: task.id }, new Date().toISOString());
  const shop = new FileShopStore(dir, seeds, assets.resolve, assets.full);
  const list = async (v: string) =>
    (await shop.request(v, 'GET', 'products')) as {
      id: string;
      details: { url: string }[];
    }[];
  const [a, again, b] = await Promise.all([list('a'), list('a'), list('b')]);
  assert.equal(a.length, 6);
  assert.deepEqual(a, again);
  assert.notEqual(a[0].id, b[0].id);
  const route = 'products/' + a[0].id;
  const source = { type: 'product-detail', taskId: task.id };
  const apply = (v: string, id: string) =>
    shop.request(v, 'POST', 'products/' + id + '/detail', { source });
  await assert.rejects(apply('b', b[0].id), /已完成/);
  await assert.rejects(apply('b', a[0].id), /商品不存在/);
  task.status = 'RUNNING';
  await assert.rejects(apply('a', a[0].id), /已完成/);
  task.status = 'COMPLETED';
  await apply('a', a[0].id);
  const ref = { type: 'product-detail', taskId: 'task', index: 0 };
  const modules = [{ type: 'banner', images: [ref] }];
  const log = async () =>
    (await readFile(join(dir, 'shop', 'a', 'applies.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  await shop.request('a', 'PUT', 'decoration/draft', { modules });
  assert.equal((await log()).length, 1);
  assert.equal(metrics.events().length, 1);
  runs = [];
  await shop.request('a', 'POST', 'decoration/publish');
  assert.deepEqual((await log())[1].contents, [{ ...ref, versionId }]);
  const [updated] = await list('a');
  assert.equal(updated.details.length, 1);
  assert.ok(
    (await shop.image('a', updated.details[0].url.split('/').pop()!)).length,
  );
  const h = (await shop.request('a', 'GET', route + '/detail/history')) as {
    records: unknown[];
    canRollback: boolean;
  };
  assert.equal(h.records.length, 1);
  assert.ok(h.canRollback);
  await shop.request('a', 'POST', route + '/detail/rollback');
  assert.deepEqual((await list('a'))[0].details, a[0].details);
  assert.equal((await log()).length, 2);
  await shop.request('a', 'PUT', 'decoration/draft', { modules: [] });
  const d = (await shop.request('a', 'POST', 'decoration/revert')) as {
    draft: unknown[];
    published: unknown[];
  };
  assert.deepEqual(metrics.events().map(e => [e.event, e.versionId]), [['apply', versionId], ['apply', versionId], ['rollback', versionId]]);
  assert.deepEqual(d.draft, d.published);
});

test('图片格式、大小与空 PATCH 校验，应用白名单、回滚标记与十版文件清理',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'shop-stack-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const seeds=seedImages();
  const bytes=(await seeds)[1][0];
  const shop=new FileShopStore(dir,seeds,async()=>bytes,()=>[]);
  const [p]=await shop.request('a','GET','products') as {id:string;details:{url:string}[]}[];
  const route='products/'+p.id;
  await assert.rejects(shop.request('a','PATCH',route,null),{status:400});
  for(const upload of ['data:image/png;base64,'+bytes.toString('base64'),'data:image/png;base64,'+Buffer.alloc(10*1024*1024+1).toString('base64')])
    await assert.rejects(shop.request('a','PATCH',route,{mainImage:upload}),{status:400});
  const ref={type:'tool',taskId:'tool',index:0,unexpected:'secret'};
  for(let i=0;i<11;i++) await shop.request('a','POST',route+'/detail',{source:{type:'images',unexpected:'secret',images:[ref]}});
  const state=JSON.parse(await readFile(join(dir,'shop/a/shop.json'),'utf8'));
  assert.equal(state.previous[p.id].length,10);assert.ok(!JSON.stringify(state.applies).includes('secret'));
  await assert.rejects(shop.image('a',p.details[0].url.split('/').pop()!),{status:404});
  await shop.request('a','POST',route+'/detail/rollback');
  const h=await shop.request('a','GET',route+'/detail/history') as {records:{rolledBackAt?:string}[]} ;
  assert.ok(h.records[0].rolledBackAt);assert.equal(h.records[1].rolledBackAt,undefined);
});
