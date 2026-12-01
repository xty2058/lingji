import { AgentInput } from '../components/AgentInput';
import { DetailRunCardView } from '../components/DetailRunCard';
import { MessageList } from '../components/MessageList';
import type { ChatMessage } from '../lib/chat';
import { completedDetailRun, detailSource } from '../mock/runCards';
import { ConversationFrame } from './ChatPage';

const previewOnly = () => {};
const title = '帮我做一套详情图';
const messages: ChatMessage[] = [
  {
    id: 'user-source', role: 'user', metadata: { feature: '智能商详' },
    parts: [
      { type: 'file', mediaType: 'image/webp', url: detailSource, filename: '车厘子商品原图' },
      { type: 'text', text: title },
    ],
  },
  {
    id: 'assistant-plan', role: 'assistant',
    parts: [{
      type: 'text',
      text: '我按 **智利车厘子 JJJ级 1kg礼盒** 做了一套详情图，一共 7 张。\n\n- 首图突出果面色泽与礼盒规格。\n- 细节图放大果梗和果皮，方便买家看清。\n- 最后两张补充规格和冷藏建议。',
    }],
  },
  {
    id: 'assistant-result', role: 'assistant',
    parts: [{ type: 'dynamic-tool', toolName: 'create_product_detail', toolCallId: 'demo-detail-done', state: 'output-available', input: {}, output: {} }],
  },
  {
    id: 'user-followup', role: 'user',
    parts: [{ type: 'text', text: '可以让首图上的礼盒再突出一点吗？' }],
  },
];

export default function DevChatPage() {
  return (
    <main>
      <ConversationFrame title={title} composer={
        <AgentInput compact feature={null} onFeatureChange={previewOnly} onSubmit={previewOnly} busy onStop={previewOnly} placeholder="继续描述你的需求…" />
      }>
        <MessageList messages={messages} waiting chatId="demo-chat" renderTool={() => (
          <DetailRunCardView run={completedDetailRun} act={previewOnly} sourceImage={detailSource} />
        )} />
      </ConversationFrame>
    </main>
  );
}
