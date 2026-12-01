// 商品成片任务的数据结构。
// 目前走可灵的「商品成片」一键出片接口：传商品图、标题、描述，直接返回成片。
// 失败与计费的处理沿用智能商详的原则：先记账再发请求、结果不明时先查询、不自动重复提交。

export type VideoStatus =
  | 'WAITING_CONFIRM'  // 等用户确认规格和费用。确认之前不会调用视频模型
  | 'RUNNING'
  | 'COMPLETED'
  | 'FAILED'           // 没有产出，可以重试（不会重复计费）
  | 'INTERRUPTED'      // 上游可能还在生成，或者查询中断：点继续只会查询，不会重新提交
  | 'CANCELED';

export interface VideoSettings {
  duration: 15 | 30 | 60;
  ratio: '9:16' | '1:1' | '16:9';
  resolution: '720p' | '1080p';
}

export interface VideoRequest {
  requestId: string;   // 我们自己的编号，提交时带给上游，之后可凭它查询
  taskId?: string;     // 上游返回的任务编号
  /** running 已发出还没回音；accepted 上游已受理；uncertain 发出后结果不明；rejected 确定没有产出 */
  state: 'running' | 'accepted' | 'uncertain' | 'rejected';
  at: string;
}

import type { Reference } from '../similar/templates.ts';

export interface VideoRun {
  reference?: Reference;
  id: string;
  chatId: string | null;
  visitorId: string;
  toolCallId: string;
  status: VideoStatus;
  mock: boolean;
  input: { title: string; description: string };
  settings: VideoSettings;
  sourceImages: string[];
  request?: VideoRequest;
  submitCount: number;         // 实际向上游提交过几次（用于核对是否重复提交）
  file?: string;
  durationSec?: number;
  billedUnits?: number;        // 上游回报的实际扣减积分
  error?: { code: string; message: string };
  createdAt: string;
  updatedAt: string;
}

/** 按可灵公布的单价估算消耗的积分：720P 每秒 1.7，1080P 每秒 2.0。 */
export function estimateUnits(settings: VideoSettings): number {
  return Math.round(settings.duration * (settings.resolution === '1080p' ? 2.0 : 1.7) * 10) / 10;
}
