import AppNavigation from './AppNavigation';
import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { NavLink } from 'react-router-dom';
import { Canvas, Textbox } from 'fabric';
import type { FabricObject } from 'fabric';
import { editorBackground, editorImageLayer, editorReplacement } from './editor-fabric.mjs';
import { validateImage } from './editor-image.mjs';
import { ctx, EditorProcessor, makeCanvas, readImage } from './editor-processing';
import { selectionRectangle } from './editor-region.mjs';
import { editRegion } from './editor-ai';
import './image-editor.css';

type Tool = 'select' | 'repair' | 'cover' | 'sample' | 'region';
type EditorLayer = FabricObject & { editorName?: string; editorKind?: string };
type Snapshot = { base: string; objects: object[] };
type TextStyle = { text: string; fontFamily: string; fontSize: number; fill: string; fontWeight: string; charSpacing: number; textAlign: 'left' | 'center' | 'right' };
const DEFAULT_TEXT: TextStyle = { text: '在这里输入新文字', fontFamily: 'sans-serif', fontSize: 48, fill: '#20231f', fontWeight: 'normal', charSpacing: 0, textAlign: 'left' };
const FONTS = [['sans-serif', '系统黑体'], ['serif', '系统宋体'], ['"Kaiti SC", "KaiTi", serif', '楷体'], ['Arial, sans-serif', 'Arial'], ['"Times New Roman", serif', 'Times New Roman']];

export default function ImageEditor() {
  const element = useRef<HTMLCanvasElement>(null), overlay = useRef<HTMLCanvasElement>(null), viewport = useRef<HTMLDivElement>(null);
  const editor = useRef<Canvas | null>(null), base = useRef<HTMLCanvasElement | null>(null), original = useRef('');
  const baseData = useRef('');
  const selection = useRef<HTMLCanvasElement | null>(null), stroke = useRef<{ x: number; y: number } | null>(null);
  const processor = useRef(new EditorProcessor()), locked = useRef(false), restoring = useRef(false), alive = useRef(false);
  const history = useRef<Snapshot[]>([]), future = useRef<Snapshot[]>([]), zoomRef = useRef(1), dimensions = useRef({ width: 0, height: 0 });
  const [size, setSize] = useState<{ width: number; height: number } | null>(null), [name, setName] = useState('图片');
  const [tool, setTool] = useState<Tool>('select'), [brush, setBrush] = useState(32), [zoom, setZoom] = useState(1);
  const [processing, setProcessing] = useState(false), [modelProcessing, setModelProcessing] = useState(false);
  const aiAbort = useRef<AbortController | null>(null);
  const [models, setModels] = useState<string[]>([]), [model, setModel] = useState(''), [modelError, setModelError] = useState(''), [catalogAttempt, setCatalogAttempt] = useState(0);
  const [instruction, setInstruction] = useState('');
  const [busy, setBusy] = useState(false), [message, setMessage] = useState('导入一张成品图，开始擦字、改字或抠图。'), [error, setError] = useState('');
  const [color, setColor] = useState('#ffffff'), [hasMask, setHasMask] = useState(false), [style, setStyle] = useState<TextStyle>(DEFAULT_TEXT);
  const [selected, setSelected] = useState(false), [layers, setLayers] = useState<EditorLayer[]>([]), [selectedLayer, setSelectedLayer] = useState<EditorLayer | null>(null);
  const [historyVersion, setHistoryVersion] = useState(0);

  const refresh = () => {
    const canvas = editor.current; if (!canvas) return;
    setLayers(canvas.getObjects() as EditorLayer[]);
    const item = canvas.getActiveObject();
    setSelected(item instanceof Textbox); setSelectedLayer((item as EditorLayer) || null);
    if (item instanceof Textbox) setStyle({ text: item.text, fontFamily: item.fontFamily, fontSize: item.fontSize, fill: String(item.fill), fontWeight: String(item.fontWeight), charSpacing: item.charSpacing, textAlign: item.textAlign as TextStyle['textAlign'] });
  };
  const capture = () => {
    if (!base.current || !editor.current || restoring.current) return;
    const snapshot = { base: baseData.current, objects: editor.current.getObjects().map(item => item.toObject(['objectCaching', 'editorName', 'editorKind'])) };
    const last = history.current.at(-1);
    if (last?.base === snapshot.base && JSON.stringify(last.objects) === JSON.stringify(snapshot.objects)) return;
    const limit = dimensions.current.width * dimensions.current.height > 4_000_000 ? 5 : 12;
    history.current = [...history.current.slice(-(limit - 1)), snapshot]; future.current = []; setHistoryVersion(value => value + 1); refresh();
  };
  const paintOverlay = () => {
    const target = overlay.current, mask = selection.current; if (!target || !mask) return;
    const output = ctx(target); output.clearRect(0, 0, target.width, target.height); output.drawImage(mask, 0, 0);
    output.globalCompositeOperation = 'source-in'; output.fillStyle = '#e46b4c'; output.fillRect(0, 0, target.width, target.height); output.globalCompositeOperation = 'source-over';
  };
  const clearMask = () => {
    const mask = selection.current; if (mask) ctx(mask).clearRect(0, 0, mask.width, mask.height);
    setHasMask(false); paintOverlay();
  };
  const setBackground = (image: HTMLCanvasElement) => {
    base.current = image; baseData.current = image.toDataURL('image/png');
    if (editor.current) { editor.current.backgroundImage = editorBackground(image); editor.current.requestRenderAll(); }
  };
  const resize = (value: number) => {
    const canvas = editor.current, { width, height } = dimensions.current; if (!canvas || !width) return;
    const next = Math.max(0.05, Math.min(3, value)); zoomRef.current = next; setZoom(next);
    canvas.setDimensions({ width: Math.max(1, Math.round(width * next)), height: Math.max(1, Math.round(height * next)) });
    canvas.setZoom(next);
  };
  const fit = () => resize(Math.min(1, Math.max(100, (viewport.current?.clientWidth || 900) - 64) / dimensions.current.width, 680 / dimensions.current.height));

  useEffect(() => {
    alive.current = true;
    const previousTitle = document.title; document.title = '图片编辑 - AI Image Studio';
    const canvas = new Canvas(element.current!, { width: 900, height: 600, preserveObjectStacking: true, selection: true, enableRetinaScaling: false });
    editor.current = canvas;
    canvas.on('selection:created', refresh); canvas.on('selection:updated', refresh); canvas.on('selection:cleared', refresh);
    canvas.on('object:modified', capture); canvas.on('text:editing:exited', capture);
    return () => { document.title = previousTitle; alive.current = false; processor.current.cancel(); aiAbort.current?.abort(); editor.current = null; void canvas.dispose(); };
  }, []);
  useEffect(() => {
    const canvas = editor.current; if (!canvas) return;
    canvas.selection = tool === 'select' && !busy;
    canvas.getObjects().forEach(item => { item.selectable = tool === 'select' && !busy; item.evented = tool === 'select' && !busy; });
    if (tool !== 'select') canvas.discardActiveObject(); canvas.requestRenderAll(); refresh();
  }, [tool, size, busy]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (history.current.length > 1) event.preventDefault(); };
    window.addEventListener('beforeunload', warn); return () => window.removeEventListener('beforeunload', warn);
  }, []);

  useEffect(() => {
    const controller = new AbortController(); setModelError('');
    fetch('/api/image-models', { signal: controller.signal }).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || '无法获取模型列表');
      const list = Array.isArray(data.models) ? [...new Set<string>(data.models.filter((item: unknown) => typeof item === 'string' && item.trim()))] : [];
      if (!list.length) throw new Error('服务端未返回可用图片模型，请检查服务配置');
      setModels(list); setModel(value => list.includes(value) ? value : list.includes(data.defaultModel) ? data.defaultModel : list[0]);
    }).catch(reason => { if (!controller.signal.aborted) setModelError(reason instanceof Error ? reason.message : '无法获取模型列表'); });
    return () => controller.abort();
  }, [catalogAttempt]);

  const work = async (action: () => Promise<void>) => {
    if (locked.current) return; locked.current = true; setBusy(true); setError('');
    if (editor.current) { editor.current.discardActiveObject(); editor.current.getObjects().forEach(item => { item.selectable = false; item.evented = false; }); editor.current.requestRenderAll(); }
    try { await action(); } catch (reason) { if (alive.current) setError(reason instanceof Error ? reason.message : '图片处理失败'); }
    finally {
      locked.current = false;
      if (alive.current) { setBusy(false); refresh(); }
    }
  };
  const importFile = (file: File) => void work(async () => {
    // Validate bytes/type before decoding; dimensions are checked again before canvas allocation.
    validateImage({ width: 1, height: 1, size: file.size, type: file.type });
    const url = URL.createObjectURL(file);
    try {
      const image = await readImage(url); if (!alive.current) return;
      validateImage({ width: image.naturalWidth, height: image.naturalHeight, size: file.size, type: file.type });
      const bitmap = makeCanvas(image.naturalWidth, image.naturalHeight); ctx(bitmap).drawImage(image, 0, 0);
      editor.current!.clear(); dimensions.current = { width: bitmap.width, height: bitmap.height }; setSize({ ...dimensions.current });
      setBackground(bitmap); original.current = baseData.current;
      selection.current = makeCanvas(bitmap.width, bitmap.height); history.current = []; future.current = []; clearMask(); capture(); fit();
      setName(file.name.replace(/\.[^.]+$/, '')); setTool('select'); setMessage('图片已载入。先涂抹旧字并擦除，再添加新文字；也可以直接一键抠图。');
    } finally { URL.revokeObjectURL(url); }
  });
  const insertFile = (file: File) => void work(async () => {
    if (!base.current || !editor.current) return;
    validateImage({ width: 1, height: 1, size: file.size, type: file.type });
    const url = URL.createObjectURL(file);
    try {
      const image = await readImage(url); if (!alive.current) return;
      validateImage({ width: image.naturalWidth, height: image.naturalHeight, size: file.size, type: file.type });
      const bitmap = makeCanvas(image.naturalWidth, image.naturalHeight); ctx(bitmap).drawImage(image, 0, 0);
      const layer = Object.assign(editorImageLayer(bitmap, dimensions.current.width, dimensions.current.height), { editorName: file.name, editorKind: 'image' });
      editor.current.add(layer); editor.current.setActiveObject(layer); setTool('select'); clearMask(); capture();
      setMessage('图片已插入为独立图层，可拖动、缩放、旋转；底图尺寸保持不变。');
    } finally { URL.revokeObjectURL(url); }
  });
  const closeDocument = () => {
    if (locked.current) return;
    editor.current?.clear(); editor.current?.setDimensions({ width: 900, height: 600 }); editor.current?.setZoom(1);
    base.current = null; baseData.current = ''; original.current = ''; selection.current = null; stroke.current = null;
    history.current = []; future.current = []; dimensions.current = { width: 0, height: 0 }; zoomRef.current = 1;
    setSize(null); setName('图片'); setZoom(1); setTool('select'); setHasMask(false); setStyle(DEFAULT_TEXT); setColor('#ffffff'); setInstruction('');
    setLayers([]); setSelected(false); setSelectedLayer(null); setError(''); setHistoryVersion(value => value + 1);
    setMessage('已关闭当前图片，可以重新导入图片。');
  };
  const restore = async (snapshot: Snapshot) => {
    restoring.current = true;
    try {
      const image = await readImage(snapshot.base); if (!alive.current) return;
      const bitmap = makeCanvas(image.width, image.height); ctx(bitmap).drawImage(image, 0, 0);
      await editor.current!.loadFromJSON({ objects: snapshot.objects }); setBackground(bitmap); clearMask(); refresh();
    } finally { restoring.current = false; }
  };
  const travel = (direction: 'undo' | 'redo') => void work(async () => {
    const backward = direction === 'undo'; if (backward ? history.current.length < 2 : future.current.length === 0) return;
    const snapshot = backward ? history.current.at(-2)! : future.current.at(-1)!;
    await restore(snapshot);
    if (backward) future.current.push(history.current.pop()!); else history.current.push(future.current.pop()!);
    setHistoryVersion(value => value + 1); setMessage(backward ? '已撤销上一步操作' : '已重做操作');
  });
  const point = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return { x: Math.max(0, Math.min(dimensions.current.width, (event.clientX - bounds.left) / bounds.width * dimensions.current.width)), y: Math.max(0, Math.min(dimensions.current.height, (event.clientY - bounds.top) / bounds.height * dimensions.current.height)) };
  };
  const pointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (locked.current || !base.current || !selection.current || event.button !== 0) return;
    const p = point(event); event.preventDefault();
    if (tool === 'sample') {
      const pixel = ctx(base.current).getImageData(Math.min(base.current.width - 1, Math.floor(p.x)), Math.min(base.current.height - 1, Math.floor(p.y)), 1, 1).data;
      setColor(`#${Array.from(pixel.slice(0, 3)).map(value => value.toString(16).padStart(2, '0')).join('')}`); setTool('cover'); setMessage('已取样背景颜色，涂抹旧字后点击「用此颜色覆盖」。'); return;
    }
    event.currentTarget.setPointerCapture(event.pointerId); stroke.current = p;
    if (tool === 'region') { clearMask(); return; }
    const context = ctx(selection.current); context.fillStyle = '#fff'; context.beginPath(); context.arc(p.x, p.y, brush / 2, 0, Math.PI * 2); context.fill(); setHasMask(true); paintOverlay();
  };
  const pointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!stroke.current || !selection.current || locked.current) return;
    const p = point(event), context = ctx(selection.current);
    if (tool === 'region') {
      const rect = selectionRectangle(stroke.current, p, dimensions.current.width, dimensions.current.height);
      context.clearRect(0, 0, selection.current.width, selection.current.height);
      if (rect) { context.fillStyle = '#fff'; context.fillRect(rect.x, rect.y, rect.width, rect.height); }
      setHasMask(Boolean(rect)); paintOverlay(); return;
    }
    context.strokeStyle = '#fff'; context.lineWidth = brush; context.lineCap = 'round'; context.lineJoin = 'round';
    context.beginPath(); context.moveTo(stroke.current.x, stroke.current.y); context.lineTo(p.x, p.y); context.stroke(); stroke.current = p; paintOverlay();
  };
  const pointerEnd = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (tool === 'region' && stroke.current && event.type !== 'pointercancel') pointerMove(event);
    stroke.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const process = (kind: 'repair' | 'cutout') => void work(async () => {
    if (!base.current || !selection.current) return;
    setProcessing(true);
    let result: HTMLCanvasElement;
    try { result = kind === 'repair' ? await processor.current.repair(base.current, selection.current, setMessage) : await processor.current.cutout(base.current, setMessage); }
    finally { if (alive.current) setProcessing(false); }
    if (!alive.current) return;
    setBackground(result); clearMask(); capture();
    setMessage(kind === 'repair' ? '旧字已擦除，涂抹区域外保持原图。现在可以添加新文字。' : '背景已去除，可导出透明 PNG；复杂发丝、半透明物体请放大检查边缘。');
  });
  const fillMask = (erase = false) => {
    if (!base.current || !selection.current || !hasMask || locked.current) return;
    const result = makeCanvas(base.current.width, base.current.height), fill = makeCanvas(result.width, result.height);
    ctx(result).drawImage(base.current, 0, 0); ctx(fill).drawImage(selection.current, 0, 0);
    ctx(fill).globalCompositeOperation = 'source-in'; ctx(fill).fillStyle = color; ctx(fill).fillRect(0, 0, fill.width, fill.height);
    ctx(result).globalCompositeOperation = erase ? 'destination-out' : 'source-over'; ctx(result).drawImage(fill, 0, 0); ctx(result).globalCompositeOperation = 'source-over';
    setBackground(result); clearMask(); capture(); setMessage(erase ? '涂抹区域已擦为透明，可继续抠图。' : '已用选定颜色覆盖旧字，可以添加新文字。');
  };
  const addText = () => {
    if (!size || locked.current || !editor.current) return;
    const text = new Textbox(style.text || '新文字', { ...style, originX: 'left', originY: 'top', width: Math.min(size.width * 0.7, Math.max(160, style.fontSize * 7)), left: size.width * 0.15, top: size.height * 0.3, cornerColor: '#28695f', borderColor: '#28695f', transparentCorners: false });
    setTool('select'); editor.current.add(text); editor.current.setActiveObject(text); editor.current.requestRenderAll(); capture(); refresh(); setMessage('拖动文字调整位置，拖动控制点缩放或旋转；双击文字可直接修改。');
  };
  const changeText = (patch: Partial<TextStyle>) => {
    setStyle(value => ({ ...value, ...patch }));
    const text = editor.current?.getActiveObject(); if (!(text instanceof Textbox)) return;
    text.set(patch); text.setCoords(); editor.current!.requestRenderAll(); setLayers(editor.current!.getObjects() as EditorLayer[]);
  };
  const removeLayer = () => {
    const canvas = editor.current; if (!canvas || locked.current) return;
    const objects = canvas.getActiveObjects(); if (!objects.length) return;
    canvas.discardActiveObject(); canvas.remove(...objects); canvas.requestRenderAll(); capture(); refresh();
  };
  const visibleImage = () => {
    const canvas = editor.current!; canvas.discardActiveObject();
    return canvas.toCanvasElement(1 / zoomRef.current, { width: dimensions.current.width * zoomRef.current, height: dimensions.current.height * zoomRef.current });
  };
  const refineRegion = () => void work(async () => {
    if (!base.current || !selection.current || !hasMask || !editor.current) return;
    if (!instruction.trim()) throw new Error('请填写局部修改要求');
    if (!model) throw new Error('请先选择图片模型');
    const source = visibleImage(), mask = makeCanvas(source.width, source.height); ctx(mask).drawImage(selection.current, 0, 0);
    const controller = new AbortController(); aiAbort.current = controller; setModelProcessing(true);
    try {
      const result = await editRegion(source, mask, instruction, model, text => { if (alive.current) setMessage(text); }, controller.signal);
      if (!alive.current || controller.signal.aborted) return;
      const layer = Object.assign(editorReplacement(result.patch, result.mask, result.x, result.y), { editorName: `局部修改：${instruction.trim().slice(0, 24)}`, editorKind: 'replacement' });
      editor.current.add(layer); setTool('select'); clearMask(); capture(); editor.current.requestRenderAll();
      setMessage('局部修改已覆盖原选区，选区外保持不变。结果在独立图层，可撤销或删除。');
    } catch (reason) {
      if (controller.signal.aborted) { if (alive.current) setMessage('已取消局部修改，当前图片保持不变。'); }
      else { if (alive.current) setMessage('局部修改未完成，当前图片和选区已保留，可重试。'); throw reason; }
    } finally { aiAbort.current = null; if (alive.current) setModelProcessing(false); }
  });
  const exportImage = () => {
    const canvas = editor.current; if (!canvas || !size || locked.current) return;
    canvas.discardActiveObject(); canvas.requestRenderAll();
    const output = canvas.toCanvasElement(1 / zoomRef.current, { width: size.width * zoomRef.current, height: size.height * zoomRef.current });
    output.toBlob(blob => {
      if (!blob) { setError('PNG 导出失败，请降低图片尺寸后重试'); return; }
      const url = URL.createObjectURL(blob), link = document.createElement('a'); link.href = url; link.download = `${name}-编辑.png`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 30_000);
      setMessage('PNG 已导出，保留原图尺寸和透明背景，不包含涂抹标记。');
    }, 'image/png');
  };
  const reset = () => void work(async () => { if (!original.current) return; await restore({ base: original.current, objects: [] }); capture(); setMessage('已恢复导入时的图片，可通过撤销找回编辑。'); });

  return <main className="app-shell image-editor">
    <header className="app-topbar">
      <NavLink className="app-brand" to="/generator"><span className="app-brand-mark" aria-hidden="true" /><strong>AI Image Studio</strong></NavLink>
      <AppNavigation />
    </header>
    <section className="ie-heading"><div><p className="ie-eyebrow">IMAGE EDITOR</p><h1>让成品图，再改好一点。</h1><p>擦字、抠图、叠加图片，也能让模型修改选中区域。</p></div><span className="ie-local-badge"><i />本地工具免费</span></section>
    <div className="ie-toolbar">
      <label className={`ie-import ie-primary ${busy ? 'is-disabled' : ''}`}>{size ? '更换底图' : '导入图片'}<input type="file" accept="image/png,image/jpeg,image/webp" aria-label="导入待编辑图片" disabled={busy} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) importFile(file); }} /></label>
      <label className={`ie-import ${busy || !size ? 'is-disabled' : ''}`}>＋ 插入图片<input type="file" accept="image/png,image/jpeg,image/webp" aria-label="插入图片图层" disabled={busy || !size} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) insertFile(file); }} /></label>
      <div className="ie-history" data-version={historyVersion}><button disabled={busy || history.current.length < 2} onClick={() => travel('undo')}>↶ 撤销</button><button disabled={busy || !future.current.length} onClick={() => travel('redo')}>↷ 重做</button><button disabled={busy || !size} onClick={reset}>恢复原图</button></div>
      <button className="ie-export ie-primary" disabled={!size || busy} onClick={exportImage}>导出 PNG <span aria-hidden="true">↗</span></button>
    </div>
    <div className="ie-layout">
      <aside className="ie-sidebar">
        <section><p className="ie-section-label">01 / 处理底图</p><div className="ie-tool-grid">
          <button disabled={!size || busy} aria-pressed={tool === 'select'} onClick={() => setTool('select')}><span aria-hidden="true">↖</span>选择移动</button>
          <button disabled={!size || busy} aria-pressed={tool === 'repair'} onClick={() => { if (tool === 'region') clearMask(); setTool('repair'); }}><span aria-hidden="true">✦</span>涂抹擦字</button>
          <button disabled={!size || busy} aria-pressed={tool === 'cover'} onClick={() => { if (tool === 'region') clearMask(); setTool('cover'); }}><span aria-hidden="true">▧</span>纯色覆盖</button>
          <button disabled={!size || busy} onClick={() => process('cutout')}><span aria-hidden="true">◌</span>一键抠图</button>
        </div>
        <p className="ie-hint">擦字、覆盖和抠图只处理底图，新增图层会保留。</p>
        {(tool === 'repair' || tool === 'cover' || tool === 'sample') && <div className="ie-tool-options">
          <label htmlFor="ie-brush">涂抹大小 <span>{brush} px</span></label><input id="ie-brush" type="range" min="4" max="180" value={brush} disabled={busy} onChange={event => setBrush(Number(event.target.value))} />
          <p className="ie-hint">涂满旧字和边缘，尽量避开要保留的内容。</p>
          {tool === 'repair' ? <button className="ie-primary ie-full" disabled={!hasMask || busy} onClick={() => process('repair')}>擦除并修复背景</button> : <><div className="ie-color-row"><label htmlFor="ie-cover-color">覆盖颜色</label><input id="ie-cover-color" type="color" value={color} disabled={busy} onChange={event => setColor(event.target.value)} /><button disabled={busy} aria-pressed={tool === 'sample'} onClick={() => setTool('sample')}>从图片取色</button></div><button className="ie-primary ie-full" disabled={!hasMask || busy} onClick={() => fillMask()}>用此颜色覆盖</button></>}
          <div className="ie-inline-actions"><button disabled={!hasMask || busy} onClick={clearMask}>清除涂抹</button><button disabled={!hasMask || busy} onClick={() => fillMask(true)}>擦为透明</button></div>
        </div>}
        </section>
        <section><p className="ie-section-label">02 / 添加新文字</p><label className="ie-sr-only" htmlFor="ie-text">文字内容</label><textarea id="ie-text" rows={3} value={style.text} disabled={busy} onChange={event => changeText({ text: event.target.value })} onBlur={capture} />
          <div className="ie-field"><label htmlFor="ie-font">字体</label><select id="ie-font" value={style.fontFamily} disabled={busy} onChange={event => { changeText({ fontFamily: event.target.value }); capture(); }}>{FONTS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></div>
          <div className="ie-two-fields"><div className="ie-field"><label htmlFor="ie-font-size">字号</label><input id="ie-font-size" type="number" min="6" max="800" value={style.fontSize} disabled={busy} onChange={event => changeText({ fontSize: Math.min(800, Math.max(6, Number(event.target.value) || 6)) })} onBlur={capture} /></div><div className="ie-field"><label htmlFor="ie-text-color">颜色</label><input id="ie-text-color" type="color" value={/^#[0-9a-f]{6}$/i.test(style.fill) ? style.fill : '#20231f'} disabled={busy} onChange={event => changeText({ fill: event.target.value })} onBlur={capture} /></div></div>
          <div className="ie-two-fields"><div className="ie-field"><label htmlFor="ie-weight">字重</label><select id="ie-weight" disabled={busy} value={style.fontWeight} onChange={event => { changeText({ fontWeight: event.target.value }); capture(); }}><option value="normal">常规</option><option value="bold">加粗</option></select></div><div className="ie-field"><label htmlFor="ie-spacing">字距</label><input id="ie-spacing" type="number" min="-100" max="1000" step="10" disabled={busy} value={style.charSpacing} onChange={event => changeText({ charSpacing: Math.max(-100, Math.min(1000, Number(event.target.value) || 0)) })} onBlur={capture} /></div></div>
          <div className="ie-field"><label htmlFor="ie-align">对齐</label><select id="ie-align" value={style.textAlign} disabled={busy} onChange={event => { changeText({ textAlign: event.target.value as TextStyle['textAlign'] }); capture(); }}><option value="left">左对齐</option><option value="center">居中</option><option value="right">右对齐</option></select></div>
          <button className="ie-full ie-add-text" disabled={!size || busy} onClick={addText}>＋ 添加文字</button>
          {selected && <button className="ie-full ie-delete" disabled={busy} onClick={removeLayer}>删除选中文字</button>}
          <p className="ie-hint">新增文字可随时修改。双击画布上的文字编辑，拖动控制点调整大小和旋转。</p>
        </section>
        <section><p className="ie-section-label">03 / 模型局部修改</p>
          <button className="ie-full ie-region-button" disabled={!size || busy} aria-pressed={tool === 'region'} onClick={() => { clearMask(); setTool('region'); setMessage('在画布上拖出矩形选区，再填写要求并生成。'); }}>▣ 框选修改区域</button>
          <p className="ie-hint">拖动框选橙色区域，模型将看到当前可见画面；返回结果只覆盖选区，保留其他区域和已有图层。</p>
          <div className="ie-field"><label htmlFor="ie-model">图片模型</label><select id="ie-model" value={model} disabled={busy || !models.length} onChange={event => setModel(event.target.value)}>{!models.length && <option value="">{modelError ? '模型列表获取失败' : '正在加载模型…'}</option>}{models.map(item => <option key={item} value={item}>{item}</option>)}</select></div>
          {modelError && <div className="ie-model-error" role="alert">{modelError}<button disabled={busy} onClick={() => setCatalogAttempt(value => value + 1)}>重新加载模型</button></div>}
          <div className="ie-field"><label htmlFor="ie-instruction">局部修改要求</label><textarea id="ie-instruction" rows={4} maxLength={10000} value={instruction} disabled={busy} onChange={event => setInstruction(event.target.value)} placeholder="例如：把选区中的红色衣服改成蓝色，保留纹理和光影。" /></div>
          <div className="ie-inline-actions"><button disabled={!hasMask || busy} onClick={clearMask}>清除选区</button><span className="ie-selection-status">{hasMask ? '已选中区域' : '尚未选择区域'}</span></div>
          <button className="ie-primary ie-full" disabled={!size || !hasMask || !instruction.trim() || !model || busy} onClick={refineRegion}>生成并覆盖选区</button>
          {modelProcessing && <button className="ie-full" onClick={() => aiAbort.current?.abort()}>取消局部修改</button>}
          <p className="ie-hint">调用已配置的图片 API，会上传当前画面与选区蒙版；费用取决于模型服务商。</p>
        </section>
      </aside>
      <section className="ie-canvas-panel" aria-label="图片编辑工作区">
        <div className="ie-canvas-top"><div><strong>{size ? name : '等待导入图片'}</strong><span>{size ? `${size.width} × ${size.height} px` : 'PNG / JPG / WebP · 最大 20MB'}</span></div><div className="ie-canvas-actions"><div className="ie-zoom"><button disabled={!size || busy} aria-label="缩小画布" onClick={() => resize(zoom - 0.1)}>−</button><span>{Math.round(zoom * 100)}%</span><button disabled={!size || busy} aria-label="放大画布" onClick={() => resize(zoom + 0.1)}>＋</button><button disabled={!size || busy} onClick={fit}>适应</button></div>{size && <button className="ie-close" disabled={busy} onClick={closeDocument} title="关闭当前图片（请先导出需要保留的结果）" aria-label="关闭当前图片">✕ 关闭</button>}</div></div>
        <div className={`ie-viewport ${size ? 'has-image' : ''}`} ref={viewport}>
          {!size && <div className="ie-empty"><div className="ie-empty-art" aria-hidden="true">Aa<span>✦</span></div><h2>从一张成品图开始</h2><p>把想修改的图片导入这里。<br />旧文字可以擦掉，新文字可以继续编辑。</p><label className="ie-import ie-primary">选择图片<input type="file" accept="image/png,image/jpeg,image/webp" aria-label="选择图片开始编辑" disabled={busy} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) importFile(file); }} /></label><small>擦字、抠图与图层编辑在本机进行，模型局部修改使用 API</small></div>}
          <div className="ie-canvas-wrap" style={{ display: size ? 'block' : 'none', width: size ? Math.max(1, Math.round(size.width * zoom)) : 900, height: size ? Math.max(1, Math.round(size.height * zoom)) : 600 }}>
            <canvas ref={element} aria-label="图片与文字画布" />
            {size && <canvas ref={overlay} width={size.width} height={size.height} className={`ie-mask ${tool === 'sample' ? 'is-sample' : ''}`} aria-label={tool === 'region' ? '框选模型修改区域' : '涂抹要擦除的文字区域'} style={{ pointerEvents: tool === 'select' || busy ? 'none' : 'auto', opacity: tool === 'select' ? 0 : 0.45 }} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerEnd} onPointerCancel={pointerEnd} />}
          </div>
        </div>
        <div className="ie-status" role="status" aria-live="polite"><span className={busy ? 'ie-busy-dot' : ''} />{message}{processing && <button onClick={() => processor.current.cancel()}>取消处理</button>}</div>
        {error && <p className="ie-error" role="alert">{error}</p>}
        <div className="ie-layer-strip"><strong>编辑图层 <span>{layers.length}</span></strong>{layers.length ? layers.map((layer, index) => <button key={index} data-layer-kind={layer instanceof Textbox ? 'text' : layer.editorKind || 'image'} aria-pressed={layer === selectedLayer} disabled={busy} onClick={() => { setTool('select'); editor.current?.setActiveObject(layer); editor.current?.requestRenderAll(); refresh(); }}>{layer instanceof Textbox ? `文字：${layer.text.slice(0, 18) || '空文字'}` : layer.editorName || '图片图层'}</button>) : <span>添加文字、插入图片或局部修改后，可在这里选择图层。</span>}{selectedLayer && <button className="ie-delete" disabled={busy} onClick={removeLayer}>删除选中图层</button>}</div>
      </section>
    </div>
    <p className="ie-footnote">首次使用擦字或抠图时需下载开源模型，之后会使用缓存。复杂背景建议小范围分次擦除；字体以本机已安装字体为准。离开页面前请导出结果。</p>
  </main>;
}
