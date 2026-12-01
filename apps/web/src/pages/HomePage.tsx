import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AgentInput, type AgentDraft } from '../components/AgentInput';
import { FeatureCards } from '../components/FeatureCards';
import { Hero } from '../components/Hero';
import { InspirationSquare } from '../components/InspirationSquare';
import type { FeatureKey } from '../config/features';
import { newChatId, stashDraft } from '../lib/chat';
import { useInvite } from '../lib/invite';
import styles from './HomePage.module.css';

export function HomePage() {
  const [feature, setFeature] = useState<FeatureKey | null>(null);
  useEffect(() => {
    if (window.location.hash === '#inspiration-title') document.getElementById('inspiration-title')?.scrollIntoView();
  }, []);
  const navigate = useNavigate();
  const { requireInvite } = useInvite();

  // 把草稿带到对话页，由对话页发给 Agent
  const handleSubmit = async (draft: AgentDraft) => {
    if (!(await requireInvite())) return; // 取消输入邀请码：留在首页，草稿不丢
    const id = newChatId();
    stashDraft(id, draft);
    navigate(`/create/${id}`);
  };

  return (
    <div className={styles.page}>
      <div className={styles.content}>
        <div className={styles.creationArea}>
          <Hero />
          <AgentInput homeSendStyle feature={feature} onFeatureChange={setFeature} onSubmit={handleSubmit} />
          <FeatureCards onSelect={setFeature} />
        </div>
        <InspirationSquare />
      </div>
    </div>
  );
}
