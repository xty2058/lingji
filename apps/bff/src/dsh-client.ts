// dsh 的协议客户端：HTTP RPC + 一条多路复用的 WebSocket。
// 协议已用真实对话验证。
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';

export type StreamHandler = {
  onItem: (value: any) => void;
  onEnd?: (error?: string) => void;
};

export class DshClient {
  #baseUrl: string;
  #token: string;
  #cookie = '';
  #ws: WebSocket | null = null;
  #streams = new Map<string, StreamHandler>();
  #connecting: Promise<void> | null = null;

  constructor(baseUrl: string, token: string) {
    this.#baseUrl = baseUrl;
    this.#token = token;
  }

  /** 换取客户端凭据并建立 WebSocket。连接断开后下次使用时自动重连。 */
  async ensureConnected(): Promise<void> {
    if (this.#ws?.readyState === WebSocket.OPEN) return;
    this.#connecting ??= this.#connect().finally(() => { this.#connecting = null; });
    return this.#connecting;
  }

  async #connect(): Promise<void> {
    const res = await fetch(`${this.#baseUrl}/connect?token=${encodeURIComponent(this.#token)}&interactions=answer`, { redirect: 'manual' });
    const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    if (res.status !== 302 || !cookie) throw new Error(`dsh /connect 失败（HTTP ${res.status}）`);
    this.#cookie = cookie;

    const ws = new WebSocket(this.#baseUrl.replace(/^http/, 'ws') + '/api/remote.mux', { headers: { Cookie: cookie } });
    await new Promise<void>((resolve, reject) => { ws.once('open', () => resolve()); ws.once('error', reject); });
    ws.on('message', (raw) => this.#onFrame(JSON.parse(raw.toString())));
    ws.on('close', () => {
      // dsh 在连接断开后会作废这份凭据；通知所有流结束，下次调用时重新连接
      if (this.#ws === ws) this.#ws = null;
      for (const [id, h] of this.#streams) { this.#streams.delete(id); h.onEnd?.('与 dsh 的连接已断开'); }
    });
    ws.on('error', () => ws.close());
    this.#ws = ws;
  }

  #onFrame(frame: any) {
    const handler = this.#streams.get(frame.streamId);
    if (!handler) return;
    if (frame.type === 'item') handler.onItem(frame.value);
    else if (frame.type === 'end' || frame.type === 'error') {
      this.#streams.delete(frame.streamId);
      handler.onEnd?.(frame.type === 'error' ? JSON.stringify(frame.error ?? frame).slice(0, 300) : undefined);
    }
  }

  /** 调用一个 RPC 方法，返回 value；业务失败时抛错。 */
  async rpc<T = any>(method: string, args: unknown): Promise<T> {
    await this.ensureConnected();
    const res = await fetch(`${this.#baseUrl}/api/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: this.#cookie },
      body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method, payload: { args } }),
    });
    const body: any = await res.json().catch(() => null);
    const result = body?.result;
    if (!res.ok || !result?.ok) {
      throw new Error(`dsh ${method} 失败：${result?.error?.code ?? `HTTP ${res.status}`} ${result?.error?.message ?? ''}`.trim());
    }
    return result.value as T;
  }

  /** 在 WebSocket 上打开一条流。返回的函数用于关闭这条流（只是取消订阅，不会取消 Agent 的运行）。 */
  async openStream(endpoint: string, args: unknown, handler: StreamHandler): Promise<() => void> {
    await this.ensureConnected();
    const streamId = randomUUID();
    this.#streams.set(streamId, handler);
    this.#ws!.send(JSON.stringify({ type: 'open', streamId, endpoint, payload: { args } }));
    return () => {
      if (!this.#streams.delete(streamId)) return;
      if (this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify({ type: 'cancel', streamId }));
    };
  }

  close() { this.#ws?.close(); }
}
