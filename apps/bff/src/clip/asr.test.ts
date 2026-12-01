// 用本机假服务器检查千问语音识别的请求格式和结果解析（不访问真实的阿里云）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createAsr, wordsToLines } from './asr.ts';

async function withServer(handler: (body: any, headers: any) => { status?: number; type?: string; text: string }, run: (asr: ReturnType<typeof createAsr>, seen: any) => Promise<void>) {
  const seen: any = {};
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      seen.url = req.url; seen.headers = req.headers; seen.body = JSON.parse(raw);
      const out = handler(seen.body, req.headers);
      res.writeHead(out.status ?? 200, { 'Content-Type': out.type ?? 'text/event-stream' });
      res.end(out.text);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const saved = { ...process.env };
  process.env.ASR_API_KEY = 'test-key';
  process.env.ASR_BASE_URL = `http://127.0.0.1:${(server.address() as any).port}/`;
  delete process.env.ASR_STYLE; delete process.env.ASR_MODEL;
  try { await run(createAsr(false), seen); } finally {
    server.close();
    for (const k of ['ASR_API_KEY', 'ASR_BASE_URL', 'ASR_STYLE', 'ASR_MODEL']) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
}
const event = (id: number, output: unknown) => `id:${id}\nevent:result\n:HTTP_STATUS/200\ndata:${JSON.stringify({ output, request_id: 'r' })}\n\n`;
const w = (begin: number, end: number, text: string, punctuation = '') => ({ begin_time: begin, end_time: end, text, punctuation, fixed: true });
// 和真实返回一致：每次推送的"句子"都从头开始、越攒越长
const W1 = [w(560, 800, '完了'), w(800, 1040, '完了', '，'), w(1040, 1520, '睡过头了', '，'), w(1520, 3280, '还有十分钟就迟到了', '。')];
const W2 = [...W1, w(3600, 6000, '这玩意要是不好用', '，'), w(6000, 9240, '我真得辞职啊', '。')];
const cumulative = (id: number, words: unknown[]) => ({ sentence: { sentence_id: id, begin_time: 560, end_time: (words.at(-1) as any).end_time, sentence_end: true, words, text: 'x' } });
const audio = Buffer.from('fake-mp3');

test('千问：请求格式正确；返回的整段越攒越长，按词的时间和标点切成一句一句', async () => {
  await withServer(() => ({ text: event(1, cumulative(1, W1)) + event(2, cumulative(2, W2)) }), async (asr, seen) => {
    const lines = await asr.transcribe({ audio, durationSec: 10, timeoutMs: 5000 });
    assert.deepEqual(lines, [
      { start: 0.56, end: 3.28, text: '完了完了，睡过头了，还有十分钟就迟到了。' },
      { start: 3.6, end: 9.24, text: '这玩意要是不好用，我真得辞职啊。' },
    ]);
    assert.equal(seen.url, '/api/v1/services/aigc/multimodal-generation/generation');
    assert.equal(seen.headers.authorization, 'Bearer test-key');
    assert.equal(seen.headers['x-dashscope-sse'], 'enable');
    assert.equal(seen.body.model, 'qwen-audio-3.1-asr-flash');
    assert.deepEqual(seen.body.input.messages[0].content[0], { type: 'input_audio', input_audio: { data: `data:audio/mpeg;base64,${audio.toString('base64')}` } });
    assert.equal(seen.body.parameters.format, 'mp3');
  });
});

test('切句：一口气说很长时在逗号处断开，没有标点也不会无限长', () => {
  const long = wordsToLines([
    { start: 0, end: 2, text: '一口就上头的香辣鸭板肠', punctuation: '，' }, { start: 2, end: 4, text: '精选优质鸭板肠', punctuation: '，' },
    { start: 4, end: 6, text: '卤香浓郁', punctuation: '，' }, { start: 6, end: 8, text: '嚼劲十足', punctuation: '。' },
  ]);
  assert.deepEqual(long.map((l) => l.text), ['一口就上头的香辣鸭板肠，', '精选优质鸭板肠，卤香浓郁，', '嚼劲十足。']);
  assert.deepEqual(long.map((l) => [l.start, l.end]), [[0, 2], [2, 6], [6, 8]]);
  const noPunct = wordsToLines(Array.from({ length: 40 }, (_, i) => ({ start: i, end: i + 1, text: '字字', punctuation: '' })));
  assert.ok(noPunct.length >= 3 && noPunct.every((l) => Array.from(l.text).length <= 26));
});

test('千问：服务端不走流式、直接返回一个 JSON 时也能解析', async () => {
  await withServer(() => ({ type: 'application/json', text: JSON.stringify({ output: cumulative(1, W1) }) }), async (asr) => {
    assert.equal((await asr.transcribe({ audio, durationSec: 4, timeoutMs: 5000 })).length, 1);
  });
});

test('千问：这一段没人说话时返回空，不算失败（实测它会报 400）', async () => {
  await withServer(() => ({ status: 400, type: 'application/json', text: JSON.stringify({ code: 'CLIENT_ERROR', message: 'ASR_RESPONSE_HAVE_NO_WORDS' }) }), async (asr) => {
    assert.deepEqual(await asr.transcribe({ audio, durationSec: 2, timeoutMs: 5000 }), []);
  });
  await withServer(() => ({ text: `id:1\nevent:error\ndata:${JSON.stringify({ code: 'CLIENT_ERROR', message: 'ASR_RESPONSE_HAVE_NO_WORDS' })}\n\n` }), async (asr) => {
    assert.deepEqual(await asr.transcribe({ audio, durationSec: 2, timeoutMs: 5000 }), []);
  });
  await withServer(() => ({ text: event(1, { text: '' }) }), async (asr) => {
    assert.deepEqual(await asr.transcribe({ audio, durationSec: 2, timeoutMs: 5000 }), []);
  });
});

test('千问：密钥错误等失败会带上阿里云给的错误码；流式中途出错也能识别', async () => {
  await withServer(() => ({ status: 401, type: 'application/json', text: JSON.stringify({ code: 'InvalidApiKey', message: 'Invalid API-key provided.' }) }), async (asr) => {
    await assert.rejects(asr.transcribe({ audio, durationSec: 2, timeoutMs: 5000 }), (err: any) => err.status === 401 && err.providerCode === 'InvalidApiKey');
  });
  await withServer(() => ({ text: `id:1\nevent:error\ndata:${JSON.stringify({ code: 'InvalidParameter', message: 'audio too long' })}\n\n` }), async (asr) => {
    await assert.rejects(asr.transcribe({ audio, durationSec: 2, timeoutMs: 5000 }), (err: any) => err.providerCode === 'InvalidParameter');
  });
});

test('千问：带上品牌名等热词时请求里有 vocabulary（权重 5）；不带时不传这个参数', async () => {
  await withServer(() => ({ text: event(1, cumulative(1, W1)) }), async (asr, seen) => {
    await asr.transcribe({ audio, durationSec: 10, timeoutMs: 5000, hotwords: ['韩束', '金刚侠面膜'] });
    assert.deepEqual(seen.body.parameters.vocabulary, { '韩束': 5, '金刚侠面膜': 5 });
    await asr.transcribe({ audio, durationSec: 10, timeoutMs: 5000 });
    assert.equal('vocabulary' in seen.body.parameters, false);
  });
});
