import { CopyEditor } from './CopyEditor';
import type { DraftCopy } from './copy-source';
import { removeBackground } from './cutout';
import { estimateCredits } from './prices';
import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom';
import Cropper, { type Area } from 'react-easy-crop';
import { apiFetch, TASKS_CHANGED_EVENT } from '../../lib/api';
import { RunCardShell } from '../../components/RunCardShell';
import { useInvite } from '../../lib/invite';
import { drawArtwork, loadImage, renderCrop } from '../../lib/compose';
import buttons from '../../styles/buttons.module.css';
import { catalog, localTools, request, type Config, type Run, type Tool } from './data';
import { Choices, Entries, Upload, dataUrl, fraction, ratios } from './Fields';
import { Result, statuses } from './Result';
import s from './Tools.module.css';

const backgrounds = ['纯色棚拍', '木质桌面', '户外自然光', '节日氛围'];
const directions = { top: '上', bottom: '下', left: '左', right: '右' };

function withChat(path: string, chat?: string) {
  if (!chat) return path;
  const [pathname, query] = path.split('?');
  const params = new URLSearchParams(query);
  params.set('chat', chat);
  return pathname + '?' + params.toString();
}
function validFile(file: File, limit: number) {
  return ['image/jpeg', 'image/png', 'image/webp'].includes(file.type) && file.size <= limit * 1024 ** 2;
}


function unfinished(run?: Run) {
  return !!run && ['running', 'uncertain', 'interrupted'].includes(run.status);
}
function encodeCanvas(canvas: HTMLCanvasElement, type: string): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('图片导出失败')), type, .92));
}
function message(error: unknown) {
  return error instanceof Error ? error.message : '操作失败，请重试';
}
export default function Workspace() {
  const { toolId } = useParams();
  const [query] = useSearchParams();
  const draft = query.get('draft');
  if (draft) return <ToolRunCard key={draft} id={draft} chatId={query.get('chat') ?? undefined} full expectedTool={toolId} />;
  const tool = catalog.find((t) => t[0] === toolId);
  return tool && toolId !== 'product-detail' ? (
    <Editor key={toolId} tool={tool} />
  ) : (
    <Navigate replace to="/tools" />
  );
}
export function ToolRunCard({ id, chatId, full = false, expectedTool }: { id: string; chatId?: string; full?: boolean; expectedTool?: string }) {
  const { authorized, requireInvite } = useInvite();
  const path = '/runs/' + encodeURIComponent(id);
  const [run, setRun] = useState<Run>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    let serial = 0;
    async function refresh() {
      const n = ++serial;
      try {
        const next = await request<Run>(withChat(path, chatId));
        if (live && n === serial) { setRun(next); setError(''); }
      } catch (e) { if (live && n === serial) setError(message(e)); }
    }
    if (!authorized) return;
    void refresh();
    const timer = run?.status === 'running' ? setInterval(refresh, 2000) : undefined;
    window.addEventListener(TASKS_CHANGED_EVENT, refresh);
    return () => { live = false; clearInterval(timer); window.removeEventListener(TASKS_CHANGED_EVENT, refresh); };
  }, [path, chatId, authorized, run?.status]);
  const tool = catalog.find(t => t[0] === run?.tool);
  if (authorized === false) return <button onClick={() => void requireInvite()}>输入邀请码</button>;
  if (!tool || !run) return error ? <p role="alert" className={s.error}>{error}</p> : <RunCardShell feature="material" />;
  if (expectedTool && expectedTool !== run.tool) return <p>草稿与工具不匹配</p>;
  const draft = run.status === 'draft';
  async function act(mode: 'resume' | 'retry') {
    if (busy || (mode === 'retry' && !window.confirm('重新提交可能重复计费，确认重试？'))) return;
    setBusy(true);
    try { setRun(await request<Run>(withChat(path + '/' + mode, chatId), 'POST')); window.dispatchEvent(new Event(TASKS_CHANGED_EVENT)); }
    catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  return <RunCardShell feature="material" name={tool[1]} thumbnail={run.inputs[0] && withChat(run.inputs[0].thumbUrl, chatId)}
    updatedAt={run.createdAt} demo={run.mock && !localTools.includes(run.tool) && '演示模式'}
    headline={draft ? '请确认' + tool[1] + '参数' : tool[1] + ' · ' + statuses[run.status]}
    status={{text: statuses[run.status], tone: draft ? 'warn' : run.status === 'running' ? 'working' : run.status === 'succeeded' ? 'ready' : 'error'}}>
    {error && <p role="alert">{error}</p>}
    {draft ? <>
      {run.note && <p>{run.note}</p>}
      {run.tool === 'crop' && !full ? <Link className={buttons.secondary} to={withChat('/tools/crop?draft=' + encodeURIComponent(id), chatId)}>打开工具页处理</Link>
        : <Editor key={id} tool={tool} draft={run} chatId={chatId} onConfirm={setRun} />}
    </> : <Result tool={tool} run={run} busy={busy} act={act} />}
  </RunCardShell>;
}

function Editor({ tool, draft, chatId, onConfirm }: { tool: Tool; draft?: Run; chatId?: string; onConfirm?: (run: Run) => void }) {
  const [id, name] = tool;
  const isDraft = id === 'detail-draft';
  const limit = isDraft || id === 'upscale' ? 30 : 10;
  const fileError = `请上传 JPG、PNG 或 WEBP 图片，单张不超过 ${limit}MB`;
  const [facts,setFacts] = useState(String(draft?.params.facts ?? ''));
  const [style,setStyle] = useState(String(draft?.params.style ?? ''));
  const [length,setLength] = useState(String(draft?.params.length ?? 'short'));
  const [resolution,setResolution] = useState(String(draft?.params.resolution ?? (isDraft ? '1k' : '2k')));
  const { authorized, requireInvite } = useInvite();
  const [config, setConfig] = useState<Config>();
  const [images, setImages] = useState<string[]>([]);
  const [imagesChanged, setImagesChanged] = useState(false);
  const [prepared, setPrepared] = useState('');
  useEffect(() => () => { if (prepared) URL.revokeObjectURL(prepared); }, [prepared]);
  const [fallback,setFallback] = useState(false);
  const [progress, setProgress] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [run, setRun] = useState<Run>();
  const [history, setHistory] = useState<Run[]>([]);
  const [panel, setPanel] = useState<'history' | 'spec'>();
  const dialog = useRef<HTMLDialogElement>(null);
  const [prompt, setPrompt] = useState(String(draft?.params.prompt ?? ''));
  const [product, setProduct] = useState(String(draft?.params.product ?? ''));
  const [copy,setCopy] = useState<DraftCopy | undefined>(() => {
    const saved = draft?.params.copy as {sections:{title:string;lines:string[]}[]} | undefined;
    if (saved) return {facts:[],sections:saved.sections.map(s => ({title:s.title,
      lines:s.lines.map(text => ({text,source:[],warnings:[],edited:true}))}))};
  });
  const [copyFacts,setCopyFacts] = useState(facts);
  const [skipCopy,setSkipCopy] = useState(false);
  const [writing,setWriting] = useState(false);
  const copyMode = isDraft && config?.copyFirst && !skipCopy;
  const sections = copy?.sections.map(s => ({title:s.title,lines:s.lines.map(l => l.text)}));
  const incomplete = !sections?.length || sections.some(s => !s.title.trim() || s.lines.some(l => !l.trim()));
  const warningCount = copy?.sections.reduce((n,s)=>n+s.lines.filter(l=>l.warnings.length).length,0) ?? 0;
  const checkRevision = useRef(0);
  useEffect(() => { checkRevision.current++; },[facts,style,product]);
  async function writeCopy() {
    if (copy && !window.confirm('重新生成会覆盖当前修改，继续吗？')) return;
    setWriting(true);
    checkRevision.current++;
    try {
      setCopy(await request<DraftCopy>('/detail-draft/copy','POST',{product,facts,style,length,image:images.find(Boolean)}));
      setCopyFacts(facts);
    } finally { setWriting(false); }
  }
  async function checkCopy() {
    if (!copyMode || !copy?.sections.length || !product.trim() || !facts.trim()) return;
    const rev = ++checkRevision.current;
    try {
      const response = await request<{sections:{lines:{warnings:string[]}[]}[]}>('/detail-draft/copy/check','POST',{product,facts,style,sections});
      if (rev===checkRevision.current) setCopy({...copy,sections:copy.sections.map((s,i)=>({...s,
        lines:s.lines.map((l,j)=>({...l,warnings:response.sections[i].lines[j].warnings}))}))});
    } catch(e) { if (rev===checkRevision.current) setError(message(e)); }
  }
  const [price, setPrice] = useState('');
  const [points, setPoints] = useState<string[]>((draft?.params.poses ?? draft?.params.details) as string[] ?? (id === 'compose' ? ['', ''] : []));
  const [longEdge, setLongEdge] = useState(0);
  const [keep, setKeep] = useState<Record<string,boolean>>(() => Object.fromEntries(
    ['keep_face','keep_pose','keep_background'].map(k => [k, draft?.params[k] !== false])));
  const [number, setNumber] = useState(Number(draft?.params.duration ?? (id === 'image-to-video' ? 5 : 1)));
  const [sides, setSides] = useState({ top: 1, bottom: 1, left: 1, right: 1, ...draft?.params });
  const [ratio, setRatio] = useState('自由');
  const [freeAspect, setFreeAspect] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [area, setArea] = useState<Area>();
  const [layout, setLayout] = useState(id === 'compose' ? 'side' : 'bottom');
  const [color, setColor] = useState('#164b61');
  const [white, setWhite] = useState(false);
  const [preview, setPreview] = useState('');
  const model = useRef<AbortController>(undefined);
  const [fileBusy, setFileBusy] = useState(!!draft);
  const actionLock = useRef(false);
  const uploadLock = useRef(false);
  const artwork = id === 'selling-points' || id === 'compose';
  const hasModel = id === 'cutout' || id === 'change-background';
  const local = localTools.includes(id);
  const unavailable = config && !config.configured && !config.mock;
  const [recovering, setRecovering] = useState(!draft);
  const [notice, setNotice] = useState('');
  const locked = busy || fileBusy || recovering;
  const inputLocked = locked || run?.status === 'running';
  const noExpansion = id === 'expand' && Object.keys(directions).every(k => sides[k as keyof typeof directions] === 1);
  const requiredInputs = isDraft ? 1 : draft ? Math.max(id === 'try-on' ? 2 : 1, draft.inputs.length + (draft.missingInputs ?? 0)) : 0;
  const missing = Math.max(0, requiredInputs - images.filter(Boolean).length);
  useEffect(() => {
    if (draft || !authorized) { setRecovering(false); return; }
    let live = true;
    setRecovering(true);
    request<{runs: Run[]}>('/runs?tool=' + id).then(({runs}) => {
      const recent = runs.filter(unfinished).sort((a,b) => b.createdAt.localeCompare(a.createdAt))[0];
      if (live && recent) setRun(recent);
    }).catch(e => { if (live) setError(message(e)); })
      .finally(() => { if (live) setRecovering(false); });
    return () => { live = false; };
  }, [authorized, id, draft?.id]);
  const original = images[0];
  const draftId = draft?.id;
  useEffect(() => {
    if (!draft) return;
    let live = true;
    setFileBusy(true);
    Promise.all(draft.inputs.map(async input => {
      const response = await apiFetch(withChat(input.url, chatId));
      if (!response.ok) throw new Error('读取草稿图片失败');
      return dataUrl(await response.blob());
    })).then(async urls => {
      const image = urls[0] && await loadImage(urls[0]);
      if (live) { setImages(urls); if (image) {setFreeAspect(image.width / image.height); setLongEdge(Math.max(image.width,image.height));} }
    }).catch(e => { if (live) setError(message(e)); })
      .finally(() => { if (live) setFileBusy(false); });
    return () => { live = false; };
  }, [draftId, chatId]);
  useEffect(() => () => model.current?.abort(), []);
  useEffect(() => {
    if (!authorized) {
      setConfig(undefined);
      return;
    }
    let live = true;
    request<{ tools: Config[] }>('')
      .then((v) => {
        if (live) setConfig(v.tools.find((t) => t.id === id));
      })
      .catch((e) => {
        if (live) setError(message(e));
      });
    return () => {
      live = false;
    };
  }, [authorized, id]);
  useEffect(() => {
    if (panel) dialog.current?.showModal();
    else dialog.current?.close();
  }, [panel]);
  useEffect(() => {
    if (run?.status !== 'running') return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = await request<Run>('/runs/' + run!.id);
        if (live) {
          setRun(next);
          setError('');
        }
      } catch (e) {
        if (live) setError(message(e));
      }
      if (live) timer = setTimeout(poll, 2000);
    }
    timer = setTimeout(poll, 2000);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [run?.id, run?.status]);
  async function paintArtwork(src: string, maxEdge?: number) {
    const canvas = document.createElement('canvas');
    drawArtwork(canvas, await loadImage(src), {
      title: id === 'compose' ? product : '', price, points, color, layout, square: id === 'compose',
    }, maxEdge);
    return canvas;
  }
  useEffect(() => {
    let live = true;
    let url = '';
    setPreview('');
    if (!artwork || !original) return;
    const timer = setTimeout(async () => {
      try {
        const canvas = await paintArtwork(original, 1024);
        const blob = await encodeCanvas(canvas, 'image/png');
        if (live) { url = URL.createObjectURL(blob); setPreview(url); }
      } catch (e) { if (live) setError(message(e)); }
    }, 150);
    return () => { live = false; clearTimeout(timer); if (url) URL.revokeObjectURL(url); };
  }, [original, points, layout, color, product, price, id, artwork]);
  async function upload(file: File, index: number) {
    if (uploadLock.current || inputLocked) return;
    setError('');
    if (!validFile(file,limit)) {
      setError(fileError);
      return;
    }
    uploadLock.current = true;
    setFileBusy(true);
    try {
      const url = await dataUrl(file);
      const image = await loadImage(url);
      setNotice('');
      setImagesChanged(true);
      setImages((old) => {
        const next = [...old];
        next[index] = url;
        return next;
      });
      setRun(current => unfinished(current) ? current : undefined);
      setPrepared('');
      setPreview('');
      setArea(undefined);
      setLongEdge(Math.max(image.width,image.height));
      setFreeAspect(image.width / image.height);
      setCrop({ x: 0, y: 0 });
      setZoom(1);
      if (hasModel) {
        setFallback(false);
        setProgress(0);
        const controller = new AbortController();
        model.current = controller;
        await new Promise<void>(resolve => requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
        const timeout = AbortSignal.timeout(300_000);
        const signal = AbortSignal.any([controller.signal, timeout]);
        const {blob} = await removeBackground(file, {
          signal,
          onFallback: () => setFallback(true),
          onProgress: p => { if (!signal.aborted) setProgress(Math.round(p.progress * 100)); },
        });
        signal.throwIfAborted();
        setPrepared(URL.createObjectURL(blob));
      }
    } catch (e) {
      setError(
        hasModel
          ? '抠图失败，请检查模型下载网络或更换浏览器后重新上传。' + message(e)
          : '图片读取失败，请重新选择图片',
      );
    } finally {
      setProgress(undefined);
      uploadLock.current = false;
      setFileBusy(false);
    }
  }
  async function action(fn: () => Promise<void>) {
    if (locked || actionLock.current || uploadLock.current) return;
    actionLock.current = true;
    setBusy(true);
    setError('');
    try {
      if (await requireInvite()) await fn();
    } catch (e) {
      setError(message(e));
    } finally {
      actionLock.current = false;
      setBusy(false);
    }
  }
  async function submit() {
    if (isDraft && !config) return;
    if (!authorized && !draft) {
      const { runs } = await request<{ runs: Run[] }>('/runs?tool=' + id);
      const active = runs.find(unfinished);
      if (active) { setRun(active); return; }
    }
    const inputs = images.filter(Boolean);
    if (inputs.length < (id === 'try-on' || id === 'image-test' ? 2 : 1)) throw new Error('请先上传所需图片');
    const params: Record<string, unknown> = {};
    const entries = points.map((p) => p.trim()).filter(Boolean);
    if (id === 'change-background') {
      if (!prompt.trim()) throw new Error('请填写场景描述');
      params.prompt = prompt.trim();
    }
    if (hasModel && !prepared) throw new Error('请先完成抠图');
    if (id === 'change-background') inputs[0] = await dataUrl(await (await fetch(prepared)).blob());
    if (id === 'pose-variation' || id === 'garment-detail') {
      if (!entries.length) throw new Error('请至少选择或添加一项');
      params[id === 'pose-variation' ? 'poses' : 'details'] = entries;
    }
    if (id === 'image-to-video') Object.assign(params, { duration: number, prompt });
    if (id === 'expand') Object.assign(params, sides, { prompt });
    if (id === 'try-on') Object.assign(params, keep);
    if (isDraft) Object.assign(params,{product,facts,style,length,resolution,...(copyMode && {copy:{sections}})});
    if (id === 'upscale') params.resolution = resolution;
    if (id === 'image-test') params.product = product;
    if (id === 'selling-points' && !entries.length) throw new Error('请先生成或添加卖点');
    if (noExpansion) throw new Error('请至少向一个方向扩展');
    const bytes = (url: string) => (url.length - url.indexOf(',') - 1) * .75 - (url.endsWith('==') ? 2 : url.endsWith('=') ? 1 : 0);
    if (id === 'image-test' && inputs.reduce((n, url) => n + bytes(url), 0) > 36 * 1024 ** 2)
      throw new Error('图片总大小过大，请压缩后再试');
    let canvas: HTMLCanvasElement | undefined;
    let output = '';
    setNotice('');
    if (artwork) canvas = await paintArtwork(original);
    if (id === 'cutout') {
      const image = await loadImage(prepared);
      const longest = Math.max(image.width, image.height);
      for (const edge of [longest, ...[4096, 3072, 2048, 1536].filter(edge => edge < longest)]) {
        const target = document.createElement('canvas');
        target.width = Math.max(1, Math.round(image.width * edge / longest));
        target.height = Math.max(1, Math.round(image.height * edge / longest));
        const ctx = target.getContext('2d')!;
        if (white) { ctx.fillStyle = 'white'; ctx.fillRect(0, 0, target.width, target.height); }
        ctx.drawImage(image, 0, 0, target.width, target.height);
        const blob = await encodeCanvas(target, 'image/png');
        if (blob.size <= 10 * 1024 ** 2) {
          output = await dataUrl(blob);
          if (edge < longest) setNotice('图片较大，已缩小到 ' + edge + ' 像素导出');
          break;
        }
      }
      if (!output) throw new Error('图片导出后超过 10MB，请缩小原图');
    }
    if (id === 'crop') {
      if (!area) throw new Error('请先调整裁剪区域');
      canvas = document.createElement('canvas');
      renderCrop(canvas, await loadImage(original), area);
    }
    if (canvas) {
      const blob = await encodeCanvas(canvas, id === 'compose' ? 'image/png' : 'image/jpeg');
      if (blob.size > 10 * 1024 ** 2) throw new Error('图片导出后超过 10MB，请缩小原图');
      output = await dataUrl(blob);
    }
    if (local && !output) throw new Error('请等待预览生成后保存');
    if (inputs.some(url => bytes(url) > limit * 1024 ** 2)) throw new Error(fileError);
    const submitted = await request<Run>(draft ? withChat('/runs/' + draft.id + '/confirm', chatId ?? draft.chatId) : '/runs', 'POST', {
        tool: id,
        params,
        ...(!draft || imagesChanged || id === 'change-background' ? { images: inputs } : {}),
        ...(local ? { outputs: [output] } : {}),
      });
    setRun(submitted);
    if (draft) { onConfirm?.(submitted); window.dispatchEvent(new Event(TASKS_CHANGED_EVENT)); }
  }
  async function suggest() {
    if (!original || !product.trim()) throw new Error('请上传商品图并填写商品名');
    const v = await request<{ points: string[]; mock: boolean }>('/selling-points/suggest', 'POST', {
      image: original,
      product,
      hints: prompt,
    });
    setPoints(v.points.slice(0, 4));
    setRun(current => unfinished(current) ? current : undefined);
  }
  async function applyRatio(value: string) {
    if (!original) {
      setError('请先上传图片以计算扩图比例');
      return;
    }
    const img = await loadImage(original);
    const relative = fraction(value) / (img.width / img.height);
    const x = 1 + Math.max(0, relative - 1) / 2,
      y = 1 + Math.max(0, 1 / relative - 1) / 2;
    if (Math.max(x, y) > 2) {
      setError('该比例需要的扩图倍数超过 2.0，暂不支持');
      return;
    }
    setSides({ top: y, bottom: y, left: x, right: x });
    setRatio(value);
    setError('');
  }
  const slots =
    id === 'try-on'
      ? ['模特图', '服饰平铺图']
      : id === 'image-test'
        ? Array.from({ length: 4 }, (_, i) => '候选主图 ' + (i + 1))
        : isDraft ? ['商品图 1','商品图 2','商品图 3'] : ['上传图片'];
  return (
    <div className={draft ? s.embeddedEditor : s.page}>
      {!draft && <><nav className={s.crumb}>
        <Link to="/tools">素材工具</Link> / {name}
      </nav>
      <header className={s.head}>
        <h1>{name}</h1>
        <button
          className={buttons.secondary}
          disabled={locked}
          onClick={() =>
            void action(async () => {
              setHistory((await request<{ runs: Run[] }>('/runs?tool=' + id)).runs);
              setPanel('history');
            })
          }
        >
          历史记录
        </button>
      </header></>}
      <div className={draft ? undefined : s.work}>
        <fieldset className={s.params} disabled={inputLocked}>
          <div className={s.paramBody}>
          {isDraft && <p>版面丰富，但实测会自己加上果园、果农和多种吃法，还可能忽略指定配色。整张图不能局部修改，重做会重新计费。适合快速看整页效果，正式使用前请核对内容是否与商品相符。</p>}
          <div className={s.head}>
            <h2>上传素材</h2>
            {(id === 'change-background' || id === 'try-on') && (
              <button onClick={() => setPanel('spec')}>图片规范</button>
            )}
          </div>
          <div className={s.uploads}>
            {slots.map((slot, i) => (
              <div key={slot}>
                <Upload disabled={inputLocked} onFiles={id === 'image-test' || isDraft ? async files => {
                  if (!files.every(file=>validFile(file,limit))) { setError(fileError); return; }
                  const vacancies = slots.map((_, index) => index).filter(index => !images[index]);
                  if (!vacancies.length) { setError('请先移除已有图片'); return; }
                  for (const [n, file] of files.slice(0, vacancies.length).entries()) await upload(file, vacancies[n]);
                } : undefined} name={slot} value={images[i]} onFile={(f) => void upload(f, i)} />
                {(id === 'image-test' || isDraft) && images[i] && (
                  <button
                    aria-label={'移除' + slot}
                    onClick={() => { setImagesChanged(true); setImages(images.map((v, j) => j === i ? '' : v)); }}
                  >
                    移除
                  </button>
                )}
              </div>
            ))}
          </div>
          {id === 'try-on' && <button disabled={!images.some(Boolean)} onClick={() => {
            setImages([images[1], images[0]]); setImagesChanged(true);
          }}>交换</button>}
          {missing > 0 && <p>还差 {missing} 张图</p>}
          {noExpansion && <p>请至少向一个方向扩展</p>}
          <small>JPG、PNG、WEBP · 单张 ≤{limit}MB</small>
          {draft && hasModel && original && !prepared && <button onClick={() => void action(async () => {
            const blob = await (await fetch(original)).blob();
            await upload(new File([blob], '素材', {type: blob.type}), 0);
          })}>开始抠图</button>}
          {hasModel && (
            <small>{progress === undefined ? '首次使用需下载模型' : <>
              正在本机处理（首次需下载模型）{fallback && ' · 页面可能短暂无响应'}
              <progress value={progress} max={100} aria-label="抠图进度" /> {progress}%
            </>}</small>
          )}
          {id === 'change-background' && (
            <>
              <label>
                场景描述
                <textarea maxLength={200} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
              </label>
              <Choices items={backgrounds} value={prompt} change={setPrompt} />
            </>
          )}
          {(id === 'pose-variation' || id === 'garment-detail') && (
            <Entries
              name={id === 'pose-variation' ? '姿势' : '部位'}
              max={3}
              list={points}
              set={setPoints}
              presets={
                id === 'pose-variation'
                  ? ['正面站立', '侧身回望', '叉腰', '行走']
                  : ['领口', '袖口', '拉链', '面料纹理', '下摆']
              }
            />
          )}
          {(id === 'image-to-video' || id === 'expand') && (
            <label>
              画面描述（选填）
              <textarea
                maxLength={id === 'image-to-video' ? 500 : undefined}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
              />
            </label>
          )}
          {id === 'image-to-video' && (
            <>
              <strong>视频时长</strong>
              <Choices
                items={['5 秒', '10 秒']}
                value={number + ' 秒'}
                change={(v) => setNumber(parseInt(v))}
              />
            </>
          )}
          {id === 'try-on' && Object.entries({keep_face:'保留模特脸部',keep_pose:'保留模特姿势',keep_background:'保留原背景'}).map(([key,label]) =>
            <label key={key}><input type="checkbox" checked={keep[key]} onChange={e => setKeep({...keep,[key]:e.target.checked})}/>{label}</label>)}
          {isDraft && <>
            <label>商品名<input maxLength={100} required value={product} onBlur={()=>void checkCopy()} onChange={e=>setProduct(e.target.value)}/></label>
            <label>商品事实 / 卖点<textarea maxLength={1000} required value={facts} onBlur={()=>void checkCopy()} onChange={e=>setFacts(e.target.value)}/></label>
            <label>风格要求<textarea maxLength={200} value={style} onBlur={()=>void checkCopy()} onChange={e=>setStyle(e.target.value)}/></label>
            <label>长度<select value={length} onChange={e=>setLength(e.target.value)}><option value="short">短（约 2–5 个模块）</option><option value="medium">中（约 6–10 个模块）</option><option value="long">长（约 11–18 个模块）</option></select></label>
          </>}
          {(isDraft || id === 'upscale') && <label>清晰度<select value={resolution} onChange={e=>setResolution(e.target.value)}>{(isDraft ? ['1k','2k'] : ['2k','4k']).map(r=><option key={r} value={r}>{r.toUpperCase()}</option>)}</select></label>}
          {id === 'upscale' && <><p>会按原图重绘出更高清的版本，实测文字能保持不变；重要内容建议放大后核对一遍</p>
            {longEdge >= (resolution === '4k' ? 4096 : 2048) && <p>原图已经够大，处理后不会更大</p>}</>}
          {id === 'expand' && (
            <>
              <Choices
                items={ratios.filter((r) => r !== '4:3')}
                value={ratio}
                change={(v) => void applyRatio(v).catch((e) => setError(message(e)))}
              />
              {(Object.keys(directions) as (keyof typeof directions)[]).map((k) => (
                <label key={k}>
                  {directions[k]}方 · {sides[k].toFixed(2)} 倍
                  <input
                    type="range"
                    min={1}
                    max={2}
                    step=".01"
                    value={sides[k]}
                    onChange={(e) => {
                      setRatio('');
                      setSides({ ...sides, [k]: Number(e.target.value) });
                    }}
                  />
                </label>
              ))}
            </>
          )}
          {id === 'crop' && (
            <>
              <strong>裁剪比例</strong>
              <Choices items={['自由', ...ratios]} value={ratio} change={setRatio} />
              {ratio === '自由' && (
                <label>
                  自由宽高比 {freeAspect.toFixed(2)}
                  <input
                    type="range"
                    min=".1"
                    max={Math.max(5, freeAspect)}
                    step=".01"
                    value={freeAspect}
                    onChange={(e) => setFreeAspect(+e.target.value)}
                  />
                </label>
              )}
              <label>
                缩放 {zoom.toFixed(1)}×
                <input
                  type="range"
                  min="1"
                  max="3"
                  step=".01"
                  value={zoom}
                  onChange={(e) => setZoom(+e.target.value)}
                />
              </label>
            </>
          )}
          {id === 'cutout' && (
            <Choices
              items={['透明底', '纯白底']}
              value={white ? '纯白底' : '透明底'}
              change={(v) => setWhite(v === '纯白底')}
            />
          )}
          {(artwork || id === 'image-test') && (
            <label>
              {id === 'compose' ? '标题' : '商品名'}
              {id !== 'selling-points' && '（选填）'}
              <input value={product} onChange={(e) => setProduct(e.target.value)} />
            </label>
          )}
          {id === 'selling-points' && (
            <>
              <label>
                补充信息
                <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} />
              </label>
              <button disabled={unavailable} onClick={() => void action(suggest)}>
                生成卖点
              </button>
            </>
          )}
          {artwork && (
            <>
              <Entries list={points} set={setPoints} max={4} name="卖点" />
              {id === 'compose' && (
                <label>
                  价格（选填）
                  <input value={price} onChange={(e) => setPrice(e.target.value)} />
                </label>
              )}
              <div role="group" aria-label="版式">
                <strong>版式</strong>
                <div className={s.row}>
                  {Object.entries({
                    bottom: '底部横条',
                    side: id === 'compose' ? '右侧卖点栏 + 底部价格' : '侧边竖排标签',
                    ...(id === 'compose' ? { top: '顶部横幅' } : {}),
                  }).map(([key, label]) => (
                    <button key={key} aria-pressed={layout === key} onClick={() => setLayout(key)}>{label}</button>
                  ))}
                </div>
              </div>
              <label>
                主色
                <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
              </label>
            </>
          )}
          {id === 'remove-watermark' && <small>会去掉图片上的所有文字和文字水印（包括卖点文案），不能只去掉某一处。请只处理你有权使用的图片</small>}
          {id === 'image-test' && <strong>AI 预估，非真实投放数据</strong>}
          {unavailable && <small>该工具尚未配置，{config.reason || '暂时不能使用'}</small>}
          {isDraft && config?.copyFirst && <>
            <label className={s.skipCopy}><input type="checkbox" checked={skipCopy} onChange={e=>setSkipCopy(e.target.checked)}/>跳过文案确认，直接出图</label>
            {!skipCopy && <>
              <button disabled={!images.some(Boolean) || !product.trim() || !facts.trim() || unfinished(run)}
                onClick={()=>void action(writeCopy)}>{writing ? '正在根据商品事实写文案' : copy ? '重新生成文案' : '生成文案'}</button>
              {copy && <>
                {facts!==copyFacts && <p>事实已修改，建议重新生成文案</p>}
                <CopyEditor copy={copy} onChange={next=>{checkRevision.current++;setCopy(next);}} onCheck={()=>void checkCopy()}/>
              </>}
            </>}
          </>}
          </div>
          {copyMode && warningCount>0 && <small>还有 {warningCount} 句可能没有依据</small>}
          {(isDraft || id === 'upscale') && <small>本次预计 {estimateCredits(id,resolution,length,images.filter(Boolean).length)} 积分</small>}
          <button
            className={buttons.primary}
            disabled={!!(copyMode && incomplete) || (isDraft && authorized && !config) || (isDraft && (!product.trim() || !facts.trim() || !images.some(Boolean))) || unavailable || noExpansion || missing > 0 || unfinished(run)}
            onClick={() => void action(submit)}
          >
            {busy ? '正在处理…' : copyMode ? '按这份文案出图' : local && !draft ? '保存结果' : '开始生成'}
          </button>
        </fieldset>
        <section className={s.stage}>
          {!draft && <div className={s.head}>
            <h2>处理结果</h2>
            {!local && config?.mock && !run?.mock && <small>演示模式</small>}
          </div>}
          {error && (
            <p role="alert" className={s.error}>
              {error}
            </p>
          )}
          {id === 'crop' && original && (
            <div className={s.crop}>
              <Cropper
                image={original}
                crop={crop}
                zoom={zoom}
                aspect={ratio === '自由' ? freeAspect : fraction(ratio)}
                onCropChange={setCrop}
                onZoomChange={setZoom}
                onCropComplete={(_, pixels) => setArea(pixels)}
              />
            </div>
          )}
          {notice && <p role="status">{notice}</p>}
          {id === 'cutout' && prepared && <img className={white ? undefined : s.checker} style={{backgroundColor: white ? 'white' : undefined, maxWidth: '100%'}} src={prepared} alt="实时预览" />}
          {preview && (
            <figure>
              <img className={s.checker} src={preview} alt="实时预览" />
              <figcaption>实时预览</figcaption>
            </figure>
          )}
          {!draft && (run || (!preview && !(id === 'crop' && original))) && (
            <Result
              key={run?.id}
              tool={tool}
              run={run}
              busy={locked}
              act={(mode) => {
                if (!run || (mode === 'retry' && !window.confirm('确认重新提交此次处理？可能重复计费。')))
                  return;
                void action(async () => setRun(await request<Run>('/runs/' + run.id + '/' + mode, 'POST')));
              }}
            />
          )}
        </section>
      </div>
      <dialog
        ref={dialog}
        className={s.dialog}
        onCancel={e => { if (busy) e.preventDefault(); }}
        onClose={e => { if (!e.currentTarget.open) setPanel(undefined); }}
        aria-label={panel === 'spec' ? '图片规范' : '历史记录'}
      >
        <div className={s.head}>
          <h2>{panel === 'spec' ? '图片规范' : '历史记录'}</h2>
          <button disabled={busy} onClick={() => setPanel(undefined)}>关闭</button>
        </div>
        {panel === 'spec' ? (
          <>
            <p>请上传清晰、光照均匀的 JPG、PNG 或 WEBP 图片，单张不超过 10MB。</p>
            <p>
              {id === 'try-on'
                ? '最长边会自动缩至 2048 像素以内，缩放后短边须大于 300 像素。模特正面站立，身体完整入镜。服饰正面平铺，避免遮挡、褶皱和多件重叠。'
                : '保留完整商品轮廓，主体与背景有明显对比。避免强反光、手部遮挡和多个主体。'}
            </p>
          </>
        ) : (
          <>
            {history.length === 0 && <p>暂无历史记录</p>}
            {history.map((r) => (
              <div key={r.id} className={s.history}>
                {r.status === 'draft' ? <Link to={withChat('/tools/' + r.tool + '?draft=' + encodeURIComponent(r.id), r.chatId)}>打开草稿</Link> : <button
                  disabled={busy || (unfinished(run) && run?.id !== r.id)}
                  onClick={() => {
                    if (unfinished(run) && run?.id !== r.id) return;
                    setRun(r);
                    setError('');
                    setPanel(undefined);
                  }}
                >
                  {r.inputs[0] && <img src={r.inputs[0].thumbUrl} alt="输入素材" />}
                  {statuses[r.status]} · {new Date(r.createdAt).toLocaleString()}
                  {r.versionLabel && <small className="version-label">{r.versionLabel}</small>}
                </button>}
                <button
                  disabled={locked || r.status === 'running'}
                  onClick={() => {
                    if (!window.confirm('确认删除这条历史记录？')) return;
                    void action(async () => {
                      await request(withChat('/runs/' + r.id, r.chatId), 'DELETE');
                      setHistory((old) => old.filter((x) => x.id !== r.id));
                      if (run?.id === r.id) setRun(undefined);
                    });
                  }}
                >
                  删除
                </button>
              </div>
            ))}
            {error && <p role="alert">{error}</p>}
          </>
        )}
      </dialog>
    </div>
  );
}
