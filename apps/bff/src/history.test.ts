import test from 'node:test';
import assert from 'node:assert/strict';
import { recordsToMessages } from './history.ts';
import { TurnTranslator } from './translate.ts';

const ev = (type: string, data: unknown, seq = 0) => ({ type: 'event', event: { type, seq, data } });

test('历史：过滤 dsh 注入的消息，还原功能标签和工具结果', () => {
  const messages = recordsToMessages([
    ev('user/message', { id: 'u1', source: { kind: 'user' }, content: [{ type: 'text', text: '[功能：商品成片] 做个视频' }, { type: 'image', attachment: { attachmentId: 'sha256:abc', mediaType: 'image/png', name: 'a.png' } }] }),
    ev('user/message', { source: { kind: 'runtime-context' }, content: [{ type: 'text', text: '<system-reminder>…' }] }),
    ev('assistant/message', { message: { content: [{ type: 'tool-call', id: 'c1', name: 'create_product_video', arguments: '{"product":"杯子"}' }] } }, 5),
    ev('tool/result', { message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: '{"status":"awaiting_api"}' }] } }),
    ev('assistant/message', { message: { content: [{ type: 'text', text: '已整理' }] } }, 7),
  ], (id) => `/att/${id}`);
  assert.equal(messages.length, 2);
  assert.deepEqual(messages[0], { id: 'u1', role: 'user', parts: [{ type: 'text', text: '做个视频' }, { type: 'file', mediaType: 'image/png', url: '/att/sha256:abc', filename: 'a.png' }], metadata: { feature: '商品成片' } });
  const tool = messages[1].parts.find((p) => p.type === 'tool-create_product_video')!;
  assert.equal(tool.state, 'output-available');
  assert.deepEqual(tool.output, { status: 'awaiting_api' });
  assert.equal(messages[1].parts.at(-1)!.text, '已整理');
});

test('翻译：忽略本轮开始前的事件，文本和工具按协议输出，轮次结束后停止', () => {
  const t = new TurnTranslator();
  const chunk = (c: unknown) => ({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a', chunk: c } });
  assert.deepEqual(t.feed(chunk({ type: 'text-delta', index: 0, text: '上一轮的残留' })), []);
  const out = [
    ev('turn/start', {}), ev('step/start', {}),
    chunk({ type: 'block-start', index: 0, blockType: 'text' }), chunk({ type: 'text-delta', index: 0, text: '好' }), chunk({ type: 'block-end', index: 0 }),
    chunk({ type: 'tool-call-delta', index: 1, id: 'c1', name: 'create_product_video', argumentsDelta: '' }),
    chunk({ type: 'tool-call-delta', index: 1, id: 'c1', name: 'create_product_video', argumentsDelta: '{"a":1}' }),
    ev('tool/call', { callId: 'c1', name: 'create_product_video', arguments: '{"a":1}' }),
    ev('tool/result', { message: { toolCallId: 'c1', content: [{ type: 'text', text: '{"status":"awaiting_api"}' }] } }),
    ev('step/end', {}), ev('turn/end', { reason: { kind: 'completed' } }),
  ].flatMap((v) => t.feed(v));
  assert.deepEqual(out.map((p) => p.type), ['start-step', 'text-start', 'text-delta', 'text-end', 'tool-input-start', 'tool-input-delta', 'tool-input-available', 'tool-output-available', 'finish-step', 'finish']);
  assert.deepEqual(out[6].input, { a: 1 });
  assert.equal(t.done, true);
  assert.deepEqual(t.feed(ev('step/start', {})), []);
});

test('翻译：取消和异常结束', () => {
  const run = (reason: unknown) => { const t = new TurnTranslator(); t.feed(ev('turn/start', {})); return t.feed(ev('turn/end', { reason })).map((p) => p.type); };
  assert.deepEqual(run({ kind: 'cancelled' }), ['abort']);
  assert.deepEqual(run({ kind: 'failed' }), ['error', 'finish']);
});
