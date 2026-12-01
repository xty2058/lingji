// 读取一个会话的历史事件，转成前端对话库（AI SDK UIMessage）的消息格式。
import type { DshClient } from './dsh-client.ts';

type Part = { type: string; [key: string]: unknown };
interface UIMessage { id: string; role: 'user' | 'assistant'; parts: Part[] }

const FEATURE_PREFIX = /^\[功能：([^\]]+)\]\s*/;
// 发给 Agent 的任务动态，不是访客说的话
const DIGEST_BLOCK = /^\[任务动态\][\s\S]*?\[\/任务动态\]\s*/;

function parseJson(text: string): unknown { try { return JSON.parse(text); } catch { return text; } }

/** 历史里的图片是附件引用；给前端一个经过 BFF 校验的地址，而不是把图片数据塞进消息。 */
export type AttachmentUrl = (attachmentId: string) => string;

export function recordsToMessages(records: any[], attachmentUrl: AttachmentUrl = () => ''): UIMessage[] {
  const messages: UIMessage[] = [];
  let assistant: UIMessage | null = null;
  const tools = new Map<string, Part>();

  for (const record of records) {
    const event = record?.event;
    if (record?.type !== 'event' || !event) continue;
    const data = event.data ?? {};

    if (event.type === 'user/message') {
      // dsh 还会以 user 身份注入运行环境说明，那些不是访客说的话
      if (data.source?.kind !== 'user') continue;
      const parts: Part[] = [];
      let feature: string | undefined;
      for (const c of data.content ?? []) {
        if (c.type === 'text') {
          const body = c.text.replace(DIGEST_BLOCK, '');
          const m = FEATURE_PREFIX.exec(body);
          if (m) feature = m[1];
          const text = body.replace(FEATURE_PREFIX, '');
          if (text) parts.push({ type: 'text', text });
        } else if (c.type === 'image' && c.attachment?.attachmentId) {
          const a = c.attachment;
          parts.push({ type: 'file', mediaType: a.mediaType, url: attachmentUrl(a.attachmentId), ...(a.name ? { filename: a.name } : {}) });
        }
      }
      messages.push({ id: data.id ?? `u-${event.seq}`, role: 'user', parts, ...(feature ? { metadata: { feature } } : {}) } as UIMessage);
      assistant = null;
      continue;
    }

    const ensureAssistant = () => {
      if (!assistant) { assistant = { id: `a-${event.seq}`, role: 'assistant', parts: [] }; messages.push(assistant); }
      return assistant;
    };

    if (event.type === 'assistant/message') {
      const a = ensureAssistant();
      a.parts.push({ type: 'step-start' });
      for (const c of data.message?.content ?? []) {
        if (c.type === 'text' && c.text) a.parts.push({ type: 'text', text: c.text, state: 'done' });
        else if (c.type === 'tool-call') {
          const part: Part = { type: `tool-${c.name}`, toolCallId: c.id, state: 'input-available', input: parseJson(c.arguments ?? '{}') };
          tools.set(c.id, part);
          a.parts.push(part);
        }
      }
    } else if (event.type === 'tool/result') {
      const msg = data.message ?? {};
      const part = tools.get(msg.toolCallId ?? msg.source?.callId);
      if (!part) continue;
      const text = (msg.content ?? []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('');
      if (msg.isError) Object.assign(part, { state: 'output-error', errorText: text });
      else Object.assign(part, { state: 'output-available', output: parseJson(text) });
    }
  }
  return messages;
}

async function loadRecords(dsh: DshClient, sessionId: string): Promise<any[]> {
  // 目前只取第一页。长会话的翻页（hasMore）还没处理。
  const page = await dsh.rpc<{ records: any[]; hasMore: boolean }>('session/page', { request: { address: { kind: 'session', sessionId } } });
  return page.records ?? [];
}

export async function loadHistory(dsh: DshClient, sessionId: string, attachmentUrl: AttachmentUrl): Promise<UIMessage[]> {
  return recordsToMessages(await loadRecords(dsh, sessionId), attachmentUrl);
}

/**
 * 读取会话里的一张图片。
 * dsh 的附件接口不检查图片属于哪个会话，所以这里先确认该附件确实出现在这个会话的用户消息里。
 */
export async function loadAttachment(dsh: DshClient, sessionId: string, attachmentId: string): Promise<{ mediaType: string; data: Buffer } | null> {
  for (const record of await loadRecords(dsh, sessionId)) {
    const event = record?.event;
    if (event?.type !== 'user/message' || event.data?.source?.kind !== 'user') continue;
    for (const c of event.data.content ?? []) {
      if (c.type !== 'image' || c.attachment?.attachmentId !== attachmentId) continue;
      const value = await dsh.rpc<{ attachment: { mediaType: string }; data: string }>('session/attachment', { request: { sessionId, attachment: c.attachment } });
      return { mediaType: value.attachment.mediaType, data: Buffer.from(value.data, 'base64') };
    }
  }
  return null;
}

/** 取会话里用户最近上传的几张图片（最新的在前），作为商品原图。 */
export async function loadRecentImages(dsh: DshClient, sessionId: string, max: number, chronological = false): Promise<Buffer[]> {
  const refs: any[] = [];
  const records = await loadRecords(dsh, sessionId);
  for (let i = records.length - 1; i >= 0 && refs.length < max; i -= 1) {
    const event = records[i]?.event;
    if (event?.type !== 'user/message' || event.data?.source?.kind !== 'user') continue;
    for (const c of chronological ? [...event.data.content ?? []].reverse() : event.data.content ?? []) {
      if (c.type === 'image' && c.attachment?.attachmentId && refs.length < max) refs.push(c.attachment);
    }
  }
  const images: Buffer[] = [];
  for (const attachment of chronological ? refs.reverse() : refs) {
    const value = await dsh.rpc<{ data: string }>('session/attachment', { request: { sessionId, attachment } });
    images.push(Buffer.from(value.data, 'base64'));
  }
  return images;
}
