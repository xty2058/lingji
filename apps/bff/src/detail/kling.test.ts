// 用本机假服务器检查可灵接入的请求格式和查询逻辑（不访问真实的可灵）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import sharp from 'sharp';
import { createModels } from './models.ts';

test('可灵：建任务带上自己的请求编号，轮询到成功后下载图片；之后可凭编号查询', async () => {
  const picture = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#ff0000' } }).png().toBuffer();
  const seen: any = { polls: 0 };
  const server = createServer((req, res) => {
    const send = (body: unknown) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.method === 'POST' && req.url === '/image-generation/kling-4.0') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => { seen.auth = req.headers.authorization; seen.body = JSON.parse(raw); send({ code: 0, data: { id: 'task-1', status: 'submitted' } }); });
    } else if (req.url?.startsWith('/tasks?')) {
      seen.polls += 1;
      seen.lastQuery = req.url;
      if (req.url.includes('external_task_ids=nobody')) return send({ code: 0, data: [] });
      // 这里返回 http 地址只是为了测试；真实实现只接受 https，所以改走下面的替身下载
      send({ code: 0, data: [seen.polls < 2 ? { id: 'task-1', status: 'processing' } : { id: 'task-1', status: 'succeeded', outputs: [{ type: 'image', url: 'https://example.invalid/result.png' }] }] });
    } else { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as any).port;
  const realFetch = globalThis.fetch;
  // 结果图的下载地址是外网 https：测试里拦下来，返回准备好的图片
  globalThis.fetch = (async (input: any, init?: any) => (String(input).startsWith('https://example.invalid/') ? new Response(new Uint8Array(picture)) : realFetch(input, init))) as typeof fetch;
  process.env.IMAGE_API_STYLE = 'kling';
  process.env.IMAGE_API_KEY = 'test-key';
  process.env.IMAGE_BASE_URL = `http://127.0.0.1:${port}`;
  delete process.env.DETAIL_MOCK;
  try {
    const { image } = createModels();
    const out = await image.generate({ prompt: '一只杯子', references: [picture], size: '1024x1536', timeoutMs: 20_000, requestId: 'req-123' });
    assert.deepEqual(out, picture);
    assert.equal(seen.auth, 'Bearer test-key');
    assert.equal(seen.body.options.external_task_id, 'req-123');
    assert.equal(seen.body.settings.aspect_ratio, '2:3');
    assert.equal(seen.body.settings.n, 1);
    assert.deepEqual(seen.body.contents.map((c: any) => c.type), ['prompt', 'refer_image']);
    assert.equal(seen.body.contents[1].url, picture.toString('base64'));
    assert.match(seen.body.contents[0].text, /@ref1/);
    assert.ok(seen.polls >= 2, '处理中时继续查询');

    const again = await image.recover!('req-123', 10_000);
    assert.equal(again.state, 'succeeded');
    assert.match(seen.lastQuery, /external_task_ids=req-123/);
    assert.deepEqual(await image.recover!('nobody', 10_000), { state: 'not_found' });
  } finally {
    globalThis.fetch = realFetch;
    server.close();
    delete process.env.IMAGE_API_STYLE; delete process.env.IMAGE_API_KEY; delete process.env.IMAGE_BASE_URL;
  }
});
