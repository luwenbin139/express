import { applyMatte, compositeRepair, maskBounds, maskTensor, normalizeMatte, repairRegion, rgbTensor } from './editor-image.mjs';

export function makeCanvas(width: number, height: number) {
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height; return canvas;
}
export function ctx(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('浏览器无法使用图片画布');
  return context;
}
export function readImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image(); image.onload = () => resolve(image); image.onerror = () => reject(new Error('图片读取失败')); image.src = source;
  });
}
export class EditorProcessor {
  private worker: Worker | null = null;
  private sequence = 0;
  private pending: { reject: (reason: Error) => void; timeout: ReturnType<typeof setTimeout> } | null = null;
  cancel() {
    this.worker?.terminate(); this.worker = null;
    if (this.pending) { clearTimeout(this.pending.timeout); this.pending.reject(new Error('已取消处理，原图片已保留')); this.pending = null; }
  }
  private async run(kind: 'repair' | 'cutout', rgb: Float32Array, status: (message: string) => void, mask?: Float32Array): Promise<Float32Array> {
    this.worker ||= new Worker(new URL('./editor-worker.ts', import.meta.url), { type: 'module' });
    const worker = this.worker, id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const finish = () => { if (this.pending) clearTimeout(this.pending.timeout); this.pending = null; worker.onmessage = null; worker.onerror = null; };
      this.pending = { reject, timeout: setTimeout(() => this.cancel(), 240_000) };
      worker.onerror = () => { finish(); worker.terminate(); this.worker = null; reject(new Error('本地处理引擎运行失败，请重试或使用手动覆盖')); };
      worker.onmessage = ({ data }) => {
        if (data.id !== id) return;
        if (data.status) status(data.status);
        else if (data.error) { finish(); reject(new Error(data.error)); }
        else { finish(); resolve(data.result); }
      };
      worker.postMessage({ id, kind, rgb, mask }, mask ? [rgb.buffer, mask.buffer] : [rgb.buffer]);
    });
  }
  async repair(source: HTMLCanvasElement, selection: HTMLCanvasElement, status: (message: string) => void) {
    const original = ctx(source).getImageData(0, 0, source.width, source.height);
    const painted = ctx(selection).getImageData(0, 0, source.width, source.height);
    const bounds = maskBounds(painted.data, source.width, source.height);
    if (!bounds) throw new Error('请先涂抹要擦除的文字，笔迹应覆盖完整字形与边缘');
    const region = repairRegion(bounds, source.width, source.height), size = 512;
    const input = makeCanvas(size, size), mask = makeCanvas(size, size);
    ctx(input).fillStyle = '#fff'; ctx(input).fillRect(0, 0, size, size);
    ctx(input).drawImage(source, region.x, region.y, region.width, region.height, 0, 0, size, size);
    ctx(mask).drawImage(selection, region.x, region.y, region.width, region.height, 0, 0, size, size);
    const result = await this.run('repair', rgbTensor(ctx(input).getImageData(0, 0, size, size).data), status, maskTensor(ctx(mask).getImageData(0, 0, size, size).data));
    const pixels = ctx(input).createImageData(size, size), count = size * size;
    for (let i = 0; i < count; i++) { for (let c = 0; c < 3; c++) pixels.data[i * 4 + c] = result[c * count + i]; pixels.data[i * 4 + 3] = 255; }
    ctx(input).putImageData(pixels, 0, 0);
    const repaired = makeCanvas(source.width, source.height);
    ctx(repaired).drawImage(source, 0, 0); ctx(repaired).drawImage(input, region.x, region.y, region.width, region.height);
    original.data.set(compositeRepair(original.data, ctx(repaired).getImageData(0, 0, source.width, source.height).data, painted.data));
    ctx(repaired).putImageData(original, 0, 0); return repaired;
  }
  async cutout(source: HTMLCanvasElement, status: (message: string) => void) {
    const size = 320, input = makeCanvas(size, size);
    ctx(input).fillStyle = '#fff'; ctx(input).fillRect(0, 0, size, size); ctx(input).drawImage(source, 0, 0, size, size);
    const pixels = ctx(input).getImageData(0, 0, size, size), rgb = rgbTensor(pixels.data, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]);
    const result = normalizeMatte(await this.run('cutout', rgb, status));
    for (let i = 0; i < size * size; i++) { pixels.data[i * 4] = 255; pixels.data[i * 4 + 1] = 255; pixels.data[i * 4 + 2] = 255; pixels.data[i * 4 + 3] = result[i]; }
    ctx(input).putImageData(pixels, 0, 0);
    const matte = makeCanvas(source.width, source.height); ctx(matte).drawImage(input, 0, 0, source.width, source.height);
    const original = ctx(source).getImageData(0, 0, source.width, source.height);
    original.data.set(applyMatte(original.data, ctx(matte).getImageData(0, 0, source.width, source.height).data));
    ctx(matte).putImageData(original, 0, 0); return matte;
  }
}
