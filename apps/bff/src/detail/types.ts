// 智能商详任务的数据结构。
// 流程与失败处理的设计参考 MxPage（MIT，https://github.com/ziguishian/MxPage）的 V4 工作流，代码为自行实现。

export type RunStatus =
  | 'RUNNING'          // 后台正在推进
  | 'WAITING_INPUT'    // 缺资料，等用户补充
  | 'WAITING_PROMPTS'  // 分镜已出，等用户确认后才开始花钱出图
  | 'COMPLETED'        // 全部出图且质检通过
  | 'PARTIAL'          // 已结束，但有图片没生成或质检有问题
  | 'FAILED'           // 无法继续（配置、鉴权、缺素材等）
  | 'INTERRUPTED'      // 服务重启打断，可继续
  | 'CANCELED';

export type Stage = 'PLAN' | 'INPUT' | 'ART_DIRECTION' | 'PROMPTS' | 'GENERATE' | 'IMAGE_REVIEW' | 'SET_REVIEW' | 'DONE';

export interface MissingField {
  field: string;
  question: string;
  suggestions: string[];
}

export interface PlanSection {
  kind: 'HERO' | 'DETAIL';
  title: string;
  objective: string;
  copy: string;
}

export interface Plan {
  productName: string;
  category: string;
  facts: string[];
  missingFields: MissingField[];
  sections: PlanSection[];
}

export interface ArtDirection {
  concept: string;
  palette: string[];
  typography: string;
  sections: Array<{ sectionIndex: number; prompt: string; textBlocks: string[] }>;
}

/** 用户确认过的最终分页：出图只认这里的内容。 */
export interface Page {
  kind: 'HERO' | 'DETAIL';
  title: string;
  prompt: string;
  copy: string[];
}

export interface ReviewIssue {
  kind: 'identity' | 'copy' | 'layout' | 'typography' | 'continuity';
  message: string;
  severity: 'warning' | 'error';
}

export interface ImageReview { passed: boolean; issues: ReviewIssue[] }
export interface SetReview { passed: boolean; issues: Array<{ pages: number[]; message: string }> }

export type ImageState =
  | 'pending'
  | 'generating'
  | 'generated'   // 已出图，还没质检
  | 'checked'     // 已质检（结果见 review）
  | 'uncertain'   // 请求发出后结果不明（超时、断连、5xx）：可能已经计费，重发必须由用户确认
  | 'rejected';   // 上游明确拒绝、没有产出：重发不会重复计费

export interface ImageProgress {
  retriedMissingImage?: boolean;
  state: ImageState;
  file?: string;        // 相对任务目录的文件名
  version: number;      // 每次重新生成加一，用于让浏览器换图
  error?: RunError;
  review?: ImageReview;
}

/**
 * 请求账本：每个对外的付费请求一条记录。
 * 只要一条记录不是 rejected，就不会在没有用户授权的情况下再次发出。
 */
export interface RequestRecord {
  state: 'running' | 'completed' | 'uncertain' | 'rejected';
  requestId: string;
  error?: RunError;
  at: string;
}

export interface RunError {
  code: string;
  message: string;
  stage?: string;
}

export interface RunInput {
  product: string;
  sellingPoints: string;
  requirements: string;
}

export interface DetailRun {
  id: string;
  chatId: string;
  visitorId: string;
  toolCallId: string;   // 幂等键：同一次工具调用只会有一个任务
  status: RunStatus;
  stage: Stage;
  mock: boolean;        // 演示模式：没有接真实模型，图片是占位图
  input: RunInput;
  sourceImages: string[];              // 任务目录下的商品原图文件名
  plan?: Plan;
  answers?: Record<string, string>;    // 用户对 missingFields 的回答；已跳过则为空对象
  artDirection?: ArtDirection;
  pages?: Page[];
  promptsApprovedAt?: string;
  images: ImageProgress[];
  setReview?: SetReview;
  requests: Record<string, RequestRecord>;
  retryAuthorized: string[];           // 用户明确同意"可能再次计费"后才会出现在这里
  proposals?: EditProposal[];          // Agent 提出、等用户确认的修改
  error?: RunError;
  createdAt: string;
  updatedAt: string;
}

/** Agent 在对话里提出的修改。只是建议：用户在卡片上点了确认才会执行（会重新生成这一张，要花钱）。 */
export interface EditProposal {
  id: string;
  page: number;        // 第几张，从 0 开始
  copy?: string[];     // 新的图上文字；不改则没有
  prompt?: string;     // 新的画面描述；不改则没有
  createdAt: string;
}
