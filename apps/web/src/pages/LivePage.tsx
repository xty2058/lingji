import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { RunFeatureIcon } from '../components/RunCardIdentity';
import cardStyles from '../components/RunCardShell.module.css';
import buttons from '../styles/buttons.module.css';
import { fetchChats, type ChatSummary, type ChatTaskSummary, type CreatePrefill } from '../lib/chat';
import { useInvite } from '../lib/invite';
import createStyles from './ChatPage.module.css';
import styles from './LivePage.module.css';
import { fetchRecentTasks, RecentChats } from './RecentChats';

const PREFILL = {
  feature: 'live-clip',
  text: '帮我把这段直播录像切成短视频，重点要报价和讲卖点的片段。',
} satisfies CreatePrefill;

const STEPS = [
  { title: '上传录像', description: '发送创作需求后，在对话的切片任务卡片里上传直播录像。', icon: 'M12 16V3m-5 5 5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4' },
  { title: '自动挑出高光', description: '自动识别商品讲解和报价，挑出值得剪辑的片段。', icon: 'm3 12 2 0 2-4 3 8 3-12 3 16 2-8h3' },
  { title: '选片并剪成短视频', description: '勾选要保留的高光，生成带字幕的竖版短视频。', icon: 'M8 3h8a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm1 12h6m-6 3h4m-3-11 4 2.5-4 2.5Z' },
];

export function LivePage() {
  const { authorized } = useInvite();
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [tasks, setTasks] = useState<Map<string, ChatTaskSummary>>(() => new Map());

  useEffect(() => {
    if (!authorized) return;
    let alive = true;
    fetchChats().then(list => { if (alive) setChats(list); }).catch(() => {});
    fetchRecentTasks().then(list => { if (alive) setTasks(list); }).catch(() => {});
    return () => { alive = false; };
  }, [authorized]);

  return (
    <div className={createStyles.start}>
      <h1 className={createStyles.startTitle}>直播切片</h1>
      <p className={`${createStyles.startDesc} ${styles.description}`}>上传直播录像，自动挑出讲卖点、报价的高光片段，一键剪成竖版带字幕短视频</p>

      <div className={styles.entry}>
        <span className={styles.entryIcon}><RunFeatureIcon feature="live" size={36} /></span>
        <Link className={buttons.primary} to="/create" state={PREFILL}>开始切片</Link>
        <p>支持 mp4、mov，最长 6 小时；剪辑在服务器上完成，不消耗模型额度</p>
      </div>

      <section className={`${createStyles.quick} ${styles.guide}`} aria-labelledby="live-steps-heading">
        <h2 id="live-steps-heading">三步完成</h2>
        <ol className={`${cardStyles.steps} ${styles.steps}`}>
          {STEPS.map(({ title, description, icon }, index) => (
            <li key={title}>
              <span className={cardStyles.stepDot} aria-hidden="true">{index + 1}</span>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icon} /></svg>
              <h3>{title}</h3>
              <p>{description}</p>
            </li>
          ))}
        </ol>
      </section>
      {authorized && <RecentChats chats={chats} tasks={tasks} feature="live-clip" heading="最近的切片" />}
    </div>
  );
}
