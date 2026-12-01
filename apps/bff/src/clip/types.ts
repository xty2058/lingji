// 直播切片任务的数据结构。
// 流程：分片上传录像 → 用户确认 → 抽音频 → 分块语音识别 → 大模型挑片段 → 用户选片 → 裁剪成竖版带字幕短片。
// 挑片段的做法参考 autoclip（MIT）：让模型返回字幕行号、长字幕开窗、按分数去重、边界吸附到句子；
// 带货事件分类参考 LiveStream-Agent-Studio（MIT）。代码为自行实现。

export type ClipStatus =
  | 'WAITING_UPLOAD' | 'WAITING_CONFIRM' | 'RUNNING' | 'WAITING_REVIEW'
  | 'COMPLETED' | 'PARTIAL' | 'FAILED' | 'INTERRUPTED' | 'CANCELED';
export type ClipStage = 'UPLOAD' | 'AUDIO' | 'ASR' | 'FIND' | 'REVIEW' | 'RENDER' | 'DONE';

/** 一句字幕。时间是相对整段录像的秒数。 */
export interface Line { start: number; end: number; text: string }

export interface UploadState { name: string; size: number; partSize: number; partCount: number; received: number[] }

export interface AudioChunk {
  index: number;
  start: number;   // 这一块负责的时间范围 [start, end)
  end: number;
  /** done 已识别；uncertain 请求发出后结果不明（可能已计费）；rejected 确定没有产出 */
  state: 'pending' | 'running' | 'done' | 'uncertain' | 'rejected';
  error?: string;
}

export interface WindowState { index: number; fromLine: number; toLine: number; state: 'pending' | 'running' | 'done' | 'uncertain' | 'rejected'; error?: string }

export interface Candidate {
  id: number;
  start: number;
  end: number;
  fromLine: number;
  toLine: number;
  title: string;
  kind: string;      // 卖点 / 价格 / 演示 / 催单 / 痛点 / 其他
  product: string;
  reason: string;
  score: number;
  selected: boolean;
}

export interface RenderedClip { revision?: number; candidateId: number; state: 'pending' | 'rendering' | 'done' | 'failed'; file?: string; error?: string }

export interface ClipRun {
  id: string;
  chatId: string;
  visitorId: string;
  toolCallId: string;
  status: ClipStatus;
  stage: ClipStage;
  mock: boolean;
  /** keywords：直播里会说到的品牌名、商品名，识别时作为热词，避免同音字（实测「韩束」被识别成「函数」）。 */
  input: { criteria: string; requirements: string; keywords?: string[] };
  upload?: UploadState;
  /** removedAt 有值表示录像原文件已被清理：剪好的短片还在，但不能再调整时间或重新剪辑 */
  source?: { file: string; name: string; durationSec: number; width: number; height: number; removedAt?: string };
  chunks: AudioChunk[];
  lineCount: number;
  windows: WindowState[];
  found: Array<Omit<Candidate, 'id' | 'selected'>>;   // 各窗口挑出来、还没去重的片段
  candidates: Candidate[];
  clips: RenderedClip[];
  retryAuthorized: boolean;   // 用户点了"继续"：允许重发结果不明的识别和分析请求
  error?: { code: string; message: string };
  createdAt: string;
  updatedAt: string;
}
