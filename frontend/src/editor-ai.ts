import { readImageStream } from './image-stream.mjs';
import { maskBounds } from './editor-image.mjs';
import { editorModelGeometry, modelResultCrop } from './editor-region.mjs';
import { ctx, makeCanvas, readImage } from './editor-processing';
import { canvasToBlob } from './image-tools';

export async function editRegion(source: HTMLCanvasElement, selection: HTMLCanvasElement, instruction: string, model: string, status: (message: string) => void, signal: AbortSignal) {
  const bounds = maskBounds(ctx(selection).getImageData(0, 0, selection.width, selection.height).data, selection.width, selection.height);
  if (!bounds) throw new Error('请先框选要修改的区域');
  if (!instruction.trim()) throw new Error('请填写局部修改要求');
  if (!model) throw new Error('请先选择图片模型');
  const geometry = editorModelGeometry(source.width, source.height);
  const prepared = makeCanvas(geometry.width, geometry.height), mask = makeCanvas(geometry.width, geometry.height);
  const output = ctx(prepared); output.fillStyle = '#fff'; output.fillRect(0, 0, prepared.width, prepared.height);
  output.drawImage(source, geometry.x, geometry.y, geometry.contentWidth, geometry.contentHeight);
  // 本地选区为不透明，模型蒙版要求可编辑区域透明，补齐的边缘保持不透明。
  const maskContext = ctx(mask);
  maskContext.fillStyle = '#000';
  maskContext.fillRect(0, 0, mask.width, mask.height);
  maskContext.globalCompositeOperation = 'destination-out';
  maskContext.drawImage(selection, geometry.x, geometry.y, geometry.contentWidth, geometry.contentHeight);
  const data = new FormData();
  data.append('prompt', `图片为当前完整画面，透明蒙版区域为允许修改的范围。仅按要求修改该区域，保持其余内容、构图、透视、位置和光照一致，不重排画面。\n修改要求：${instruction.trim()}`);
  data.append('model', model); data.append('size', `${geometry.width}x${geometry.height}`);
  data.append('images', await canvasToBlob(prepared, 'image/png'), 'base.png');
  data.append('mask', await canvasToBlob(mask, 'image/png'), 'mask.png');
  const files = [...data.values()].filter((item): item is File => item instanceof File);
  if (files.some(file => file.size > 20 * 1024 * 1024) || files.reduce((sum, file) => sum + file.size, 0) > 40 * 1024 * 1024) throw new Error('底图和蒙版合计需小于40MB，单张小于20MB');
  signal.throwIfAborted(); status('正在提交局部修改…');
  const response = await fetch('/api/editor/refine-image-stream', { method: 'POST', body: data, signal });
  const image = await readImage(await readImageStream(response, { onStatus: status, signal }));
  signal.throwIfAborted();
  const crop = modelResultCrop(geometry, image.naturalWidth, image.naturalHeight);
  if (image.naturalWidth !== geometry.width || image.naturalHeight !== geometry.height) status(`模型返回 ${image.naturalWidth} × ${image.naturalHeight}，正在适配原画布并合成选区…`);
  const full = makeCanvas(source.width, source.height);
  ctx(full).drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, source.width, source.height);
  const patch = makeCanvas(bounds.width, bounds.height), cropMask = makeCanvas(bounds.width, bounds.height);
  ctx(patch).drawImage(full, -bounds.x, -bounds.y); ctx(cropMask).drawImage(selection, -bounds.x, -bounds.y);
  ctx(patch).globalCompositeOperation = 'destination-in'; ctx(patch).drawImage(cropMask, 0, 0);
  return { patch, mask: cropMask, x: bounds.x, y: bounds.y };
}
