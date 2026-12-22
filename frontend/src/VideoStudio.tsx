import { useCallback, useEffect, useRef, useState } from 'react';
import type { ClipboardEvent, FormEvent } from 'react';
import ModelGuide from './ModelGuide';
import { useModelCatalog } from './useModelCatalog';
import { modelLabel, videoProfile } from '../../video-models.mjs';
import { canRegenerate, promptModel, upscaleModel } from '../../media-models.mjs';
import './video-studio.css';

type Status = 'queued' | 'running' | 'succeeded' | 'failed' | 'uncertain';
type Task = {
  id: string; status: Status; message: string; model: string; prompt: string;
  duration?: number; resolution?: string; aspectRatio?: string; hasReference: boolean; audio?: boolean;
  createdAt: number; updatedAt: number; videoUrl?: string; output?: string;
  videoStorage?: 'saving' | 'saved' | 'failed'; videoStorageError?: string;
  detail?: string; upstreamRequestId?: string; upstreamStatus?: number; upstreamCode?: string | number; upstreamTaskId?: string;
};
type Stored = { tasks: Task[]; pendingId: string | null };
// Keep the existing storage key so that prior H3 tasks remain accessible.
const STORAGE = 'minimax-video-workspace-v1';
const ID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const STATUS_LABEL: Record<Status, string> = { queued: '等待开始', running: '正在生成', succeeded: '生成完成', failed: '生成失败', uncertain: '结果待确认' };
const EXAMPLES = [
  { title: '电影感自然', prompt: '清晨的山间湖泊，薄雾缓缓掠过水面，一只白鹭振翅飞起。镜头贴近水面向前平稳推进，远山逐渐显现，柔和的金色晨光，真实电影质感，运动自然流畅。' },
  { title: '产品短片', prompt: '一瓶琥珀色香水置于深色石台上，侧面的柔光穿过玻璃，映出流动的光影。镜头缓慢环绕并推进到瓶身细节，几片花瓣轻轻飘落，极简高级的商业广告风格。' },
  { title: '动画故事', prompt: '一只背着小书包的橘猫走在雨后的童话小镇，停下来望向水洼里自己的倒影，耳朵轻轻转动，随后开心地跳过水洼。镜头低角度跟随，温暖的手绘动画风格。' },
];
const ratioNames: Record<string, string> = {
  '16:9': '横屏', '9:16': '竖屏', '1:1': '方形', '4:3': '横屏', '3:4': '竖屏', '21:9': '超宽屏',
};
function safeVideo(value: unknown, id: string): string | undefined {
  // Preview and download only the durable file served by this project.
  return value === `/api/video/tasks/${id}/video` ? value : undefined;
}
function asTask(value: unknown): Task | null {
  if (!value || typeof value !== 'object') return null;
  const t = value as Task;
  if (typeof t.id !== 'string' || !ID.test(t.id) || !Object.hasOwn(STATUS_LABEL, t.status) ||
      typeof t.prompt !== 'string' || typeof t.model !== 'string' || !Number.isFinite(t.createdAt)) return null;
  // Historic tasks may use options that are no longer offered by the current catalog.
  const hasOptions = t.duration !== undefined || t.aspectRatio !== undefined || t.resolution !== undefined;
  if (hasOptions && (typeof t.aspectRatio !== 'string' || (t.aspectRatio !== 'adaptive' && !/^\d+:\d+$/.test(t.aspectRatio)) ||
      (t.model !== promptModel && (typeof t.resolution !== 'string' || !/^\d+[PK]$/.test(t.resolution))) ||
      typeof t.duration !== 'number' || !Number.isSafeInteger(t.duration) || t.duration < 1)) return null;
  return { id: t.id, status: t.status, prompt: t.prompt, model: t.model, audio: typeof t.audio === 'boolean' ? t.audio : undefined, duration: t.duration, resolution: t.resolution, aspectRatio: t.aspectRatio, hasReference: t.hasReference === true, createdAt: t.createdAt, updatedAt: Number.isFinite(t.updatedAt) ? t.updatedAt : t.createdAt, message: typeof t.message === 'string' ? t.message : STATUS_LABEL[t.status], videoUrl: safeVideo(t.videoUrl, t.id), videoStorage: t.model === promptModel ? undefined : ['saving', 'saved', 'failed'].includes(t.videoStorage || '') ? t.videoStorage : t.status === 'succeeded' ? 'saving' : undefined, videoStorageError: typeof t.videoStorageError === 'string' ? t.videoStorageError.slice(0, 500) : undefined, output: typeof t.output === 'string' ? t.output.slice(-24000) : undefined, upstreamTaskId: typeof t.upstreamTaskId === 'string' ? t.upstreamTaskId.slice(0, 256) : undefined, detail: typeof t.detail === 'string' ? t.detail.slice(0, 1000) : undefined, upstreamRequestId: typeof t.upstreamRequestId === 'string' ? t.upstreamRequestId.slice(0, 200) : undefined, upstreamStatus: Number.isInteger(t.upstreamStatus) ? t.upstreamStatus : undefined, upstreamCode: typeof t.upstreamCode === 'string' ? t.upstreamCode.slice(0, 80) : typeof t.upstreamCode === 'number' ? t.upstreamCode : undefined };
}
function readStored(): Stored {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE) || '{}');
    return { tasks: Array.isArray(value.tasks) ? value.tasks.map(asTask).filter((t: Task | null): t is Task => Boolean(t)).slice(0, 12) : [], pendingId: ID.test(value.pendingId || '') ? value.pendingId : null };
  } catch { return { tasks: [], pendingId: null }; }
}
function ratioLabel(value?: string) { return value === 'adaptive' ? '跟随参考图' : value || '模型默认'; }
function isActive(task: Task) { return task.status === 'queued' || task.status === 'running' || (task.status === 'succeeded' && task.videoStorage === 'saving'); }
function taskLabel(task: Task) {
  if (task.model === promptModel) {
    if (task.status === 'running') return '正在优化';
    if (task.status === 'succeeded') return '优化完成';
    if (task.status === 'failed') return '优化失败';
  }
  if (task.status === 'succeeded' && task.videoStorage === 'saving') return '正在保存';
  if (task.status === 'succeeded' && task.videoStorage === 'failed') return '保存失败';
  return STATUS_LABEL[task.status];
}
function Icon({ kind, size = 20 }: { kind: 'spark' | 'play' | 'image' | 'arrow' | 'film'; size?: number }) {
  const shapes = {
    spark: <path d="m12 3 2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4L12 3ZM20 2v4m-2-2h4" />,
    play: <path d="m9 5 10 7-10 7V5Z" />,
    image: <><rect x="3" y="3" width="18" height="18" rx="4" /><circle cx="8" cy="8" r="1" /><path d="m3 17 5-5 4 4 4-6 5 7" /></>,
    arrow: <path d="M5 12h14m-5-5 5 5-5 5" />,
    film: <><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M7 4v16M17 4v16M3 9h4m10 0h4M3 15h4m10 0h4" /></>,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{shapes[kind]}</svg>;
}
function ImagePreview({ file }: { file: File }) {
  const [url, setUrl] = useState('');
  useEffect(() => { const value = URL.createObjectURL(file); setUrl(value); return () => URL.revokeObjectURL(value); }, [file]);
  return url ? <img src={url} alt="视频参考图预览" /> : null;
}
async function getTask(path: string, signal?: AbortSignal) {
  const response = await fetch(`/api/video/${path}`, { signal, cache: 'no-store' });
  const value = await response.json();
  if (!response.ok) throw Object.assign(new Error(value.message || `查询任务失败（HTTP ${response.status}）`), { status: response.status });
  const task = asTask(value);
  if (!task) throw new Error('任务数据不完整，请稍后查询');
  return task;
}
function readableError(reason: unknown, fallback: string) {
  if (reason instanceof Error) {
    if (reason.name === 'TimeoutError' || reason.name === 'AbortError') return '请求等待超时，请先查询任务状态。';
    if (reason instanceof TypeError) return '网络连接中断，请先查询任务状态，避免重复提交。';
    if (reason instanceof SyntaxError) return '服务返回的数据无法读取，请先查询任务状态。';
    return reason.message || fallback;
  }
  return fallback;
}
function elapsed(created: number, now: number) {
  const seconds = Math.max(0, Math.floor((now - created) / 1000));
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

export default function VideoStudio() {
  const [stored, setStored] = useState<Stored>(readStored);
  const [selectedId, setSelectedId] = useState<string | null>(() => stored.tasks[0]?.id || null);
  const [mode, setMode] = useState<'text' | 'image'>('text');
  const [reference, setReference] = useState<File | null>(null);
  const [referenceNotice, setReferenceNotice] = useState('');
  const [prompt, setPrompt] = useState('');
  const { model, setModel, models, modelError, status: modelStatus, reloadModels } = useModelCatalog('video');
  const tools = useModelCatalog('video-tools');
  const [restorePrompt, setRestorePrompt] = useState<string | null>(null);
  const [copyNote, setCopyNote] = useState('');
  const modelsLoading = modelStatus === 'loading';
  const [audio, setAudio] = useState(true);
  const [duration, setDuration] = useState('6');
  const [resolution, setResolution] = useState('');
  const [aspectRatio, setAspectRatio] = useState('16:9');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [queryError, setQueryError] = useState('');
  const [storageError, setStorageError] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const refreshing = refreshingId !== null;
  const [now, setNow] = useState(Date.now());
  const submitLock = useRef(false);
  const selected = stored.tasks.find(task => task.id === selectedId) || null;
  const activeIds = stored.tasks.filter(isActive).map(task => task.id).join(',');
  const profile = videoProfile(model);
  const defaultsOnly = Boolean(model && !profile);
  const settings = profile && {
    resolution: profile.resolutions.includes(resolution) ? resolution : profile.defaultResolution,
    aspectRatio: mode === 'image' ? 'adaptive' : profile.ratios.includes(aspectRatio) ? aspectRatio : profile.ratios[0],
    duration: Math.min(profile.maxDuration, Math.max(profile.minDuration, Number(duration))),
    audio,
  };

  useEffect(() => { const previous = document.title; document.title = '视频生成 · AI Studio'; return () => { document.title = previous; }; }, []);
  const upsert = useCallback((task: Task) => setStored(current => ({ ...current, tasks: [task, ...current.tasks.filter(item => item.id !== task.id)].sort((a, b) => b.createdAt - a.createdAt).slice(0, 12) })), []);
  useEffect(() => {
    try { localStorage.setItem(STORAGE, JSON.stringify(stored)); setStorageError(false); }
    catch { setStorageError(true); }
  }, [stored]);
  useEffect(() => {
    if (!activeIds && !stored.pendingId) return;
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const ids = activeIds.split(',').filter(Boolean);
        await Promise.all(ids.map(async id => {
          try { const task = await getTask(`tasks/${id}`, controller.signal); if (!controller.signal.aborted) upsert(task); }
          catch (reason) {
            if (!controller.signal.aborted && reason instanceof Error && 'status' in reason && reason.status === 404) {
              setStored(current => ({ ...current, tasks: current.tasks.map(task => task.id === id ? { ...task, status: 'uncertain', message: '本地服务未找到这条任务记录。请先核对平台任务与使用日志，避免重复生成。' } : task) }));
            } else throw reason;
          }
        }));
        if (stored.pendingId && !submitLock.current) {
          const task = await getTask(`requests/${stored.pendingId}`, controller.signal);
          if (!controller.signal.aborted) { upsert(task); setSelectedId(task.id); setStored(current => ({ ...current, pendingId: current.pendingId === stored.pendingId ? null : current.pendingId })); setError(''); }
        }
        if (!controller.signal.aborted) setQueryError('');
      } catch (reason) { if (!controller.signal.aborted) setQueryError(readableError(reason, '状态查询暂时不可用')); }
      finally { if (!controller.signal.aborted) timer = setTimeout(poll, 3000); }
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [activeIds, stored.pendingId, upsert]);
  useEffect(() => {
    if (!activeIds) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [activeIds]);

  function removeTask(task: Task) {
    if (isActive(task) || refreshingId === task.id) return;
    setStored(current => ({ ...current, tasks: current.tasks.filter(item => item.id !== task.id) }));
    if (selectedId === task.id) {
      setSelectedId(stored.tasks.find(item => item.id !== task.id)?.id || null);
      setQueryError('');
    }
  }

  async function recoverPending() {
    if (!stored.pendingId || recovering) return;
    setRecovering(true);
    try { const task = await getTask(`requests/${stored.pendingId}`); upsert(task); setSelectedId(task.id); setStored(current => ({ ...current, pendingId: null })); setError(''); setQueryError(''); }
    catch (reason) { setQueryError(readableError(reason, '暂时无法找回任务')); }
    finally { setRecovering(false); }
  }
  async function refreshTask() {
    if (!selected || refreshing) return;
    setRefreshingId(selected.id);
    try {
      if (selected.videoStorage === 'failed') {
        const response = await fetch(`/api/video/tasks/${selected.id}/save`, { method: 'POST' });
        const value = await response.json();
        const task = response.ok && asTask(value);
        if (!task) throw new Error(value.message || '暂时无法重试保存');
        upsert(task);
      } else upsert(await getTask(`tasks/${selected.id}`));
      setQueryError('');
    }
    catch (reason) { setQueryError(readableError(reason, '查询失败')); }
    finally { setRefreshingId(null); }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    createTask(false);
  }

  function createTask(optimize: boolean) {
    if (submitLock.current || stored.pendingId || stored.tasks.some(isActive)) return;
    if (!prompt.trim()) { setError('先写下你想生成的画面。'); return; }
    if (defaultsOnly && mode === 'image') { setError('该模型仅支持文生视频，请切换模式或选择其他模型。'); return; }
    if (mode === 'image' && !reference) { setError('请先上传一张参考图。'); return; }
    if (!models.includes(model)) { setError('请选择当前可用的模型。'); return; }
    const body = new FormData();
    body.set('model', optimize ? promptModel : model);
    body.set('prompt', prompt.trim());
    if (settings) {
      body.set('duration', String(settings.duration));
      body.set('aspectRatio', settings.aspectRatio);
      if (!optimize) {
        body.set('resolution', settings.resolution);
        body.set('audio', String(settings.audio));
      }
      if (mode === 'image' && reference) body.set('reference', reference);
    }
    void sendTask(body);
  }

  function regenerate(source: Task) {
    if (!canRegenerate(source)) { setError('原任务已超出 7 天有效期。'); return; }
    const body = new FormData();
    body.set('model', upscaleModel);
    body.set('sourceId', source.id);
    void sendTask(body);
  }

  async function sendTask(body: FormData) {
    if (submitLock.current || stored.pendingId || stored.tasks.some(isActive)) return;
    submitLock.current = true; setSubmitting(true); setError(''); setQueryError('');
    const pendingId = crypto.randomUUID();
    // Persist the submission ID before contacting the server so a lost response can be recovered.
    try { localStorage.setItem(STORAGE, JSON.stringify({ ...stored, pendingId })); }
    catch { setStorageError(true); }
    setStored(current => ({ ...current, pendingId }));
    body.set('clientRequestId', pendingId);
    try {
      const response = await fetch('/api/video/tasks', { method: 'POST', body, signal: AbortSignal.timeout(90000) });
      const data = await response.json();
      if (!response.ok) {
        if (response.status >= 400 && response.status < 500) setStored(current => ({ ...current, pendingId: null }));
        throw new Error(data.message || `提交失败（HTTP ${response.status}）`);
      }
      const task = asTask(data);
      if (!task) throw new Error('未能确认提交结果，请先找回任务。');
      upsert(task); setSelectedId(task.id); setNow(Date.now()); setStored(current => ({ ...current, pendingId: null }));
    } catch (reason) { setError(readableError(reason, '连接中断，正在查询提交结果，请勿重复提交。')); }
    finally { submitLock.current = false; setSubmitting(false); }
  }
  function chooseReference(file: File | undefined, source: 'upload' | 'paste' = 'upload') {
    if (!file) return;
    setReferenceNotice('');
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) { setError('参考图仅支持 JPG、PNG 或 WebP。'); return; }
    if (file.size > 10 * 1024 * 1024) { setError('参考图不能超过 10MB。'); return; }
    setReference(file); setMode('image'); setError('');
    if (source === 'paste') setReferenceNotice(reference ? '参考图已替换，已切换为图生视频。' : '图片已放入参考图区域，已切换为图生视频。');
  }
  function handlePromptPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    if (submitting || submitLock.current) return;
    const image = Array.from(event.clipboardData.items)
      .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
      .map(item => item.getAsFile())
      .find((file): file is File => Boolean(file))
      ?? Array.from(event.clipboardData.files).find(file => file.type.startsWith('image/'));
    if (!image || defaultsOnly) return;
    // Mixed text/image clipboard content keeps the browser's normal text insertion.
    if (!event.clipboardData.getData('text/plain')) event.preventDefault();
    chooseReference(image, 'paste');
  }
  const canOptimize = settings && settings.duration >= 4 && settings.duration <= 15;
  const optimized = selected?.model === promptModel && selected.status === 'succeeded' ? selected.output : undefined;
  const generating = Boolean(activeIds);
  const locked = submitting || Boolean(stored.pendingId) || generating;
  return <main className="video-studio-app">
    <header className="mv-heading">
      <div className="mv-brand"><span className="mv-brand-icon"><Icon kind="film" size={24} /></span><div><strong>视频<span>生成</span></strong><small>让灵感动起来</small></div></div>
      <div className={`mv-connection${modelError ? ' is-offline' : ''}`}><i />{modelsLoading ? '正在加载模型' : modelError ? '模型列表暂不可用' : `${models.length} 个模型可选`}</div>
    </header>
    <section className="mv-intro"><div><p className="mv-eyebrow">YOUR NEXT STORY STARTS HERE</p><h1>想象，开始流动<span>。</span></h1><p>用一段描述，或一张图片，开启你的下一段影像。</p></div>{model && <span className="mv-intro-note"><Icon kind="spark" />{modelLabel(model)} · {profile ? `${profile.minDuration}–${profile.maxDuration} 秒` : '模型默认参数'}</span>}</section>
    <div className="mv-workspace">
      <form className="mv-form mv-card" onSubmit={submit}>
        <div className="mv-card-heading"><h2>创作设置</h2><span>01 / CREATE</span></div>
        <div className="mv-field">
          <label htmlFor="mv-model">生成模型</label>
          <div className="mv-select-wrap">
            <select id="mv-model" aria-describedby={models.length ? "video-model-guide" : undefined} value={model} disabled={modelsLoading || submitting || !models.length}
              onChange={event => { setModel(event.target.value); setError(''); }}>
              {!models.length && <option value="">{modelsLoading ? '正在加载模型…' : '暂无可用模型'}</option>}
              {models.map(value => <option key={value} value={value}>{modelLabel(value)}</option>)}
            </select>
          </div>
          {models.length > 0 && <ModelGuide id="video-model-guide" model={model} context="video" />}
          {modelError && <div className="mv-inline-error" role="alert">{modelError}<button type="button" onClick={reloadModels}>重新连接</button></div>}
        </div>
        <div className="mv-mode" aria-label="视频生成方式"><button type="button" className={mode === 'text' ? 'is-active' : ''} aria-pressed={mode === 'text'} disabled={submitting} onClick={() => { setMode('text'); setReferenceNotice(''); }}><Icon kind="spark" size={17} />文生视频</button><button type="button" className={mode === 'image' ? 'is-active' : ''} aria-pressed={mode === 'image'} disabled={submitting || defaultsOnly} onClick={() => setMode('image')}><Icon kind="image" size={17} />图生视频</button></div>
        {mode === 'image' && <div className="mv-reference"><label className={`mv-upload${reference ? ' has-image' : ''}`} htmlFor="mv-reference">{reference ? <><ImagePreview file={reference} /><span className="mv-filename">{reference.name}</span></> : <><Icon kind="image" size={27} /><strong>上传画面参考</strong><small>JPG、PNG、WebP · 最大 10MB</small></>}<input id="mv-reference" type="file" accept="image/jpeg,image/png,image/webp" disabled={submitting || defaultsOnly} onChange={event => { chooseReference(event.target.files?.[0]); event.target.value = ''; }} /></label><div className="mv-reference-note"><small>{profile?.family === 'wan' ? '短边至少 240 像素，长短边比例不超过 8:1。' : '发送前等比压缩，保留完整画面。'}</small>{reference && <button type="button" disabled={submitting} onClick={() => { setReference(null); setReferenceNotice(''); }}>移除图片</button>}</div></div>}
        <div className="mv-field"><label htmlFor="mv-prompt">画面描述 <span>描述主体、动作和镜头运动</span></label><div className="mv-prompt-wrap"><textarea id="mv-prompt" aria-describedby="mv-paste-hint" onPaste={handlePromptPaste} value={prompt} maxLength={4000} disabled={submitting} onChange={event => setPrompt(event.target.value)} placeholder={mode === 'text' ? '例如：晨光穿过森林，镜头缓缓向前推进，光影在薄雾中流动……' : '希望画面如何运动？例如：人物轻轻转头，镜头缓慢拉近，背景树叶随风摇动……'} /><span className="mv-counter">{prompt.length} / 4000</span></div><p id="mv-paste-hint" className={`mv-paste-hint${referenceNotice ? ' is-success' : ''}`} role="status">{defaultsOnly ? '该模型仅支持文生视频，使用网关默认参数。' : referenceNotice || '支持直接粘贴图片，自动放入参考图区域。'}</p></div>
        {tools.models.includes(promptModel) && settings && <div className="mv-tool-row">
          <button type="button" aria-describedby="prompt-model-guide" disabled={locked || !canOptimize || !prompt.trim() || (mode === 'image' && !reference)}
            onClick={() => createTask(true)}><Icon kind="spark" size={15} />优化提示词</button>
          {!canOptimize && <small>请先把时长调至 4–15 秒</small>}
          {restorePrompt !== null && <button type="button" disabled={submitting} onClick={() => { setPrompt(restorePrompt); setRestorePrompt(null); }}>撤销应用</button>}
          <ModelGuide id="prompt-model-guide" context="tool" model={promptModel} />
        </div>}
        {tools.modelError && <div className="mv-inline-error">辅助工具加载失败<button type="button" onClick={tools.reloadModels}>重新加载</button></div>}
        <div className="mv-examples"><span>试试灵感</span>{EXAMPLES.map(example => <button type="button" key={example.title} disabled={submitting} onClick={() => setPrompt(example.prompt)}>{example.title}<span>↗</span></button>)}</div>
        {profile && settings && <>
          <div className="mv-options">
            <div className="mv-field">
              <label htmlFor="mv-ratio">画幅</label>
              <select id="mv-ratio" value={settings.aspectRatio} disabled={submitting || mode === 'image'} onChange={event => setAspectRatio(event.target.value)}>
                {mode === 'image' ? <option value="adaptive">跟随参考图</option> : profile.ratios.map(value =>
                  <option key={value} value={value}>{value} {ratioNames[value]}</option>)}
              </select>
            </div>
            <div className="mv-field">
              <label htmlFor="mv-resolution">清晰度</label>
              <select id="mv-resolution" value={settings.resolution} disabled={submitting} onChange={event => setResolution(event.target.value)}>
                {profile.resolutions.map(value => <option key={value} value={value}>{value}</option>)}
              </select>
            </div>
          </div>
          <div className="mv-field mv-duration-field">
            <label htmlFor="mv-duration">时长<output htmlFor="mv-duration">{settings.duration}<small> 秒</small></output></label>
            <input id="mv-duration" type="range" min={profile.minDuration} max={profile.maxDuration} step={1} value={settings.duration} disabled={submitting}
              onChange={event => setDuration(event.target.value)} aria-label="时长" aria-valuetext={`${settings.duration} 秒`} aria-describedby="mv-duration-range" />
            <div id="mv-duration-range" className="mv-duration-range"><span>{profile.minDuration} 秒</span><span>拖动调节 · 每格 1 秒</span><span>{profile.maxDuration} 秒</span></div>
          </div>
          <label className="mv-audio">
            <input type="checkbox" checked={audio} disabled={submitting} onChange={event => setAudio(event.target.checked)} />
            生成声音
          </label>
          <p className="mv-preference-note">{modelLabel(model)} · {settings.duration} 秒 · {settings.resolution} · {ratioLabel(settings.aspectRatio)} · {audio ? '有声' : '静音'}</p>
        </>}
        {tools.models.includes(upscaleModel) && model === 'MiniMax-H3' && settings?.resolution === '768P' &&
          <p className="mv-paste-hint">标准版 768P 成片可在 7 天内申请 2K 再生成，需网关开通权限。</p>}
        {defaultsOnly && mode === 'image' && <div className="mv-alert" role="alert">该模型无法使用参考图。请切回文生视频，或选择支持首帧的模型。</div>}
        {error && <div className="mv-alert" role="alert">{error}</div>}
        <button className="mv-generate" type="submit" aria-busy={locked} disabled={locked || modelsLoading || Boolean(modelError) || !models.length || !prompt.trim() || (mode === 'image' && (!reference || defaultsOnly))}>{locked ? <><span className="mv-spinner" />{submitting ? '正在提交…' : generating ? stored.tasks.some(task => task.videoStorage === 'saving') ? '正在保存…' : stored.tasks.some(t => isActive(t) && t.model === promptModel) ? '正在优化提示词…' : '正在生成…' : '正在确认提交…'}</> : <><Icon kind="spark" />生成视频<Icon kind="arrow" /></>}</button>
        <p className="mv-submit-note">生成期间按钮自动锁定 · 可刷新页面查看进度</p>
      </form>
      <section className="mv-result mv-card" aria-labelledby="mv-preview-heading">
        <div className="mv-card-heading"><h2 id="mv-preview-heading">{selected?.model === promptModel ? '提示词优化' : '影像预览'}</h2><span>02 / PREVIEW</span></div>
        {optimized ? <div className="mv-optimized">
          <p>{optimized}</p>
          <div className="mv-tool-row">
            <button type="button" disabled={submitting || optimized.length > 4000 || prompt === optimized} onClick={() => {
              setRestorePrompt(prompt); setPrompt(optimized);
            }}>{prompt === optimized ? '已应用' : '应用到画面描述'}</button>
            <button type="button" onClick={async () => {
              try { await navigator.clipboard.writeText(optimized); setCopyNote('已复制'); }
              catch { setCopyNote('请手动选中文字复制'); }
              window.setTimeout(() => setCopyNote(''), 2200);
            }}>{copyNote || '复制提示词'}</button>
            {optimized.length > 4000 && <small>优化结果超过 4000 字，请复制并精简后使用。</small>}
          </div>
        </div> : <div className={`mv-screen${selected?.status === 'succeeded' && selected.videoUrl ? ' has-video' : ''}`}>
          {selected?.status === 'succeeded' && selected.videoUrl ? <video key={selected.videoUrl} src={selected.videoUrl} controls playsInline preload="metadata" aria-label="生成的视频" onError={() => setQueryError('本地视频暂时无法播放，请刷新状态或尝试下载视频。')} /> : <><div className="mv-orbit mv-orbit-one" /><div className="mv-orbit mv-orbit-two" /><div className="mv-preview-top"><span>{modelLabel(selected?.model || model || 'AI STUDIO')}</span><span>VIDEO STUDIO</span></div><div className="mv-preview-copy"><span className={`mv-preview-icon${selected && isActive(selected) ? ' is-generating' : ''}`}><Icon kind={selected && isActive(selected) ? 'spark' : 'play'} size={28} /></span><h3>{selected ? taskLabel(selected) : '每个故事，都值得被看见'}</h3><p>{selected ? selected.message : '写下你的画面，让灵感在这里发生。'}</p>{selected && isActive(selected) && <small>已等待 {elapsed(selected.createdAt, now)}</small>}</div><div className="mv-preview-bottom"><span>{selected ? (selected.resolution ? `${ratioLabel(selected.aspectRatio)} · ${selected.resolution}` : '模型默认参数') : 'TEXT / IMAGE TO VIDEO'}</span><span className="mv-screen-dots">● ● ●</span></div></>}
        </div>}
        {selected && tools.models.includes(upscaleModel) && canRegenerate(selected) && <div className="mv-tool-row mv-upscale">
          <button type="button" aria-describedby="upscale-model-guide" disabled={locked} onClick={() => regenerate(selected)}>再生成 2K 视频</button>
          <ModelGuide id="upscale-model-guide" context="tool" model={upscaleModel} />
        </div>}
        {selected ? <div className="mv-task-detail"><div className="mv-task-title"><span className={`mv-status mv-status-${selected.status}`}><i />{taskLabel(selected)}</span><button type="button" className="mv-text-button" disabled={refreshing} onClick={refreshTask}>{refreshing ? '正在处理…' : selected.videoStorage === 'failed' ? '重试保存' : '刷新状态'}</button></div><p className="mv-task-prompt">{selected.prompt}</p><div className="mv-task-meta"><span>任务模型 · {modelLabel(selected.model)}</span><span>{selected.duration ? `${selected.duration} 秒` : '模型默认参数'}</span>{selected.resolution && <span>{selected.resolution}</span>}{selected.audio !== undefined && <span>{selected.audio ? '有声' : '静音'}</span>}<span>{selected.model === promptModel ? '提示词优化' : selected.hasReference ? '图生视频' : '文生视频'}</span></div>{selected.status === 'succeeded' && selected.videoUrl && <div className="mv-result-actions"><a className="mv-primary-link" href={`${selected.videoUrl}?download=1`} download>下载视频<Icon kind="arrow" size={17} /></a><small>已保存到项目本地，预览和下载均使用本地文件</small></div>}{selected.videoStorageError && <p className="mv-alert">{selected.videoStorageError}</p>}{selected.status === 'uncertain' && <p className="mv-alert">{selected.message} 系统不会自动重新生成。</p>}{selected.detail && <p className="mv-alert">上游详情：{selected.detail}</p>}<details className="mv-task-id"><summary>任务信息</summary><p>本地任务编号：{selected.id}</p>{selected.upstreamTaskId && <p>上游任务编号：{selected.upstreamTaskId}</p>}{selected.upstreamRequestId && <p>上游请求编号：{selected.upstreamRequestId}</p>}{selected.upstreamStatus !== undefined && <p>上游 HTTP 状态：{selected.upstreamStatus}</p>}{selected.upstreamCode !== undefined && <p>上游错误码：{selected.upstreamCode}</p>}{selected.output && !optimized && <pre>{selected.output}</pre>}</details></div> : <div className="mv-how"><div><b>01</b><strong>构思画面</strong><p>让动作和镜头更具体</p></div><div><b>02</b><strong>交给模型</strong><p>进度自动保存在本机</p></div><div><b>03</b><strong>预览成片</strong><p>打开原视频保存灵感</p></div></div>}
        {queryError && <div className="mv-query-note" role="status">状态提示：{queryError}。查询只会读取任务，不会再次生成。</div>}
      </section>
    </div>
    {stored.pendingId && !submitting && <div className="mv-pending" role="status"><div><strong>提交结果还未确认</strong><p>正在通过提交编号找回任务。请先核对平台任务与使用日志，避免重复扣费。</p><small>提交编号：{stored.pendingId}</small></div><div><button type="button" onClick={recoverPending} disabled={recovering}>{recovering ? '正在查找…' : '查找已提交任务'}</button><button type="button" className="mv-text-button" onClick={() => { setStored(current => ({ ...current, pendingId: null })); setQueryError(''); setError(''); }}>已核对平台，允许新任务</button></div></div>}
    {storageError && <p className="mv-alert" role="alert">浏览器无法保存历史。请保留任务编号，避免关闭页面后丢失入口。</p>}
    <section className="mv-history" aria-labelledby="mv-history-heading">
      <div className="mv-history-heading"><div><h2 id="mv-history-heading">最近创作 <span>{stored.tasks.length.toString().padStart(2, '0')}</span></h2><p>保留本浏览器最近 12 个任务，点击继续查看。删除仅移除记录，本地视频仍保留。</p></div><span>YOUR CREATIVE ARCHIVE</span></div>
      {stored.tasks.length ? <div className="mv-history-grid">{stored.tasks.map(task => {
        const deletingDisabled = isActive(task) || refreshingId === task.id;
        const deleteTitle = isActive(task) ? '任务正在生成或保存，完成后可删除记录' : deletingDisabled ? '正在查询此任务，请稍后删除' : '删除这条历史记录，保留本地视频文件';
        return <div key={task.id} className={`mv-history-item${selectedId === task.id ? ' is-selected' : ''}`}>
          <button type="button" className="mv-history-select" aria-pressed={selectedId === task.id} onClick={() => { setSelectedId(task.id); setQueryError(''); }}>
            <span className="mv-history-art"><Icon kind={task.model === promptModel ? 'spark' : task.hasReference ? 'image' : 'film'} size={25} /><small>{task.model === promptModel ? '提示词优化' : task.model === upscaleModel ? '2K 再生成' : ratioLabel(task.aspectRatio)}</small></span>
            <span className="mv-history-content"><span className="mv-history-row"><strong>{task.prompt}</strong><span className={`mv-status mv-status-${task.status}`}>{taskLabel(task)}</span></span><span className="mv-history-bottom">{modelLabel(task.model)}<time>{new Date(task.createdAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })}</time></span></span>
          </button>
          <button type="button" className="mv-history-delete" aria-label={`删除历史记录：${task.prompt}`} title={deleteTitle} disabled={deletingDisabled} onClick={() => removeTask(task)}>删除</button>
        </div>;
      })}</div> : <div className="mv-history-empty"><Icon kind="film" size={22} /><span>你的第一段影像，从上方开始。</span></div>}
    </section>
    <footer className="mv-footer"><span>AI Video Studio</span><span>把想象留在画面里。</span></footer>
  </main>;
}
