// 对话相关的前端工具：和 BFF 的通信、首页带过来的草稿、历史会话。
import { DefaultChatTransport, type FileUIPart, type UIMessage } from 'ai';
import { features, type FeatureKey } from '../config/features';
import { readJson, apiFetch, UnauthorizedError } from './api';

export interface Draft {
  text: string;
  feature: FeatureKey | null;
  images: File[];
}

export type CreatePrefill = Pick<Draft, 'text' | 'feature'>;

export interface ChatTaskSummary { type: FeatureKey | 'tool'; status: string; createdAt: string; thumbUrl?: string }
export interface ChatSummary { id: string; title: string; updatedAt: number; taskFallback?: ChatTaskSummary }
export type ChatMessage = UIMessage<{ feature?: string }>;

export const transport = new DefaultChatTransport<ChatMessage>({ api: '/bff/chat', credentials: 'same-origin', fetch: apiFetch });

export const newChatId = () => crypto.randomUUID();
export const featureTitle = (key: FeatureKey | null) => features.find((f) => f.key === key)?.title;

// 首页提交后跳到对话页，草稿（含图片文件）放在内存里带过去，取一次即删
const pending = new Map<string, Draft>();
export const stashDraft = (chatId: string, draft: Draft) => { pending.set(chatId, draft); };
export const hasDraft = (chatId: string) => pending.has(chatId);
export const takeDraft = (chatId: string) => { const d = pending.get(chatId); pending.delete(chatId); return d; };

export function fileToPart(file: File): Promise<FileUIPart> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ type: 'file', mediaType: file.type, filename: file.name, url: String(reader.result) });
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** 历史消息；会话不存在时返回 null，没有邀请码时抛 UnauthorizedError。 */
export async function fetchHistory(chatId: string): Promise<{ title: string; messages: ChatMessage[] } | null> {
  const res = await apiFetch(`/bff/chats/${chatId}`);
  if (res.status === 401) throw new UnauthorizedError();
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('加载历史消息失败');
  return readJson(res);
}

export async function fetchChats(): Promise<ChatSummary[]> {
  const res = await apiFetch('/bff/chats');
  if (res.status === 401) return [];
  if (!res.ok) throw new Error('加载会话列表失败');
  return (await readJson(res)).chats as ChatSummary[];
}
