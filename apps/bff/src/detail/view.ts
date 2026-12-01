import { label } from '../metrics/registry.ts';
// 任务对外展示的内容。只给界面需要的字段：请求账本、文件路径、访客标识这些内部信息不外传。
import type { DetailRun } from './types.ts';

export function viewRun(run: DetailRun, base: string) {
  const waitingPrompts = run.status === 'WAITING_PROMPTS';
  return {
    versionLabel: label(run), id: run.id,
    status: run.status,
    stage: run.stage,
    mock: run.mock,
    productName: run.plan?.productName ?? run.input.product,
    facts: run.plan?.facts ?? [],
    concept: run.artDirection?.concept ?? '',
    questions: run.status === 'WAITING_INPUT' ? run.plan?.missingFields ?? [] : [],
    // 画面描述只在待确认时给出，方便用户修改；确认之后界面只需要标题和文案
    pages: (run.pages ?? []).map((p) => ({ kind: p.kind, title: p.title, copy: p.copy, ...(waitingPrompts ? { prompt: p.prompt } : {}) })),
    images: run.images.map((image, i) => ({
      state: image.state,
      url: image.file ? `${base}/images/${i}?v=${image.version}` : null,
      error: image.error ? { code: image.error.code, message: image.error.message } : null,
      review: image.review ?? null,
    })),
    setReview: run.setReview ?? null,
    // Agent 提出、等用户确认的修改
    proposals: (run.proposals ?? []).map((p) => ({ id: p.id, page: p.page, title: run.pages?.[p.page]?.title ?? '', currentCopy: run.pages?.[p.page]?.copy ?? [], copy: p.copy ?? null, promptChanged: !!p.prompt })),
    longImageUrl: run.images.length > 1 && run.images.every((image) => image.file) ? `${base}/long-image?v=${run.images.map((image) => image.version).join('.')}` : null,
    error: run.error ?? null,
    updatedAt: run.updatedAt,
  };
}

/** 资产页用的列表：每个任务一组，带它的生成图和商品原图。 */
export function viewAssets(runs: DetailRun[]) {
  return runs.map((run) => {
    const base = `/bff/chats/${run.chatId}/detail-runs/${encodeURIComponent(run.toolCallId)}`;
    const images = run.images.flatMap((image, i) => (image.file ? [{
      index: i,
      deliveryReady: ['generated', 'checked'].includes(image.state) && run.status !== 'CANCELED',
      title: run.pages?.[i]?.title ?? `第 ${i + 1} 张`,
      url: `${base}/images/${i}?v=${image.version}`,
      thumbUrl: `${base}/images/${i}/thumb?v=${image.version}`,
      downloadName: `${String(i + 1).padStart(2, '0')}.png`,
      // true 通过、false 有问题、null 没检查
      passed: image.review ? image.review.passed : null,
    }] : []));
    return {
      versionLabel: label(run), id: run.id,
      chatId: run.chatId,
      type: 'product-detail' as const,
      productName: run.plan?.productName || run.input.product || '未命名商品',
      status: run.status,
      mock: run.mock,
      pageCount: run.pages?.length ?? 0,
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
      images,
      sources: run.sourceImages.map((_, i) => ({ index: i, url: `${base}/sources/${i}`, thumbUrl: `${base}/sources/${i}/thumb` })),
      longImageUrl: images.length > 1 && images.length === run.images.length ? `${base}/long-image?v=${run.images.map((image) => image.version).join('.')}` : null,
      zipUrl: images.length > 0 ? `${base}/zip?v=${run.images.map((image) => image.version).join('.')}` : null,
      videos: [],
    };
  });
}
