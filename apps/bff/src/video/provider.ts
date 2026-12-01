// 视频模型接入层。流程只依赖 VideoModel 这个接口；以后换成"自己拼镜头"或别家模型，只改这里。
// 约定：submit 只发一次，绝不自动重试。提交后结果不明时由上层凭编号查询。
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ModelFormatError, ModelHttpError, NotConfiguredError } from '../detail/errors.ts';
import { download, post } from '../detail/models.ts';
import type { VideoSettings } from './types.ts';

export type VideoQuery =
  | { state: 'processing' }
  | { state: 'succeeded'; data: Buffer; durationSec?: number; billedUnits?: number }
  | { state: 'failed'; message: string }
  | { state: 'not_found' };   // 上游没有这个任务：当初的提交没有送达

export interface VideoModel {
  mock: boolean;
  submit(req: { requestId: string; title: string; description: string; images: Buffer[]; settings: VideoSettings }): Promise<{ taskId: string }>;
  /** 查询任务。只查询，不产生新的计费。 */
  query(id: { taskId?: string; requestId: string }): Promise<VideoQuery>;
}

// ---------- 可灵「商品成片」 ----------
// 文档：https://klingai.com/document-api/api/ecommerce-replication/goods-studio
// 同时兼容实测对象和文档示例数组。

class KlingGoodsStudio implements VideoModel {
  mock = false;

  #endpoint() {
    // 和图片用的是同一个可灵账号，没有单独配置时沿用图片的密钥
    const apiKey = process.env.VIDEO_API_KEY || process.env.IMAGE_API_KEY;
    if (!apiKey) throw new NotConfiguredError('视频生成模型');
    return { apiKey, baseUrl: (process.env.VIDEO_BASE_URL || process.env.IMAGE_BASE_URL || 'https://api-beijing.klingai.com').replace(/\/+$/, '') };
  }

  async submit(req: Parameters<VideoModel['submit']>[0]): Promise<{ taskId: string }> {
    const ep = this.#endpoint();
    const created = await post(`${ep.baseUrl}/solutions/e-commerce/goods_studio`, ep.apiKey, JSON.stringify({
      contents: [
        // 图片直接传 base64，不带 data: 前缀（可灵的约定）
        ...req.images.slice(0, 5).map((image) => ({ type: 'ref_image', url: image.toString('base64') })),
        { type: 'goods_title', text: req.title.slice(0, 200) },
        ...(req.description ? [{ type: 'goods_description', text: req.description.slice(0, 2000) }] : []),
      ],
      settings: { resolution: req.settings.resolution, aspect_ratio: req.settings.ratio, duration: req.settings.duration },
      options: { external_task_id: req.requestId, watermark: { enabled: false } },
    }), 60_000);
    // HTTP 200 但业务码不是 0，也是被拒绝
    if (created?.code !== 0) throw new ModelHttpError(400, created?.code, typeof created?.message === 'string' ? created.message.slice(0, 160) : undefined);
    const taskId = created.data?.task_id ?? created.data?.id;
    if (!taskId) throw new ModelFormatError('可灵没有返回任务编号');
    return { taskId: String(taskId) };
  }

  async query(id: { taskId?: string; requestId: string }): Promise<VideoQuery> {
    const ep = this.#endpoint();
    const param = id.taskId ? `task_ids=${encodeURIComponent(id.taskId)}` : `external_task_ids=${encodeURIComponent(id.requestId)}`;
    const res = await fetch(`${ep.baseUrl}/solutions?${param}`, { headers: { Authorization: `Bearer ${ep.apiKey}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(30_000) });
    const body: any = await res.json().catch(() => null);
    // 只有可灵明确说没有这个任务，才认定提交没有送达
    const saysNotFound = (body?.code === 1201 || body?.code === 1203) && /not found/i.test(String(body?.message ?? ''));
    if (saysNotFound || (body?.code === 0 && Array.isArray(body.data) && body.data.length === 0)) return { state: 'not_found' };
    if (!res.ok || body?.code !== 0) throw new ModelHttpError(res.status, body?.code, typeof body?.message === 'string' ? body.message.slice(0, 160) : undefined);
    const task = Array.isArray(body.data) ? body.data[0] : body.data;
    if (task?.status === 'failed') return { state: 'failed', message: typeof task.message === 'string' ? task.message.slice(0, 200) : '可灵任务失败' };
    if (!['succeed', 'succeeded'].includes(task?.status)) return { state: 'processing' };
    const output = (task.outputs ?? []).find((o: any) => o?.type === 'video' && typeof o.url === 'string');
    if (!output || !/^https:\/\//.test(output.url)) return { state: 'failed', message: '可灵任务成功但没有返回视频' };
    const units = (task.billing ?? []).filter((b: any) => b?.charge_type === 'unit').reduce((sum: number, b: any) => sum + (Number(b.amount) || 0), 0);
    return { state: 'succeeded', data: await download(output.url), durationSec: Number(output.duration) || undefined, billedUnits: units || undefined };
  }
}

// ---------- 演示模式 ----------
// 不调用任何外部服务，拿本机的一条占位视频当结果，用来检查流程和界面。

export class MockVideo implements VideoModel {
  mock = true;
  #tasks = new Map<string, number>();
  async submit(req: Parameters<VideoModel['submit']>[0]) {
    this.#tasks.set(req.requestId, Date.now());
    return { taskId: `mock-${req.requestId}` };
  }
  async query(id: { taskId?: string; requestId: string }): Promise<VideoQuery> {
    const started = this.#tasks.get(id.requestId);
    if (started && Date.now() - started < 4000) return { state: 'processing' };
    const dir = join(import.meta.dirname, '..', '..', '..', 'web', 'public', 'brand', 'inspiration-video');
    try {
      const file = readdirSync(dir).filter((f) => f.endsWith('.mp4')).sort()[0];
      return { state: 'succeeded', data: readFileSync(join(dir, file)) };
    } catch { return { state: 'failed', message: '演示模式需要本机的占位视频（apps/web/public/brand/inspiration-video/），没有找到' }; }
  }
}

export function createVideoModel(): VideoModel {
  return process.env.VIDEO_MOCK === '1' || process.env.DETAIL_MOCK === '1' ? new MockVideo() : new KlingGoodsStudio();
}
