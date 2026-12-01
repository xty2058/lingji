import type { ClipRun } from './clip/types.ts';
import type { VideoRun } from './video/types.ts';
import { viewVideoRun } from './video/view.ts';

type ChatListEntry = { chatId: string; title: string; updatedAt: number };
type TaskFallback = {
  type: 'product-video' | 'live-clip';
  status: string;
  createdAt: string;
  thumbUrl?: string;
};

/** 补充资产列表未覆盖的任务，每个会话只需要其中最新的一项。 */
export function viewChatList(chats: ChatListEntry[], videos: VideoRun[], clips: ClipRun[]) {
  const fallbacks = new Map<string, TaskFallback>();
  const add = (chatId: string, task: TaskFallback) => {
    const previous = fallbacks.get(chatId);
    if (!previous || previous.createdAt < task.createdAt) fallbacks.set(chatId, task);
  };

  for (const run of videos) {
    if (!run.chatId || run.status !== 'CANCELED') continue;
    const thumbUrl = viewVideoRun(run).sources[0]?.thumbUrl;
    add(run.chatId, { type: 'product-video', status: run.status, createdAt: run.createdAt, thumbUrl });
  }
  for (const run of clips) {
    if (run.source && run.status !== 'CANCELED') continue;
    add(run.chatId, { type: 'live-clip', status: run.status, createdAt: run.createdAt });
  }

  return chats.map(({ chatId, title, updatedAt }) => {
    const taskFallback = fallbacks.get(chatId);
    return { id: chatId, title, updatedAt, ...(taskFallback && { taskFallback }) };
  });
}
