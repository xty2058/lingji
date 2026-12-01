import { brand } from '../config/brand';
import styles from './Hero.module.css';

export function Hero() {
  return (
    <section className={styles.hero}>
      <h1 className={styles.title}>
        <img className={styles.titleImage} src={brand.heroTitleImage} alt={brand.heroTitleAlt} width={579} height={56} />
      </h1>
      <p className={styles.description}>{brand.heroDescription}</p>
    </section>
  );
}
