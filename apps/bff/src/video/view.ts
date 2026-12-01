import { label } from '../metrics/registry.ts';
// 视频任务对外展示的内容。请求账本、文件路径、访客标识这些内部信息不外传。
import { estimateUnits, type VideoRun } from './types.ts';

const baseOf = (run: VideoRun) => run.chatId === null ? `/bff/similar/${run.id}` : `/bff/chats/${run.chatId}/video-runs/${encodeURIComponent(run.toolCallId)}`;

export function viewVideoRun(run: VideoRun) {
  const base = baseOf(run);
  return {
    versionLabel: label(run), id: run.id,
    status: run.status,
    mock: run.mock,
    title: run.input.title,
    description: run.input.description,
    settings: run.settings,
    estimatedUnits: estimateUnits(run.settings),
    billedUnits: run.billedUnits ?? null,
    // 上游已经受理或可能已受理：这时继续只会查询
    submitted: !!run.request && run.request.state !== 'rejected',
    sources: run.sourceImages.map((_, i) => ({ url: `${base}/sources/${i}`, thumbUrl: `${base}/sources/${i}/thumb` })),
    videoUrl: run.file ? `${base}/video` : null,
    durationSec: run.durationSec ?? null,
    error: run.error ?? null,
    updatedAt: run.updatedAt,
  };
}

/** 资产页用的分组，字段和智能商详的分组对齐。 */
export function viewVideoAssets(runs: VideoRun[]) {
  return runs.filter((run) => run.status !== 'CANCELED').map((run) => {
    const base = baseOf(run);
    return {
      versionLabel: label(run), id: run.id, chatId: run.chatId, type: 'product-video' as const,
      referenceTitle: run.reference?.title, inspirationId: run.reference?.inspirationId,
      productName: run.input.title || '未命名商品', status: run.status, mock: run.mock, pageCount: 0,
      createdAt: run.createdAt, updatedAt: run.updatedAt,
      images: [],
      sources: run.sourceImages.map((_, i) => ({ index: i, url: `${base}/sources/${i}`, thumbUrl: `${base}/sources/${i}/thumb` })),
      longImageUrl: null, zipUrl: null,
      videos: run.file ? [{ index: 0, deliveryReady: run.status === 'COMPLETED', url: `${base}/video`, downloadUrl: `${base}/video?download=1`, durationSec: run.durationSec ?? null, ratio: run.settings.ratio, title: '' }] : [],
    };
  });
}
