import { ClipRunCardView } from '../components/ClipRunCard';
import { DetailRunCardView } from '../components/DetailRunCard';
import { VideoRunCardView } from '../components/VideoRunCard';
import { clipCards, detailCards, detailSource, videoCards } from '../mock/runCards';
import styles from './DevCardsPage.module.css';

// 样例页仅演示卡片状态和本地交互，不会提交或上传。
const previewOnly = () => {};

export default function DevCardsPage() {
  return (
    <main className={styles.page}>
      <h1>任务卡片状态样例</h1>
      <p className={styles.note}>开发样例：素材来自真实生成结果，非线上数据</p>
      <section>
        <h2>智能商详</h2>
        {detailCards.map(({ label, run }) => (
          <article key={label}><h3>{label}</h3><DetailRunCardView run={run} act={previewOnly} sourceImage={detailSource} /></article>
        ))}
      </section>
      <section>
        <h2>商品成片</h2>
        {videoCards.map(({ label, run, poster }) => (
          <article key={label}><h3>{label}</h3><VideoRunCardView run={run} act={previewOnly} poster={poster} /></article>
        ))}
      </section>
      <section>
        <h2>直播切片</h2>
        {clipCards.map(({ label, run, posters }) => (
          <article key={label}><h3>{label}</h3><ClipRunCardView run={run} act={previewOnly} upload={previewOnly} posters={posters} /></article>
        ))}
      </section>
    </main>
  );
}
