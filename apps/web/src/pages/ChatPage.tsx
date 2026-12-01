import { useChat } from '@ai-sdk/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { AgentInput, type AgentDraft } from '../components/AgentInput';
import { MessageList } from '../components/MessageList';
import { features, type FeatureKey } from '../config/features';
import { featureTitle, fetchChats, fetchHistory, fileToPart, hasDraft, newChatId, stashDraft, takeDraft, transport, type ChatMessage, type ChatSummary, type ChatTaskSummary, type CreatePrefill, type Draft } from '../lib/chat';
import { TASKS_CHANGED_EVENT, UnauthorizedError } from '../lib/api';
import { useInvite } from '../lib/invite';
import { fetchRecentTasks, RecentChats } from './RecentChats';
import styles from './ChatPage.module.css';

/** 自由创作：没有会话 id 时是起始页，有 id 时是对话页。 */
export function ChatPage() {
  const { chatId } = useParams();
  return chatId ? <ChatLoader key={chatId} chatId={chatId} /> : <ChatStart />;
}

// ---------- 起始页 ----------

function ChatStart() {
  const navigate = useNavigate();
  const prefill = useLocation().state as CreatePrefill | null;
  const [feature, setFeature] = useState<FeatureKey | null>(prefill?.feature ?? null);
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [tasks, setTasks] = useState<Map<string, ChatTaskSummary>>(() => new Map());
  const { authorized, requireInvite } = useInvite();

  useEffect(() => {
    if (!authorized) return;
    let alive = true;
    fetchChats().then((list) => { if (alive) setChats(list); }).catch(() => {});
    fetchRecentTasks().then((list) => { if (alive) setTasks(list); }).catch(() => {});
    return () => { alive = false; };
  }, [authorized]);

  const start = async (draft: AgentDraft) => {
    if (!(await requireInvite())) return;
    const id = newChatId();
    stashDraft(id, draft);
    navigate(`/create/${id}`);
  };

  return (
    <div className={styles.start}>
      <h1 className={styles.startTitle}>自由创作</h1>
      <p className={styles.startDesc}>描述你想要的内容，Agent 会帮你选择合适的创作方式</p>
      <AgentInput feature={feature} initialText={prefill?.text} onFeatureChange={setFeature} onSubmit={start} />
      <section className={styles.quick} aria-labelledby="quick-create-heading">
        <h2 id="quick-create-heading">从这里开始</h2>
        <div className={styles.quickGrid}>
          {features.map(({ key, title, subtitle, image }) => (
            <button type="button" key={key} className={styles.quickCard} onClick={() => setFeature(key)}>
              <img src={image} alt="" />
              <span>
                <strong>{title}</strong>
                <span>{subtitle}</span>
              </span>
            </button>
          ))}
        </div>
      </section>
      <RecentChats chats={chats} tasks={tasks} />
    </div>
  );
}

// ---------- 对话页 ----------

function ChatLoader({ chatId }: { chatId: string }) {
  const navigate = useNavigate();
  // 从首页带草稿过来的是新会话，不需要读历史
  const [initial, setInitial] = useState<{ title: string; messages: ChatMessage[] } | null>(() => (hasDraft(chatId) ? { title: '', messages: [] } : null));
  const [failed, setFailed] = useState(false);
  const { requireInvite } = useInvite();

  useEffect(() => {
    if (initial !== null) return;
    let alive = true;
    const load = async (): Promise<void> => {
      try {
        const history = await fetchHistory(chatId);
        if (!alive) return;
        if (history === null) navigate('/create', { replace: true }); else setInitial(history);
      } catch (err) {
        if (!alive) return;
        if (!(err instanceof UnauthorizedError)) return setFailed(true);
        // 没有邀请码：输入通过后重新加载，取消则回首页
        if (await requireInvite()) { if (alive) return load(); } else if (alive) navigate('/', { replace: true });
      }
    };
    void load();
    return () => { alive = false; };
  }, [chatId, initial, navigate, requireInvite]);

  if (failed) return <div className={styles.state}>加载会话失败，请刷新页面重试。</div>;
  if (initial === null) return <div className={styles.state}>加载中…</div>;
  return <Conversation chatId={chatId} initial={initial.messages} savedTitle={initial.title} />;
}

function Conversation({ chatId, initial, savedTitle }: { chatId: string; initial: ChatMessage[]; savedTitle: string }) {
  const { messages, status, error, sendMessage, stop, clearError } = useChat<ChatMessage>({ id: chatId, messages: initial, transport });
  const [feature, setFeature] = useState<FeatureKey | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const busy = status === 'submitted' || status === 'streaming';
  const { requireInvite } = useInvite();

  const send = async (draft: Draft) => {
    if (!(await requireInvite())) return;
    clearError();
    const files = await Promise.all(draft.images.map(fileToPart));
    const title = featureTitle(draft.feature);
    await sendMessage(
      { text: draft.text, files, ...(title ? { metadata: { feature: title } } : {}) },
      { body: { feature: draft.feature ?? undefined } },
    );
  };

  // 首页带过来的草稿：进入页面后自动发出（取一次即删，不会重复发送）
  useEffect(() => {
    const draft = takeDraft(chatId);
    if (draft) void send(draft);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId]);

  // Agent 的工具调用有了结果，或一轮对话结束：让任务卡片刷新（它可能刚提出修改或调整了片段）
  const toolResults = messages.reduce((n, m) => n + m.parts.filter((p) => (p as { state?: string }).state === 'output-available').length, 0);
  useEffect(() => {
    window.dispatchEvent(new Event(TASKS_CHANGED_EVENT));
  }, [toolResults, status]);

  // 有新内容时滚到底部
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [messages, status]);

  // 新会话还没读取过历史，用首条用户消息生成和服务端一致的标题。
  const firstParts = messages.find((message) => message.role === 'user')?.parts;
  const firstText = firstParts?.filter((part) => part.type === 'text').map((part) => part.text).join('\n').trim();
  const imageCount = firstParts?.filter((part) => part.type === 'file' && part.mediaType.startsWith('image/')).length ?? 0;
  const draftTitle = firstText || (imageCount ? `${imageCount} 张图片` : '新对话');
  const title = savedTitle || draftTitle.slice(0, 40);

  return (
    <ConversationFrame title={title} composer={
      <AgentInput compact clearOnSubmit feature={feature} onFeatureChange={setFeature} onSubmit={send} busy={busy} onStop={stop} placeholder="继续描述你的需求…" />
    }>
      <MessageList messages={messages} waiting={status === 'submitted'} chatId={chatId} />
      {error && (
        <div className={styles.error} role="alert">
          {error.message || '出错了，请重试'}
          <button type="button" onClick={clearError}>知道了</button>
        </div>
      )}
      <div ref={bottomRef} className={styles.bottom} />
    </ConversationFrame>
  );
}

export function ConversationFrame({ title, children, composer }: { title: string; children: ReactNode; composer: ReactNode }) {
  return (
    <div className={styles.chat}>
      <header className={styles.chatHeader}>
        <div className={styles.chatHeaderInner}>
          <h1 title={title}>{title}</h1>
          <Link className={styles.newChat} to="/create">新对话</Link>
        </div>
      </header>
      <div className={styles.thread}>{children}</div>
      <div className={styles.dock}>{composer}</div>
    </div>
  );
}
