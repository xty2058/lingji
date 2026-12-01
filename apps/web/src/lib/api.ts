// 所有发往 BFF 的请求都走这里：统一带 Cookie，并在邀请码失效时通知界面。
export const UNAUTHORIZED_EVENT = 'lingji:unauthorized';

export class UnauthorizedError extends Error {
  constructor() { super('需要邀请码'); }
}

export const apiFetch: typeof fetch = async (input, init) => {
  const res = await fetch(input, { credentials: 'same-origin', ...init });
  if (res.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  return res;
};

export async function readJson(response: Response) {
  try { return await response.json(); }
  catch { throw new Error('服务暂时不可用，请稍后重试'); }
}

/** 对话有了新进展（Agent 可能刚提出修改或调整了片段）：通知任务卡片重新取一次状态。 */
export const TASKS_CHANGED_EVENT = 'lingji:tasks-changed';
