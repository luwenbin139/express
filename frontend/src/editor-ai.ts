import { readImageStream } from './image-stream.mjs';
import { modelResultCrop } from './english-refinement.mjs';
import { editorModelGeometry } from './editor-region.mjs';
import { ctx, makeCanvas, readImage } from './editor-processing';
import { maskBounds, pngBlob, upstreamMask } from './english-refinement-canvas';

export async function editRegion(source: HTMLCanvasElement, selection: HTMLCanvasElement, instruction: string, model: string, status: (message: string) => void, signal: AbortSignal) {
  if (!maskBounds(selection)) throw new Error('请先框选要修改的区域');
  if (!instruction.trim()) throw new Error('请填写局部修改要求');
  if (!model) throw new Error('请先选择图片模型');
  const geometry = editorModelGeometry(source.width, source.height);
  const prepared = makeCanvas(geometry.width, geometry.height), mask = makeCanvas(geometry.width, geometry.height);
  const output = ctx(prepared); output.fillStyle = '#fff'; output.fillRect(0, 0, prepared.width, prepared.height);
  output.drawImage(source, geometry.x, geometry.y, geometry.contentWidth, geometry.contentHeight);
  ctx(mask).drawImage(selection, geometry.x, geometry.y, geometry.contentWidth, geometry.contentHeight);
  const data = new FormData();
  data.append('prompt', `图片为当前完整画面，透明蒙版区域为允许修改的范围。仅按要求修改该区域，保持其余内容、构图、透视、位置和光照一致，不重排画面。\n修改要求：${instruction.trim()}`);
  data.append('model', model); data.append('size', `${geometry.width}x${geometry.height}`);
  data.append('images', await pngBlob(prepared), 'base.png'); data.append('mask', await pngBlob(upstreamMask(mask)), 'mask.png');
  const files = [...data.values()].filter((item): item is File => item instanceof File);
  if (files.some(file => file.size > 20 * 1024 * 1024) || files.reduce((sum, file) => sum + file.size, 0) > 40 * 1024 * 1024) throw new Error('底图和蒙版合计需小于40MB，单张小于20MB');
  signal.throwIfAborted(); status('正在提交局部修改…');
  const response = await fetch('/api/english/refine-image-stream', { method: 'POST', body: data, signal });
  const image = await readImage(await readImageStream(response, { onStatus: status, signal }));
  signal.throwIfAborted();
  const crop = modelResultCrop(geometry, image.naturalWidth, image.naturalHeight);
  if (image.naturalWidth !== geometry.width || image.naturalHeight !== geometry.height) status(`模型返回 ${image.naturalWidth} × ${image.naturalHeight}，正在适配原画布并合成选区…`);
  const full = makeCanvas(source.width, source.height);
  ctx(full).drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, source.width, source.height);
  const bounds = maskBounds(selection)!;
  const patch = makeCanvas(bounds.width, bounds.height), cropMask = makeCanvas(bounds.width, bounds.height);
  ctx(patch).drawImage(full, -bounds.x, -bounds.y); ctx(cropMask).drawImage(selection, -bounds.x, -bounds.y);
  ctx(patch).globalCompositeOperation = 'destination-in'; ctx(patch).drawImage(cropMask, 0, 0);
  return { patch, mask: cropMask, x: bounds.x, y: bounds.y };
}
