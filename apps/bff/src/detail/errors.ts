// 把模型调用的各种失败归类。
// 关键是分清两种情况：
//   rejected  —— 上游明确拒绝、没有干活（鉴权失败、参数错误、限流）。重发不会重复计费。
//   uncertain —— 请求已经发出但结果不明（超时、连接中断、5xx）。上游可能已经生成并计费，重发必须由用户确认。
// 注意：错误对象可能带着请求头和密钥，所以这里只取状态码和错误码，绝不把原始错误写进任务记录或日志。
import { MediaUploadError } from '../media/oss.ts';
import type { RunError } from './types.ts';

export class ModelHttpError extends Error {
  status: number;
  /** 供应商在响应里给的业务错误码和说明（只取这两项，不保留整个响应） */
  providerCode?: number | string;
  providerMessage?: string;
  constructor(status: number, providerCode?: number | string, providerMessage?: string) {
    super(`HTTP ${status}`); this.name = 'ModelHttpError'; this.status = status;
    this.providerCode = providerCode; this.providerMessage = providerMessage;
  }
}
/** 模型返回了内容，但不是我们要求的格式。 */
export class ModelFormatError extends Error {
  constructor(message: string) { super(message); this.name = 'ModelFormatError'; }
}
/** 模型明确拒绝（例如内容审核）。 */
export class ModelRefusalError extends Error {
  constructor(message = '模型拒绝处理') { super(message); this.name = 'ModelRefusalError'; }
}
export class ResultDownloadError extends Error {
  constructor() { super('已生成结果，但下载失败。请继续查询，计费状态未知。'); }
}
export class NotConfiguredError extends Error {
  constructor(what: string) { super(what); this.name = 'NotConfiguredError'; }
}

export interface Classified extends RunError {
  /** 上游是否确定没有产出 */
  definite: boolean;
  /** 这类错误换一张图重试也一样会失败，应当停掉整批 */
  fatal: boolean;
}

function networkCode(error: unknown): string | undefined {
  let e: any = error;
  for (let i = 0; i < 6 && e; i += 1) {
    if (typeof e.code === 'string' && /^(E[A-Z]+|UND_ERR_[A-Z_]+)$/.test(e.code)) return e.code;
    e = e.cause;
  }
  return undefined;
}

export function classify(error: unknown): Classified {
  const e = error as any;
  const name = String(e?.name ?? '');
  if (error instanceof MediaUploadError) return {code:'MEDIA_UPLOAD_FAILED',message:error.message,definite:true,fatal:true};
  if (error instanceof ResultDownloadError) return {code:'RESULT_DOWNLOAD_FAILED',message:error.message,definite:false,fatal:false};
  if (name === 'NotConfiguredError') return { code: 'NOT_CONFIGURED', message: `${e.message}尚未配置，无法生成。`, definite: true, fatal: true };
  if (name === 'ModelRefusalError') return { code: 'MODEL_REFUSAL', message: `模型没有完成这次生成${e.message && e.message !== '模型拒绝处理' ? `（${String(e.message).slice(0, 120)}）` : ''}，可能触发了内容审核，请调整素材或文案后重试。`, definite: true, fatal: false };
  if (name === 'ModelFormatError') return { code: 'MODEL_RESPONSE_INVALID', message: '模型返回的内容不符合要求的格式。', definite: false, fatal: false };
  if (name === 'ModelHttpError') {
    const status = e.status as number;
    const detail = e.providerCode !== undefined || e.providerMessage ? `供应商说明：${[e.providerCode, e.providerMessage].filter((x) => x !== undefined && x !== '').join(' ')}。` : '';
    const withDetail = (info: Classified): Classified => ({ ...info, message: detail ? `${info.message}${detail}` : info.message });
    return withDetail(byStatus(status));
  }
  return classifyOther(error);
}

function byStatus(status: number): Classified {
  {
    if (status === 401 || status === 403) return { code: 'PROVIDER_AUTH_ERROR', message: `模型服务拒绝访问（HTTP ${status}），请检查密钥和模型权限。`, definite: true, fatal: true };
    if (status === 404 || status === 405) return { code: 'PROVIDER_ENDPOINT_ERROR', message: `模型服务地址或模型名不可用（HTTP ${status}）。`, definite: true, fatal: true };
    if (status === 429) return { code: 'PROVIDER_RATE_LIMIT', message: '模型服务限流或额度不足（HTTP 429），请稍后继续。', definite: true, fatal: true };
    if (status === 402) return { code: 'PROVIDER_QUOTA', message: '模型服务余额不足（HTTP 402）。', definite: true, fatal: true };
    if (status >= 400 && status < 500) return { code: 'PROVIDER_REQUEST_REJECTED', message: `模型服务拒绝了这次请求（HTTP ${status}），可能是内容审核或参数不被支持。`, definite: true, fatal: false };
    return { code: 'PROVIDER_SERVER_ERROR', message: `模型服务出错（HTTP ${status}），这次请求的结果不确定。`, definite: false, fatal: false };
  }
}

function classifyOther(error: unknown): Classified {
  const e = error as any;
  const name = String(e?.name ?? '');
  if (name === 'TimeoutError' || name === 'AbortError' || /timed? ?out/i.test(String(e?.message ?? ''))) {
    return { code: 'PROVIDER_TIMEOUT', message: '模型请求超时，这次请求的结果不确定。', definite: false, fatal: false };
  }
  const net = networkCode(error);
  if (net === 'ENOTFOUND' || net === 'ECONNREFUSED' || net === 'UND_ERR_CONNECT_TIMEOUT') {
    // 连都没连上，请求没有送达
    return { code: 'PROVIDER_UNREACHABLE', message: '连不上模型服务，请检查网络或服务地址。', definite: true, fatal: true };
  }
  if (net || name === 'TypeError') return { code: 'PROVIDER_CONNECTION_INTERRUPTED', message: '与模型服务的连接中断，这次请求的结果不确定。', definite: false, fatal: false };
  return { code: 'RUN_INTERNAL_ERROR', message: '处理过程中出现内部错误。', definite: false, fatal: false };
}
