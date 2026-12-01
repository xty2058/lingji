// 把 dsh 的会话事件翻译成 AI SDK 的 UI message stream 协议。
// 协议文档：https://ai-sdk.dev/docs/ai-sdk-ui/stream-protocol

export type UIPart = { type: string; [key: string]: unknown };

/** 工具结果在 dsh 里是文本块；灵机工具返回的是 JSON 字符串，尽量还原成对象。 */
function parseToolOutput(content: any[]): unknown {
  const text = (content ?? []).filter((c) => c?.type === 'text').map((c) => c.text).join('');
  try { return JSON.parse(text); } catch { return text; }
}

function parseJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return { raw: text }; }
}

/**
 * 一轮对话的翻译器。喂入 session/follow 的每个 value，产出 0 到多个协议片段。
 * done 为 true 表示这一轮已经结束。
 */
export class TurnTranslator {
  done = false;
  #started = false;        // 是否已经看到本轮的 turn/start
  #toolStarted = new Set<string>();
  #openText = new Set<string>();

  feed(value: any): UIPart[] {
    if (this.done) return [];
    if (value?.type === 'assistant-stream') return this.#started ? this.#stream(value.frame) : [];
    if (value?.type === 'event') return this.#event(value.event);
    return [];
  }

  #event(event: any): UIPart[] {
    const data = event.data ?? {};
    switch (event.type) {
      case 'turn/start':
        this.#started = true;
        return [];
      case 'step/start':
        return this.#started ? [{ type: 'start-step' }] : [];
      case 'tool/call':
        if (!this.#started) return [];
        return [
          ...this.#ensureToolStart(data.callId, data.name),
          { type: 'tool-input-available', toolCallId: data.callId, toolName: data.name, input: parseJson(data.arguments ?? '{}') },
        ];
      case 'tool/result': {
        if (!this.#started) return [];
        const msg = data.message ?? {};
        const toolCallId = msg.toolCallId ?? msg.source?.callId;
        const output = parseToolOutput(msg.content);
        return msg.isError
          ? [{ type: 'tool-output-error', toolCallId, errorText: typeof output === 'string' ? output : JSON.stringify(output) }]
          : [{ type: 'tool-output-available', toolCallId, output }];
      }
      case 'step/end':
        return this.#started ? [{ type: 'finish-step' }] : [];
      case 'turn/end': {
        if (!this.#started) return [];
        this.done = true;
        const kind = data.reason?.kind;
        if (kind === 'completed') return [{ type: 'finish' }];
        if (kind === 'cancelled' || kind === 'canceled' || kind === 'aborted') return [{ type: 'abort', reason: '已停止生成' }];
        return [{ type: 'error', errorText: data.reason?.message ?? `对话异常结束（${kind ?? '未知原因'}）` }, { type: 'finish' }];
      }
      default:
        return [];
    }
  }

  #stream(frame: any): UIPart[] {
    if (frame.type === 'end') {
      // 这次模型请求没有被采纳（例如重试），丢弃这一步已经发出的内容
      if (frame.outcome && frame.outcome.kind !== 'committed') { this.#openText.clear(); return [{ type: 'reset-step' }, { type: 'start-step' }]; }
      return [];
    }
    if (frame.type !== 'chunk') return [];
    const chunk = frame.chunk ?? {};
    const blockId = `${frame.attemptId}:${chunk.index}`;
    switch (chunk.type) {
      case 'block-start':
        if (chunk.blockType === 'text') { this.#openText.add(blockId); return [{ type: 'text-start', id: blockId }]; }
        return [];
      case 'text-delta':
        return chunk.text ? [{ type: 'text-delta', id: blockId, delta: chunk.text }] : [];
      case 'block-end':
        return this.#openText.delete(blockId) ? [{ type: 'text-end', id: blockId }] : [];
      case 'tool-call-delta':
        return [
          ...this.#ensureToolStart(chunk.id, chunk.name),
          ...(chunk.argumentsDelta ? [{ type: 'tool-input-delta', toolCallId: chunk.id, inputTextDelta: chunk.argumentsDelta }] : []),
        ];
      default:
        return [];
    }
  }

  #ensureToolStart(toolCallId: string, toolName: string): UIPart[] {
    if (!toolCallId || this.#toolStarted.has(toolCallId)) return [];
    this.#toolStarted.add(toolCallId);
    return [{ type: 'tool-input-start', toolCallId, toolName }];
  }
}
