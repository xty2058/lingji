import { label } from '../metrics/registry.ts';
// 切片任务对外展示的内容。文件路径、访客标识这些内部信息不外传。
import type { ClipRun } from './types.ts';

const baseOf = (run: ClipRun) => `/bff/chats/${run.chatId}/clip-runs/${encodeURIComponent(run.toolCallId)}`;
const count = (items: Array<{ state: string }>) => items.filter((i) => i.state === 'done').length;

export function viewClipRun(run: ClipRun, sourceExpiresAt: string | null = null) {
  const base = baseOf(run);
  return {
    versionLabel: label(run), id: run.id, status: run.status, stage: run.stage, mock: run.mock, criteria: run.input.criteria, keywords: run.input.keywords ?? [],
    upload: run.upload ? { name: run.upload.name, size: run.upload.size, partSize: run.upload.partSize, partCount: run.upload.partCount, received: run.upload.received } : null,
    source: run.source ? { name: run.source.name, durationSec: run.source.durationSec, width: run.source.width, height: run.source.height, removed: !!run.source.removedAt, expiresAt: sourceExpiresAt } : null,
    progress: { chunksDone: count(run.chunks), chunksTotal: run.chunks.length, windowsDone: count(run.windows), windowsTotal: run.windows.length, clipsDone: count(run.clips), clipsTotal: run.clips.length },
    // 有请求发出后结果不明：继续时会重发，可能再次计费
    hasUncertain: [...run.chunks, ...run.windows].some((i) => i.state === 'uncertain'),
    candidates: run.candidates.map((c) => ({ id: c.id, start: c.start, end: c.end, title: c.title, kind: c.kind, product: c.product, reason: c.reason, score: c.score, selected: c.selected })),
    clips: run.clips.map((clip) => {
      const c = run.candidates.find((x) => x.id === clip.candidateId);
      return { versionLabel: label(run, clip.candidateId), id: clip.candidateId, state: clip.state, title: c?.title ?? '', start: c?.start ?? 0, end: c?.end ?? 0, error: clip.error ?? null, url: clip.state === 'done' ? `${base}/clips/${clip.candidateId}/video` : null };
    }),
    error: run.error ?? null,
    updatedAt: run.updatedAt,
  };
}

/** 资产页用的分组。 */
export function viewClipAssets(runs: ClipRun[]) {
  return runs.filter((run) => run.source && run.status !== 'CANCELED').map((run) => {
    const base = baseOf(run);
    return {
      versionLabel: label(run), id: run.id, chatId: run.chatId, type: 'live-clip' as const,
      productName: run.source!.name, status: run.status, mock: run.mock, pageCount: 0,
      createdAt: run.createdAt, updatedAt: run.updatedAt,
      images: [], sources: [], longImageUrl: null, zipUrl: null,
      videos: run.clips.filter((clip) => clip.state === 'done').map((clip) => {
        const c = run.candidates.find((x) => x.id === clip.candidateId);
        const url = `${base}/clips/${clip.candidateId}/video`;
        return { versionLabel: label(run, clip.candidateId), index: clip.candidateId, deliveryReady: true, url, downloadUrl: `${url}?download=1`, durationSec: c ? Math.round(c.end - c.start) : null, ratio: '9:16', title: c?.title ?? '' };
      }),
    };
  });
}
