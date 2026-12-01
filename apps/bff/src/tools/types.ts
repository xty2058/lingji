export const names = {
  'change-background': '商品换背景',
  'try-on': '服饰上身',
  'pose-variation': '姿势裂变',
  'garment-detail': '服饰细节图',
  'image-to-video': '图生视频',
  expand: '智能扩图',
  crop: '图片裁剪',
  'detail-draft': '详情页草稿',
  upscale: '高清修复',
  cutout: '智能抠图',
  'remove-watermark': '一键去水印',
  'selling-points': 'AI加卖点',
  compose: '主图合图',
  'image-test': '主图测图',
};
export type Tool = keyof typeof names;
export const browser = new Set<Tool>(['crop', 'compose', 'cutout', 'selling-points']);
export const edits = new Set<Tool>(['expand', 'remove-watermark']);
export type Params = Record<string, unknown>;
export interface Score {
  recommended: number | null; // null：模型认为没有一张适合做主图
  summary: string;
  items: { index: number; score: number; strengths: string[]; issues: string[] }[];
}
export interface FileInfo {
  file: string;
  mime: string;
  label?: string;
}
export interface Run {
  id: string;
  visitorId: string;
  chatId?: string;
  toolCallId?: string;
  note?: string;
  imageSource?: string;
  tool: Tool;
  mock: boolean;
  params: Params;
  status: 'draft' | 'running' | 'succeeded' | 'failed' | 'uncertain' | 'interrupted';
  createdAt: string;
  updatedAt: string;
  inputs: FileInfo[];
  outputs: FileInfo[];
  /** 服饰上身走哪条路，第一次提交时定下并存盘：solution＝可灵虚拟试穿专用接口（需要公网图片地址），image＝Kling Image 4.0 双参考图出图。之后查询、重试都沿用。 */
  route?: 'solution' | 'image';
  jobs: { label: string; requestId: string; taskId?: string; ossKeys?: string[]; billedUnits?: number; started?: boolean; done?: boolean; failure?: string; message?: string; billed?: "unknown" | "no" }[];
  error?: { message: string; billed: 'unknown' | 'no' };
  result?: Score | { check: import('./draft-check.ts').DraftCheck };
  checkBillingNote?: string;
}
export function problem(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}
