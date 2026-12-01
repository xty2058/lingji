// 用真实的语音识别识别录像开头的一小段，检查接入是否正确、看一眼识别效果。只花这一小段的识别费用。
// 用法（在仓库根目录）：npm run asr:smoke -- <录像或音频路径> [秒数，默认 60]
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { classify } from '../detail/errors.ts';
import { createAsr } from './asr.ts';
import { createMedia } from './media.ts';

const [file, secondsArg] = process.argv.slice(2);
if (!file) { console.error('用法：npm run asr:smoke -- <录像或音频路径> [秒数，默认 60]'); process.exit(1); }
const seconds = Math.max(5, Math.min(280, Number(secondsArg) || 60));
const audio = join(mkdtempSync(join(tmpdir(), 'lingji-asr-')), 'audio.mp3');
try {
  await createMedia().extractAudio(resolve(process.env.INIT_CWD ?? '.', file), 0, seconds, audio);
} catch (err) { console.error(`抽取音频失败：${(err as Error).message}`); process.exit(1); }
console.log(`正在识别开头 ${seconds} 秒…`);
try {
  const started = Date.now();
  const lines = await createAsr(false).transcribe({ audio: readFileSync(audio), durationSec: seconds, timeoutMs: 180_000 });
  console.log(`完成，用时 ${Math.round((Date.now() - started) / 1000)} 秒，识别出 ${lines.length} 句：\n`);
  for (const l of lines) console.log(`[${l.start.toFixed(1)} – ${l.end.toFixed(1)}] ${l.text}`);
  if (lines.length === 0) console.log('（没有识别到讲话。如果这一段确实有人说话，说明接入有问题。）');
} catch (err) {
  // 只打印分类后的结果，不打印原始错误（里面可能带密钥）
  const info = classify(err);
  console.error(`失败：${info.code} ${info.message}`);
  process.exit(1);
}
