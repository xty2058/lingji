// 访客与会话的归属记录。dsh 自己不区分访客，谁能看哪个会话全靠这里把关。
// 目前存成一个 JSON 文件；上线前换成数据库。
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config.ts';

export interface ChatRecord {
  chatId: string;      // 前端的会话 id
  visitorId: string;
  sessionId: string;   // dsh 的会话 id
  title: string;
  createdAt: number;
  updatedAt: number;
}

const file = join(config.dataDir, 'chats.json');
let chats: Record<string, ChatRecord> = {};
try { chats = JSON.parse(readFileSync(file, 'utf8')); } catch { /* 首次运行 */ }

function save() {
  mkdirSync(config.dataDir, { recursive: true });
  const tmp = file + '.tmp';
  writeFileSync(tmp, JSON.stringify(chats, null, 1));
  renameSync(tmp, file);
}

export const store = {
  /** 只返回属于该访客的会话；别人的会话一律当作不存在。 */
  get(chatId: string, visitorId: string): ChatRecord | undefined {
    const c = chats[chatId];
    return c && c.visitorId === visitorId ? c : undefined;
  },
  exists(chatId: string): boolean { return chatId in chats; },
  /** 引擎里的工具回头找中间层时，只知道引擎的会话编号。 */
  bySession(sessionId: string): ChatRecord | undefined { return Object.values(chats).find((c) => c.sessionId === sessionId); },
  list(visitorId: string): ChatRecord[] {
    return Object.values(chats).filter((c) => c.visitorId === visitorId).sort((a, b) => b.updatedAt - a.updatedAt);
  },
  put(record: ChatRecord) { chats[record.chatId] = record; save(); },
  touch(chatId: string) { const c = chats[chatId]; if (c) { c.updatedAt = Date.now(); save(); } },
};
