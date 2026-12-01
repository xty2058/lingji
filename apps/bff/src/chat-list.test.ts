import assert from 'node:assert/strict';
import test from 'node:test';
import { viewChatList } from './chat-list.ts';
import type { ClipRun } from './clip/types.ts';
import type { VideoRun } from './video/types.ts';

test('会话列表只补充资产接口遗漏的任务，并保留原字段和顺序', () => {
  const older = '2026-11-19T10:00:00.000Z';
  const newer = '2026-11-20T10:00:00.000Z';
  const video: VideoRun = {
    id: 'video-run', toolCallId: 'video call', chatId: 'video-chat', visitorId: 'visitor', mock: false,
    status: 'CANCELED', input: { title: '商品', description: '' }, settings: { ratio: '9:16', resolution: '720p', duration: 15 },
    sourceImages: ['private-product.png'], submitCount: 0, createdAt: older, updatedAt: older,
  };
  const clip: ClipRun = {
    id: 'clip-run', toolCallId: 'clip-call', chatId: 'clip-chat', visitorId: 'visitor', mock: false,
    status: 'WAITING_UPLOAD', stage: 'UPLOAD', input: { criteria: '', requirements: '' },
    chunks: [], lineCount: 0, windows: [], found: [], candidates: [], clips: [], retryAuthorized: false,
    createdAt: newer, updatedAt: newer,
  };
  const source = { file: 'private-recording.mp4', name: '直播回放', durationSec: 60, width: 1920, height: 1080 };
  const chats = ['clip-chat', 'video-chat', 'asset-chat', 'plain-chat'].map((chatId, i) => ({ chatId, title: `会话${i}`, updatedAt: 100 - i }));
  assert.deepEqual(viewChatList(chats, [
    video,
    { ...video, chatId: 'clip-chat' },
    { ...video, chatId: 'asset-chat', status: 'COMPLETED' },
    { ...video, chatId: 'unlisted-chat' },
  ], [
    clip,
    { ...clip, chatId: 'asset-chat', status: 'COMPLETED', stage: 'DONE', source },
    { ...clip, chatId: 'video-chat', status: 'CANCELED', source, createdAt: '2026-11-18T10:00:00.000Z' },
  ]), [
    { id: 'clip-chat', title: '会话0', updatedAt: 100, taskFallback: { type: 'live-clip', status: 'WAITING_UPLOAD', createdAt: newer } },
    {
      id: 'video-chat', title: '会话1', updatedAt: 99,
      taskFallback: { type: 'product-video', status: 'CANCELED', createdAt: older, thumbUrl: '/bff/chats/video-chat/video-runs/video%20call/sources/0/thumb' },
    },
    { id: 'asset-chat', title: '会话2', updatedAt: 98 },
    { id: 'plain-chat', title: '会话3', updatedAt: 97 },
  ]);
});
