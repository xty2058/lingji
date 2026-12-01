import { Link } from 'react-router-dom';
import { useState } from 'react';
import Lightbox from 'yet-another-react-lightbox';
import 'yet-another-react-lightbox/styles.css';
import buttons from '../../styles/buttons.module.css';
import { localTools, type Run, type Tool } from './data';
import { Example } from './Tools';
import s from './Tools.module.css';

export const statuses = {
  draft: '待确认',
  running: '处理中',
  succeeded: '已完成',
  failed: '处理失败',
  interrupted: '处理已中断',
  uncertain: '请求结果不明',
};
export function Result({
  run,
  tool,
  act,
  busy = false,
}: {
  run?: Run;
  tool: Tool;
  act?: (action: 'resume' | 'retry') => void;
  busy?: boolean;
}) {
  const [slide, setSlide] = useState(-1);
  if (!run)
    return (
      <div className={s.empty}>
        <Example tool={tool} />
        <h3>{tool[3]}</h3>
        <small>上传素材后，在这里查看处理结果</small>
      </div>
    );
  const score = run.result && 'recommended' in run.result ? run.result : undefined;
  const check = run.result && 'check' in run.result ? run.result.check : undefined;
  const images = run.outputs.filter((o) => o.kind === 'image');
  const itemStatus = { succeeded: '已完成', failed: '失败', uncertain: '结果不明', interrupted: '已中断', pending: '未提交' };
  const remaining = [...images];
  const rows = run.items?.map(item => {
    if (item.status !== 'succeeded') return { item, image: undefined };
    const index = remaining.findIndex(image => image.label === item.label);
    return { item, image: remaining.splice(index >= 0 ? index : 0, 1)[0] };
  });
  return (
    <div className={s.result} aria-live="polite">
      <div className={s.row}>
        <strong>{statuses[run.status]}</strong>
        <small className="version-label">{run.versionLabel}</small>
        {run.mock && !localTools.includes(run.tool) && <small>演示模式</small>}
      </div>
      {run.status === 'running' && <progress aria-label="处理进度" />}
      {run.error && <p>{run.error.message}</p>}
      {['uncertain', 'interrupted'].includes(run.status) && (
        <button className={buttons.primary} disabled={busy} onClick={() => act?.('resume')}>
          查询结果
        </button>
      )}
      {['uncertain', 'interrupted', 'failed'].includes(run.status) && (
        <>
          <button className={run.status === 'failed' ? buttons.primary : buttons.secondary} disabled={busy} onClick={() => act?.('retry')}>
            {run.status === 'failed' ? '重试' : '重新提交'}
          </button>
          {run.error?.billed === 'unknown' && <small>上次请求结果不明，重试可能重复计费</small>}
        </>
      )}
      {rows && ['uncertain','interrupted'].includes(run.status) && <p>只会处理未完成的张，已完成的不会重做</p>}
      {rows?.map(({item, image}, i) => <article key={i}>
        <strong>{item.label} · {itemStatus[item.status]}</strong>
        {item.message && <p>{item.message}</p>}
        {image && <><button aria-label={'查看' + item.label} onClick={() => setSlide(images.indexOf(image))}>
          <img src={image.url} alt={item.label} /></button><a href={image.downloadUrl} download>下载图片</a></>}
      </article>)}
      {score && (
        <>
          <strong>AI 预估，非真实投放数据</strong>
          {score.recommended === null && <p><strong>没有推荐的图片：</strong>AI 认为这几张都不适合做这个商品的主图。</p>}
          <p>{score.summary}</p>
          {score.items.map((item) => (
            <article key={item.index}>
              <img src={run.inputs[item.index]?.thumbUrl} alt={`候选主图 ${item.index + 1}`} />
              <h3>
                主图 {item.index + 1} · {item.score} 分{' '}
                {score.recommended === item.index ? ' · 推荐' : ''}
              </h3>
              <p>优点：{item.strengths.join('、')}</p>
              <p>问题：{item.issues.join('、')}</p>
            </article>
          ))}
        </>
      )}
      {run.tool === 'detail-draft' && images.length > 0 && <aside className={check && 'items' in check && check.items.length ? s.checkWarning : s.checkNotice}>
        {!check || 'error' in check ? <p>自动核对没有完成，请自行核对</p> : <>
          {check.copyCheck && <div>与确认的文案比对：共 {check.copyCheck.total} 句，一致 {check.copyCheck.matched} 句，写错 {check.copyCheck.mismatched} 句，多出 {check.copyCheck.extra} 句，图上没找到 {check.copyCheck.missing.length} 句
            {check.copyCheck.missing.length>0 && <details><summary>图上没找到</summary><p>可能是漏写，也可能是没有识别出来</p>
              <ul>{check.copyCheck.missing.map((v,i)=><li key={i}>{v}</li>)}</ul></details>}</div>}
          {check.mode === 'rules' ? <>
            {check.items.length === 0 && <p>未发现明显编造（规则检查和 AI 都可能漏看，请自行确认）</p>}
            {(['sure','review','maybe'] as const).map(level => {
              const items = check.items.filter(item => (item.certainty ?? 'maybe') === level);
              if (!items.length) return null;
              const title = {sure:'确定没有依据',review:'待确认',maybe:'AI 认为可能没有依据'}[level];
              return <section key={level} className={s[level]}>
                <strong>{title}（{items.length} 处）</strong>
                {level === 'review' && <p>可能是正常表达，请人工判断</p>}
                <ul>{items.map((item,i) => <li key={i}>第 {item.screen} 屏：{item.rule==='mismatch' ? '图上：'+item.content+' / 文案：'+item.reason.replace(/^确认的文案是/,'') : item.content+' —— '+item.reason}</li>)}</ul>
              </section>;
            })}
            {check.uncheckedScreens?.map(n => <p key={n}>第 {n} 屏没有核对成功，请自行查看</p>)}
            {check.aiError && <p>AI 补充判断没有完成，以上只含规则检查结果</p>}
            {check.totalScreens > 8 && <p>只核对了前 8 屏（共 {check.totalScreens} 屏）</p>}
          </> : check.items.length ? <><strong>AI 核对发现 {check.items.length} 处可能是编造的内容，使用前请核对</strong>
            <ul>{check.items.map((item,i) => <li key={i}>第 {item.screen} 屏：{item.content} —— {item.reason}</li>)}</ul></>
            : <small>AI 核对未发现明显编造（AI 核对也可能漏看，请自行确认）</small>}
          {check.mode !== 'rules' && check.screensChecked < check.totalScreens && <p>只核对了前 {check.screensChecked} 屏（共 {check.totalScreens} 屏）</p>}
        </>}
        {run.checkBillingNote && <p><small>{run.checkBillingNote}</small></p>}
        <Link to="/create" state={{feature:'product-detail',text:`帮我为${run.params.product || '商品'}逐张生成一套详情页。${run.params.facts || ''}`}}>改用智能商详逐张生成</Link>
      </aside>}
      {run.outputs.filter(o => !rows || o.kind !== 'image' || remaining.includes(o)).map((o, i) => (
        <article key={o.url}>
          {o.kind === 'video' ? (
            <video controls playsInline src={o.url} aria-label={o.label || '生成视频'} />
          ) : run.tool === 'detail-draft' ? (
            <div style={{maxHeight:'70vh',overflowY:'auto'}}><a aria-label="查看整页大图" href={o.url} target="_blank" rel="noreferrer"><img style={{width:'100%',maxHeight:'none',height:'auto'}} src={o.url} alt="详情页草稿"/></a></div>
          ) : (
            <div className={s.compare}>
              {run.tool !== 'crop' && run.inputs[0] && (
                <figure>
                  <img src={run.inputs[0].url} alt="处理前" />
                  <figcaption>原图</figcaption>
                </figure>
              )}
              <figure>
                <button aria-label="查看结果大图" onClick={() => setSlide(images.indexOf(o))}>
                  <img className={s.checker} src={o.url} alt={o.label || '处理结果'} />
                </button>
                <figcaption>{o.label || '处理后'}</figcaption>
              </figure>
            </div>
          )}
          <a className={buttons.secondary} href={o.downloadUrl} download>
            下载{o.kind === 'image' ? '图片' : '视频'} {run.outputs.length > 1 ? i + 1 : ''}
          </a>
        </article>
      ))}
      <Lightbox
        open={slide >= 0}
        close={() => setSlide(-1)}
        index={slide}
        slides={[...images.map(o => ({ src: o.url, alt: o.label || '处理结果' })),
          ...(run.tool === 'crop' && run.inputs[0] ? [{ src: run.inputs[0].url, alt: '原图' }] : [])]}
      />
    </div>
  );
}
