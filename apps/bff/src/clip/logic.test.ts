import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assignToChunk, buildAss, parseKeywords, applyTermFixes, candidateLimit, dedupe, fitDuration, formatWindow, parsePicks, planChunks, planWindows, wrapText } from './logic.ts';
import type { Line } from './types.ts';

const every = (n: number, step: number, len = step): Line[] => Array.from({ length: n }, (_, i) => ({ start: i * step, end: i * step + len, text: `第${i}句话` }));

test('分块：每块 280 秒（加上重叠不超过识别接口的 5 分钟上限），最后一块取到结尾', () => {
  assert.deepEqual(planChunks(720).map((c) => [c.start, c.end]), [[0, 280], [280, 560], [560, 720]]);
});

test('块边界上的句子只归一块：相邻两块都识别到它，按中点只保留一次', () => {
  // 第 0 块抽的是 0–301 秒，第 1 块抽的是 299–601 秒；一句话在整段录像的 298.5–300.5 秒
  const fromFirst = assignToChunk([{ start: 298.5, end: 300.5, text: '到手 价 只要 九十九' }], { start: 0, end: 300 }, 0);
  const fromSecond = assignToChunk([{ start: -0.5, end: 1.5, text: '到手价只要九十九' }, { start: 2, end: 5, text: '下一句' }], { start: 300, end: 600 }, 299);
  assert.equal(fromFirst.length + fromSecond.filter((l) => l.text.includes('九十九')).length, 1);
  assert.deepEqual(fromSecond.at(-1), { start: 301, end: 304, text: '下一句' });
});

test('开窗：长字幕切成有重叠的窗口，覆盖所有行', () => {
  const lines = every(900, 6);   // 90 分钟
  const windows = planWindows(lines);
  assert.ok(windows.length >= 3);
  assert.equal(windows[0].fromLine, 0);
  assert.equal(windows.at(-1)!.toLine, 899);
  for (let i = 1; i < windows.length; i += 1) {
    assert.ok(windows[i].fromLine <= windows[i - 1].toLine, '相邻窗口要有重叠');
    assert.ok(windows[i].fromLine > windows[i - 1].fromLine, '窗口必须向前推进');
  }
  assert.equal(planWindows(every(10, 6)).length, 1);
  assert.match(formatWindow(lines, 10, 11), /^10\|01:00\|第10句话\n11\|01:06\|第11句话$/);
});

test('校验模型返回：行号越界、缺标题的丢弃；类型不认识的归为其他', () => {
  const lines = every(100, 6);
  const picks = parsePicks({ clips: [
    { start_line: 10, end_line: 16, title: '到手价 99', kind: '价格', score: 90 },
    { start_line: 5, end_line: 300, title: '越界', score: 80 },
    { start_line: 20, end_line: 18, title: '起止颠倒', score: 80 },
    { start_line: 30, end_line: 36, title: '', score: 80 },
    { start_line: 40, end_line: 46, title: '怪类型', kind: '随便', score: 150 },
  ] }, lines, 0, 99);
  assert.deepEqual(picks.map((p) => p.title), ['到手价 99', '怪类型']);
  assert.equal(picks[1].kind, '其他');
  assert.equal(picks[1].score, 100);
  assert.deepEqual(parsePicks({ clips: '不是数组' }, lines, 0, 99), []);
});

test('修边界：太短的沿句子延长，太长的按句子截断，始终落在完整句子上', () => {
  const lines = every(100, 6);
  const [f1, t1] = fitDuration(lines, 10, 10);            // 只有 6 秒
  assert.ok(lines[t1].end - lines[f1].start >= 20);
  const [f2, t2] = fitDuration(lines, 10, 40);            // 186 秒
  assert.equal(f2, 10);
  assert.ok(lines[t2].end - lines[f2].start <= 90);
  const [f3, t3] = fitDuration(lines, 99, 99);            // 在结尾，只能往前延
  assert.equal(t3, 99);
  assert.ok(f3 < 99);
});

test('去重：重叠超过一半的只留分数高的；按时间排序；数量有上限', () => {
  const kept = dedupe([
    { start: 100, end: 160, score: 70, id: 'a' }, { start: 110, end: 170, score: 90, id: 'b' },
    { start: 155, end: 215, score: 60, id: 'c' }, { start: 10, end: 50, score: 50, id: 'd' },
  ], 10);
  assert.deepEqual(kept.map((k) => k.id), ['d', 'b', 'c']);
  assert.equal(dedupe(Array.from({ length: 20 }, (_, i) => ({ start: i * 100, end: i * 100 + 40, score: i })), 5).length, 5);
  assert.equal(candidateLimit(60), 3);
  assert.equal(candidateLimit(3600), 8);
  assert.equal(candidateLimit(4 * 3600), 12);
});

test('字幕：中文按字数折成两行；时间换算成相对片段开头；特殊字符不破坏格式', () => {
  assert.deepEqual(wrapText('这款保温杯'), ['这款保温杯']);
  const wrapped = wrapText('这款保温杯用的是三一六不锈钢内胆，保温十二个小时没有问题');
  assert.equal(wrapped.length, 2);
  assert.ok(wrapped[0].endsWith('，'), '尽量在标点后断行');
  const ass = buildAss([{ start: 98, end: 103, text: '开头{\\b1}这句' }, { start: 103, end: 106, text: '中间' }, { start: 200, end: 205, text: '片段外' }], 100, 130, 'PingFang SC');
  assert.match(ass, /Dialogue: 0,0:00:00\.00,0:00:03\.00,Default,,0,0,0,,开头  b1 这句/);
  assert.match(ass, /Dialogue: 0,0:00:03\.00,0:00:06\.00/);
  assert.ok(!ass.includes('片段外'));
});

test('品牌名关键词：按中英文逗号、顿号、空格拆开，去空去重，超长的丢弃，最多 20 个', () => {
  assert.deepEqual(parseKeywords('韩束，金刚侠面膜、377 美白面膜,,韩束'), ['韩束', '金刚侠面膜', '377', '美白面膜']);
  assert.deepEqual(parseKeywords(['韩束', ' ', 42, '超'.repeat(21)]), ['韩束']);
  assert.equal(parseKeywords(Array.from({ length: 30 }, (_, i) => '词' + i)).length, 20);
  assert.deepEqual(parseKeywords(undefined), []);
});

test('字幕样式：每行垫半透明黑底（BorderStyle 3），压在原画面文字上也能看清', () => {
  const ass = buildAss([{ start: 1, end: 2, text: '你好' }], 0, 10, 'PingFang SC');
  const style = ass.split('\n').find((l) => l.startsWith('Style: Default'))!.split(',');
  assert.equal(style[15], '3', 'BorderStyle');
  assert.match(style[5], /^&H[0-9A-F]{2}000000$/, '底色为半透明黑');
});

test('关键词纠错：只接受把字数相同的错字换成关键词本身，其他修改一律丢弃', () => {
  const lines = [{ start: 0, end: 1, text: '就是我们的函数金刚侠面膜' }, { start: 1, end: 2, text: 'HS，函数，哎，函数' }, { start: 2, end: 3, text: '今天天气很好' }];
  const { lines: out, applied } = applyTermFixes(lines, ['韩束', '金刚侠面膜'], { fixes: [
    { line: 0, wrong: '函数', right: '韩束' },          // 接受
    { line: 1, wrong: '函数', right: '韩束' },          // 接受，这一行两处都换
    { line: 2, wrong: '天气', right: '韩束' },          // 原文没有错，但字数相同：模型乱改，按规则也会接受——所以提示词要求只改明显的错字
    { line: 2, wrong: '今天天气', right: '韩束' },      // 字数不同，丢弃
    { line: 0, wrong: '金刚侠', right: '金刚狼' },      // 不是关键词，丢弃
    { line: 9, wrong: '函数', right: '韩束' },          // 行号不存在，丢弃
    { line: 0, wrong: '不存在', right: '韩束' },        // 原文没有，丢弃
  ] });
  assert.equal(out[0].text, '就是我们的韩束金刚侠面膜');
  assert.equal(out[1].text, 'HS，韩束，哎，韩束');
  assert.equal(applied, 3);
  assert.equal(lines[0].text, '就是我们的函数金刚侠面膜', '不修改传入的原数组');
  assert.deepEqual(applyTermFixes(lines, ['韩束'], 'not json').applied, 0);
});
