import { Link } from 'react-router-dom';
import { catalog, type Tool } from './data';
import s from './Tools.module.css';

function Sample({ value }: { value: string }) {
  if (value.length > 1) return <img src={`/dev-samples/${value}.webp`} alt="" />;
  return (
    <svg viewBox="0 0 90 90" aria-hidden="true" fill="#9bb4d2">
      {value === '衣' || value === '纹' ? (
        <path d="m28 15-20 14 11 17 9-5v32h35V41l9 5 11-17-20-14q-18 15-35 0Z" />
      ) : (
        <>
          <circle cx="46" cy="17" r="9" />
          <path
            d={
              value === '人'
                ? 'M33 30h25l10 28-8 3-9-19 6 38h-9l-3-23-4 23h-9l6-39-9 20-7-3z'
                : 'M34 30h23l16 15-16 11-4-6 8-6-8-4 4 16 11 22-9 3-14-22-10 21-9-4 12-25-1-12-12 13-6-5z'
            }
          />
        </>
      )}
    </svg>
  );
}
export function Example({ tool }: { tool: Tool }) {
  const badges: Record<string, string> = {
    'image-to-video': '▶',
    compose: '¥ 99',
    'selling-points': '轻盈便携',
    'image-test': '92 分',
    'garment-detail': '细节',
    expand: '↔',
  };
  return (
    <div className={s.example} data-tool={tool[0]} aria-label={tool[3]}>
      <span>
        <Sample value={tool[4]} />
        {tool[0] === 'remove-watermark' && <b>样片</b>}
      </span>
      <i>→</i>
      <span>
        <Sample value={tool[5]} />
        {badges[tool[0]] && <b>{badges[tool[0]]}</b>}
      </span>
    </div>
  );
}
export default function Tools() {
  return (
    <div className={s.page}>
      <h1>素材工具</h1>
      {[...new Set(catalog.map((t) => t[2]))].map((group) => (
        <section key={group}>
          <h2>{group}</h2>
          <div className={s.grid}>
            {catalog
              .filter((t) => t[2] === group)
              .map((t) => (
                <Link
                  className={s.card}
                  key={t[0]}
                  to={t[0] === 'product-detail' ? '/create' : '/tools/' + t[0]}
                  state={
                    t[0] === 'product-detail'
                      ? { feature: t[0], text: '帮我为商品生成一套详情页。' }
                      : undefined
                  }
                >
                  <Example tool={t} />
                  <strong>{t[1]}</strong>
                  <small>{t[3]}</small>
                </Link>
              ))}
          </div>
        </section>
      ))}
    </div>
  );
}
