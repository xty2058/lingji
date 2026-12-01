import { apiFetch, readJson } from '../../lib/api';

export const catalog = [
  ['change-background', '商品换背景', 'AI生图', '为商品搭建新的拍摄场景', 'detail-source', 'detail-0'],
  ['try-on', '服饰上身', 'AI生图', '将平铺服饰穿到模特身上', '衣', '人'],
  ['pose-variation', '姿势裂变', 'AI生图', '为同一模特生成不同姿势', '人', '姿'],
  ['garment-detail', '服饰细节图', 'AI生图', '放大服饰的材质与工艺', '衣', '纹'],
  ['detail-draft', '详情页草稿', 'AI生图', '一键出整页，可能需要核对', 'detail-source', 'detail-2'],
  ['product-detail', '智能商详', 'AI生图', '生成成套商品详情页', 'detail-source', 'detail-2'],
  ['image-to-video', '图生视频', 'AI视频', '让静态商品图动起来', 'video-source', 'thermos-frame'],
  ['expand', '智能扩图', 'AI修图', '向四周延展画面', 'detail-source', 'detail-1'],
  ['crop', '图片裁剪', 'AI修图', '调整构图与输出比例', 'detail-2', 'detail-2'],
  ['upscale', '高清修复', 'AI修图', '按原图重绘，提升至 2K 或 4K', 'detail-3', 'detail-3'],
  ['cutout', '智能抠图', 'AI修图', '提取主体，导出透明背景', 'video-source', 'video-source'],
  ['remove-watermark', '一键去水印', 'AI修图', '去除所有文字和文字水印', 'detail-4', 'detail-4'],
  ['selling-points', 'AI加卖点', 'AI修图', '提炼卖点并排版上图', 'detail-source', 'detail-source'],
  ['compose', '主图合图', '其他工具', '组合商品、卖点与价格', 'video-source', 'video-source'],
  ['image-test', '主图测图', '其他工具', '比较候选主图，查看评分建议', 'detail-1', 'detail-0'],
] as const;
export type Tool = (typeof catalog)[number];
export interface Run {
  versionLabel?: string;
  note?: string;
  chatId?: string;
  missingInputs?: number;
  items?: { label: string; status: 'succeeded'|'failed'|'uncertain'|'interrupted'|'pending'; message?: string }[];
  params: Record<string, unknown>;
  id: string;
  tool: string;
  status: 'draft' | 'running' | 'succeeded' | 'failed' | 'uncertain' | 'interrupted';
  mock: boolean;
  createdAt: string;
  inputs: { url: string; thumbUrl: string }[];
  outputs: { kind: 'image' | 'video'; label?: string; url: string; thumbUrl: string; downloadUrl: string }[];
  error?: { message: string; billed: 'unknown' | 'no' };
  checkBillingNote?: string;
  result?: { check: { error: string } | { copyCheck?:{total:number;matched:number;extra:number;mismatched:number;missing:string[]}; items: { rule?:string; screen:number; content:string; reason:string; kind:"number"|"spec"|"claim"|"scene"|"wording"; certainty?:"sure"|"review"|"maybe"; source?:"rule"|"ai" }[]; summary:string; screensChecked:number; totalScreens:number; mode?:"rules"|"legacy"; uncheckedScreens?:number[]; aiError?:string } } | {
    recommended: number | null;
    summary: string;
    items: { index: number; score: number; strengths: string[]; issues: string[] }[];
  };
}
export interface Config {
  id: string;
  configured: boolean;
  copyFirst?: boolean;
  reason?: string;
  mock: boolean;
}
export async function request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await apiFetch('/bff/tools' + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const reason = await readJson(response);
    throw new Error(
      reason?.error?.message ||
        reason?.message ||
        (typeof reason?.error === 'string' && reason.error) ||
        '请求失败，请稍后重试',
    );
  }
  return response.status === 204 ? (undefined as T) : readJson(response);
}

export const localTools = ['crop', 'cutout', 'selling-points', 'compose'];
