// 语音识别接入层。流程只依赖 AsrModel 接口。
// 默认用阿里云百炼的千问语音识别（qwen-audio-3.1-asr-flash）：同步接口、可以直接传音频数据、返回每句话的时间。
// 注意：常见的 qwen3-asr-flash 同步调用不返回时间，没法用来切片；带时间的文件转写接口要求音频有公网地址。
// 约定：每次请求只发一次，不自动重试；是否重发由上层决定。
import { ModelFormatError, ModelHttpError, NotConfiguredError } from '../detail/errors.ts';
import { post } from '../detail/models.ts';
import type { Line } from './types.ts';

export interface AsrModel {
  /** 识别一段音频（mp3）。返回的时间是相对这段音频开头的秒数。 */
  /** hotwords：品牌名、商品名等，支持的供应商会优先识别成这些词。 */
  transcribe(req: { audio: Buffer; durationSec: number; timeoutMs: number; hotwords?: string[] }): Promise<Line[]>;
}

// ---------- 千问语音识别 ----------
// 文档：https://help.aliyun.com/zh/model-studio/qwen-audio-asr-http-api
// 已用真实密钥验证过（2026-11-20）。用流式接收：结果分多次推送，最后一次最完整。

interface Word { start: number; end: number; text: string; punctuation: string }

/**
 * 从千问的一条结果里收集词。
 * 实测：它返回的"句子"是越攒越长的整段（每次推送都从头开始、文字越来越多），不能直接当一句用；
 * 但每个词都带起止时间，所以按词收集，之后自己按标点切句。同一个词多次出现时以最后一次为准。
 */
export function collectQwenWords(output: any, into: Map<number, Word>) {
  const list = Array.isArray(output?.sentences) ? output.sentences : output?.sentence ? [output.sentence] : [];
  for (const s of list) {
    for (const w of Array.isArray(s?.words) ? s.words : []) {
      const begin = Number(w?.begin_time);
      const end = Number(w?.end_time);
      if (!Number.isFinite(begin) || !Number.isFinite(end) || typeof w?.text !== 'string') continue;
      into.set(begin, { start: begin / 1000, end: end / 1000, text: w.text, punctuation: typeof w.punctuation === 'string' ? w.punctuation : '' });
    }
  }
}

/** 把带时间的词拼成一句一句的字幕：遇到句号问号感叹号就断；句子太长时在逗号处断；实在太长就硬断。 */
export function wordsToLines(words: Word[], softLen = 12, hardLen = 26): Line[] {
  const lines: Line[] = [];
  let text = '';
  let start = 0;
  let end = 0;
  const flush = () => {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (clean && end > start) lines.push({ start, end, text: clean });
    text = '';
  };
  for (const w of [...words].sort((a, b) => a.start - b.start)) {
    if (!text.trim()) start = w.start;
    text += w.text + w.punctuation;
    end = Math.max(end, w.end);
    const len = Array.from(text.trim()).length;
    if (/[。！？!?；;]/.test(w.punctuation) || (len >= softLen && /[，,、：:]/.test(w.punctuation)) || len >= hardLen) flush();
  }
  flush();
  return lines;
}

class QwenAsr implements AsrModel {
  async transcribe(req: Parameters<AsrModel['transcribe']>[0]): Promise<Line[]> {
    const apiKey = process.env.ASR_API_KEY;
    if (!apiKey) throw new NotConfiguredError('语音识别');
    const baseUrl = (process.env.ASR_BASE_URL || 'https://dashscope.aliyuncs.com').replace(/\/+$/, '');
    const res = await fetch(`${baseUrl}/api/v1/services/aigc/multimodal-generation/generation`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'X-DashScope-SSE': 'enable' },
      body: JSON.stringify({
        model: process.env.ASR_MODEL || 'qwen-audio-3.1-asr-flash',
        input: { messages: [{ role: 'user', content: [{ type: 'input_audio', input_audio: { data: `data:audio/mpeg;base64,${req.audio.toString('base64')}` } }] }] },
        // 即时热词：文档 https://help.aliyun.com/zh/model-studio/qwen-audio-asr-http-api 的 parameters.vocabulary，权重 1–5。
        // 2026-11-26 实测：同一段录音不带热词时「韩束」被识别成「函数」「韩树」，带上 {"韩束":5} 后全部正确。
        parameters: { format: 'mp3', sample_rate: '16000', language_hints: ['zh'], ...(req.hotwords?.length ? { vocabulary: Object.fromEntries(req.hotwords.map((w) => [w, 5])) } : {}) },
      }),
      signal: AbortSignal.timeout(req.timeoutMs),
    });
    const body = await res.text();
    if (!res.ok) {
      let info: any = null;
      try { info = JSON.parse(body); } catch { /* 不是 JSON */ }
      // 实测：这一段没人说话时千问返回 400 和这个说明。这是正常情况，不算失败
      if (/ASR_RESPONSE_HAVE_NO_WORDS/.test(`${info?.code} ${info?.message}`)) return [];
      throw new ModelHttpError(res.status, typeof info?.code === 'string' ? info.code : undefined, typeof info?.message === 'string' ? info.message.slice(0, 160) : undefined);
    }
    const words = new Map<number, Word>();
    let events = 0;
    const take = (raw: string) => {
      let data: any;
      try { data = JSON.parse(raw); } catch { return; }
      events += 1;
      // 流式过程中出错：结果里带 code 而没有 output
      // 实测：没人说话时是以这种方式报的（状态码 200，流里带错误）
      if (/ASR_RESPONSE_HAVE_NO_WORDS/.test(`${data?.code} ${data?.message}`)) return;
      if (data?.code && !data.output) throw new ModelHttpError(400, String(data.code), typeof data.message === 'string' ? data.message.slice(0, 160) : undefined);
      collectQwenWords(data?.output, words);
    };
    if ((res.headers.get('content-type') ?? '').includes('text/event-stream')) {
      for (const line of body.split(/\r?\n/)) if (line.startsWith('data:')) take(line.slice(5));
    } else take(body);
    if (events === 0) throw new ModelFormatError('语音识别没有返回结果');
    // 一句话都没识别到是正常情况（这一段没人说话），返回空
    return wordsToLines([...words.values()]);
  }
}

// ---------- OpenAI 兼容的转写接口（备用，ASR_STYLE=openai） ----------

class OpenAiCompatibleAsr implements AsrModel {
  async transcribe(req: Parameters<AsrModel['transcribe']>[0]): Promise<Line[]> {
    const baseUrl = process.env.ASR_BASE_URL;
    const apiKey = process.env.ASR_API_KEY;
    const model = process.env.ASR_MODEL;
    if (!baseUrl || !apiKey || !model) throw new NotConfiguredError('语音识别');
    const form = new FormData();
    form.set('model', model);
    form.set('language', 'zh');
    form.set('response_format', 'verbose_json');
    form.set('file', new Blob([new Uint8Array(req.audio)], { type: 'audio/mpeg' }), 'audio.mp3');
    const data = await post(`${baseUrl.replace(/\/+$/, '')}/audio/transcriptions`, apiKey, form, req.timeoutMs);
    if (!Array.isArray(data?.segments)) throw new ModelFormatError('语音识别没有返回带时间的分句');
    return data.segments
      .map((s: any) => ({ start: Number(s?.start), end: Number(s?.end), text: String(s?.text ?? '') }))
      .filter((s: Line) => Number.isFinite(s.start) && Number.isFinite(s.end));
  }
}

// 演示模式：不调用任何服务，按时间均匀地编一段带货讲解，用来检查流程和界面
const SCRIPT = [
  '欢迎新进直播间的宝宝们', '今天给大家带来这款保温杯', '很多姐妹说冬天出门水一会儿就凉了', '这款用的是三一六不锈钢内胆', '早上装的热水到晚上还是烫的',
  '我现在给大家倒一杯看一下', '你看这个热气还在冒', '杯盖是一键弹开的单手就能喝', '容量是五百毫升放包里刚刚好', '平时店里卖一百二十九',
  '今天直播间到手价只要七十九', '还送一个杯刷和杯套', '库存只有两百单拍完就下架', '想要的宝宝现在点一号链接', '三二一上链接别犹豫',
  '已经拍到的宝宝扣个已拍', '没抢到的我再去申请加一点库存', '接下来看第二款这个焖烧杯',
];

class MockAsr implements AsrModel {
  async transcribe(req: Parameters<AsrModel['transcribe']>[0]): Promise<Line[]> {
    await new Promise((r) => setTimeout(r, 300));
    const lines: Line[] = [];
    for (let t = 0, i = 0; t + 4 <= req.durationSec; t += 5, i += 1) lines.push({ start: t, end: t + 4.5, text: SCRIPT[i % SCRIPT.length] });
    return lines;
  }
}

export function createAsr(mock: boolean): AsrModel {
  if (mock) return new MockAsr();
  return process.env.ASR_STYLE === 'openai' ? new OpenAiCompatibleAsr() : new QwenAsr();
}

export const CLIP_SYSTEM = `你是直播带货的切片编导。给你一段直播的逐字稿，每行格式是「行号|时间|文本」。请挑出最值得剪成短视频的片段。只返回一个 JSON 对象，不要任何解释。
什么样的片段值得剪：
- 把一个商品的卖点讲清楚了（kind 填 卖点）
- 报价、对比原价、说明赠品和优惠（kind 填 价格）
- 现场演示或试用商品（kind 填 演示）
- 库存紧张、限时、催促下单（kind 填 催单）
- 讲出了买家的痛点和使用场景（kind 填 痛点）
要求：
- 每个片段必须是连续的行，从一句完整的话开始、到一句完整的话结束，单独拿出来能看懂，时长 20 到 90 秒。
- 只用行号表示范围：start_line 和 end_line 都必须是逐字稿里出现过的行号。不要自己写时间。
- 不要挑寒暄、等人、重复念评论、和商品无关的闲聊。
- 片段之间不要重叠。最多挑 maxClips 个，宁缺毋滥；没有合适的就返回空数组。
- title 是 15 个字以内的中文短标题，只能用逐字稿里出现过的信息，不编造价格和功效。product 是这个片段讲的商品名，不确定就留空。
- reason 用一句话说明为什么值得剪。score 是 0 到 100 的推荐分。
- 如果输入里有 criteria，那是商家对想要片段的要求，优先满足。
返回格式：{"clips":[{"start_line":0,"end_line":0,"title":"","kind":"卖点","product":"","reason":"","score":0}]}`;
