import type { ReactNode } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { ChatMessage } from '../lib/chat';
import { brand } from '../config/brand';
import { RunTag } from './RunCardIdentity';
import { ShimmerText } from './ShimmerText';
import { ToolCard, type ToolPartView } from './ToolCard';
import styles from './MessageList.module.css';

type AnyPart = ChatMessage['parts'][number] & Record<string, any>;

function toolNameOf(part: AnyPart): string | null {
  if (part.type === 'dynamic-tool') return part.toolName;
  if (part.type.startsWith('tool-')) return part.type.slice(5);
  return null;
}

function UserMessage({ message }: { message: ChatMessage }) {
  const images = message.parts.filter((p): p is AnyPart => p.type === 'file' && String((p as AnyPart).mediaType).startsWith('image'));
  const text = message.parts.filter((p) => p.type === 'text').map((p) => (p as AnyPart).text).join('\n');
  return (
    <div className={styles.user}>
      {images.length > 0 && (
        <div className={styles.images}>
          {images.map((p, i) => <img key={i} src={p.url} alt={p.filename ?? '上传的图片'} />)}
        </div>
      )}
      {(text || message.metadata?.feature) && (
        <div className={styles.bubble}>
          {message.metadata?.feature && <span className={styles.featureTag}><RunTag brand>{message.metadata.feature}</RunTag></span>}
          {text}
        </div>
      )}
    </div>
  );
}

function AgentAvatar() {
  return <img className={styles.avatar} src={brand.logo} alt="" />;
}

function AssistantMessage({ message, chatId, showIdentity, renderTool }: {
  message: ChatMessage;
  chatId: string;
  showIdentity: boolean;
  renderTool: (part: ToolPartView) => ReactNode;
}) {
  return (
    <div className={styles.assistant}>
      {showIdentity && <AgentAvatar />}
      <div className={styles.assistantContent}>
        {showIdentity && <div className={styles.agentName}>灵机</div>}
        {message.parts.map((raw, i) => {
          const part = raw as AnyPart;
          if (part.type === 'text') {
            return part.text ? <div key={i} className={styles.markdown}><Markdown remarkPlugins={[remarkGfm]}>{part.text}</Markdown></div> : null;
          }
          const toolName = toolNameOf(part);
          if (!toolName) return null;
          const view = { toolName, state: part.state, input: part.input, output: part.output, errorText: part.errorText, chatId, toolCallId: part.toolCallId };
          return <div key={part.toolCallId ?? i}>{renderTool(view)}</div>;
        })}
      </div>
    </div>
  );
}

interface Props {
  messages: ChatMessage[];
  /** 已发出请求、还没收到任何内容 */
  waiting: boolean;
  chatId: string;
  renderTool?: (part: ToolPartView) => ReactNode;
}

export function MessageList({ messages, waiting, chatId, renderTool = (part) => <ToolCard part={part} /> }: Props) {
  // 跳过没有可见内容的消息，避免它们占用一组回复的署名。
  const visible = messages.filter((message) => message.role === 'user' || message.parts.some((raw) => {
    const part = raw as AnyPart;
    return (part.type === 'text' && part.text) || toolNameOf(part);
  }));

  return (
    <div className={styles.list}>
      {visible.map((message, i) => message.role === 'user'
        ? <UserMessage key={message.id} message={message} />
        : <AssistantMessage key={message.id} message={message} chatId={chatId} showIdentity={i === 0 || visible[i - 1].role === 'user'} renderTool={renderTool} />)}
      {waiting && (
        <div className={styles.thinking} role="status" aria-label="正在思考">
          <AgentAvatar />
          <ShimmerText>灵机正在思考…</ShimmerText>
        </div>
      )}
    </div>
  );
}
