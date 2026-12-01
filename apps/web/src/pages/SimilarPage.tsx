import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import items from '../mock/inspirations.json';
import { useInvite } from '../lib/invite';
import { getJson, useStructure } from '../lib/inspiration';
import { VideoRunCard, type VideoRunView } from '../components/VideoRunCard';
import buttons from '../styles/buttons.module.css';
import css from './Similar.module.css';

const square = '/#inspiration-title';
function dataUrl(file: File) {
  return new Promise<string>((resolve,reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('商品图读取失败'));
    reader.readAsDataURL(file);
  });
}
export function SimilarPage() {
  const { inspirationId } = useParams();
  const item = items.find(i => i.id === inspirationId);
  return item ? <Studio key={item.id} item={item} /> : <p>灵感不存在。<Link to={square}>返回灵感广场</Link></p>;
}
function Studio({item}: {item: typeof items[number]}) {
  const { authorized, requireInvite } = useInvite();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const run = params.get('run');
  const titleOnly = !!useLocation().state?.titleOnly;
  const structure = useStructure(item.id, !!authorized && !run && !titleOnly);
  const [summary, setSummary] = useState<VideoRunView>();
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [files, setFiles] = useState<File[]>([]);
  const [points,setPoints] = useState('');
  const [style,setStyle] = useState('商品展示');
  const [ratio,setRatio] = useState('9:16');
  const [duration,setDuration] = useState('15');
  const [resolution,setResolution] = useState('720p');
  const [quote,setQuote] = useState<{key:string; units:number}>();
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const [retry,setRetry] = useState(0);
  const key = duration+'-'+resolution;
  useEffect(() => { void requireInvite(); },[requireInvite]);
  useEffect(() => {
    if (!authorized || run) return;
    let active = true;
    getJson<{units:number}>(`/bff/similar/estimate?duration=${duration}&resolution=${resolution}`).then(({units}) => {
      if (active) setQuote({key, units});
    }).catch(() => { if(active) setError('暂时无法读取积分估算'); });
    return () => { active = false; };
  },[authorized,run,duration,resolution,key,retry]);
  async function generate() {
    if (busy || quote?.key !== key || !(await requireInvite())) return;
    setBusy(true); setError('');
    try {
      const { url } = await getJson<{url:string}>('/bff/similar',{ method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({ requestId, inspirationId:item.id, images:await Promise.all(files.map(dataUrl)), sellingPoints:points, style, ratio, duration:Number(duration), resolution, titleOnly:titleOnly || !!structure?.error }) });
      navigate(url,{replace:true});
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  function choices(name:string, options:string[], value:string, change:(v:string)=>void) {
    return <fieldset><legend>{name}</legend>{options.map(v => <button key={v} type="button" aria-pressed={value === v} onClick={() => change(v)}>{v}{name === '视频时长' && ' 秒'}</button>)}</fieldset>;
  }
  if (run !== null && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(run)) return <p>任务不存在</p>;
  return <div className={css.page}><nav><Link to="/">首页</Link> / <Link to={square}>灵感广场</Link> / 创作同款</nav>
    <div className={css.workspace}><section className={css.form}>
      <header><img src={item.cover} alt="" /><div><strong>{item.title}</strong><small>参考该视频的镜头结构与讲法，换成你的商品</small></div><Link to={square}>更换</Link></header>
      {!authorized && <button onClick={() => void requireInvite()}>验证邀请码</button>}
      {run && authorized && <>
        {summary?.id === run && <section className={css.summary} aria-label="本次提交">
          <h3>本次提交</h3>
          <div className={css.files}>{summary.sources.map((src,i) => <img key={src.url} src={src.thumbUrl} alt={'商品图 '+(i+1)} />)}</div>
          <p>{summary.description.replace(/(\n创作风格：[^\n]*)\n参考[\s\S]*$/, '$1')}</p>
          <small>{summary.settings.ratio} · {summary.settings.duration} 秒 · {summary.settings.resolution}</small>
        </section>}
        <button className={buttons.secondary} onClick={() => {
          setRequestId(crypto.randomUUID()); setSummary(undefined);
          navigate('/similar/'+item.id, {state:{titleOnly}});
        }}>再做一条</button>
      </>}
      {!run && <>{(titleOnly || structure?.error) && <p>暂时无法读取镜头结构，本次只参考标题和类型。</p>}
      <label>商品图 <small>1–5 张，每张 ≤10MB，JPG / PNG / WEBP</small><input type="file" multiple accept="image/jpeg,image/png,image/webp" onChange={e => {
        const next = Array.from(e.target.files || []); e.target.value='';
        if (files.length+next.length > 5 || next.some(f => !['image/jpeg','image/png','image/webp'].includes(f.type) || f.size > 10*1024*1024)) { setError('请选择符合数量、格式和大小要求的商品图'); return; }
        setFiles([...files,...next]); setError('');
      }}/></label>
      <div className={css.files}>{files.map((file,i) => <FileTile key={i} file={file} remove={() => setFiles(files.filter((_,n) => n !== i))} />)}</div>
      <label>商品卖点<textarea maxLength={1400} value={points} onChange={e => setPoints(e.target.value)} placeholder="描述商品特色和使用场景" /></label>
      {choices('创作风格',['商品展示','种草讲解','开箱体验','场景穿搭'],style,setStyle)}
      {choices('画面比例',['9:16','1:1','16:9'],ratio,setRatio)}
      {choices('视频时长',['15','30','60'],duration,setDuration)}
      {choices('清晰度',['720p','1080p'],resolution,setResolution)}
      <p>预计消耗 {quote?.key === key ? quote.units : '…'} 积分</p>
      {error && <p role="alert">{error} {quote?.key !== key && <button onClick={() => { setError(''); setRetry(v=>v+1); }}>重新估算</button>}</p>}
      <button className={buttons.primary} disabled={!files.length || !points.trim() || busy || quote?.key !== key || (!titleOnly && !structure)} onClick={generate}>{busy ? '正在创建任务…' : '生成视频'}</button></>}
    </section><section className={css.preview}>{run ? authorized && <VideoRunCard key={run} toolCallId={run} onLoad={setSummary} fallback="任务不存在或无法访问" /> :
      <><h2>创意预览</h2><video controls playsInline poster={item.cover} src={item.video} /></>}</section></div>
  </div>;
}
function FileTile({file,remove}:{file:File;remove:()=>void}) {
  const [url,setUrl] = useState('');
  useEffect(() => { const src = URL.createObjectURL(file); setUrl(src); return () => URL.revokeObjectURL(src); },[file]);
  return <button onClick={remove} aria-label={'移除'+file.name}>{url && <img src={url} alt={file.name}/>} ×</button>;
}
