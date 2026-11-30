export function validateImage({ width, height, size, type }) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(type)) throw new Error('仅支持 PNG、JPG、WebP 图片');
  if (size > 20 * 1024 * 1024) throw new Error('图片不能超过 20MB');
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw new Error('图片尺寸无效');
  if (width > 8192 || height > 8192) throw new Error('图片最大边长为 8192 像素');
  if (width * height > 16_777_216) throw new Error('图片不能超过 1600 万像素，请先缩小图片');
}

export function maskBounds(data, width, height) {
  let left = width, top = height, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!data[(y * width + x) * 4 + 3]) continue;
    left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y);
  }
  return right < 0 ? null : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

export function repairRegion(bounds, width, height) {
  const size = Math.max(256, Math.max(bounds.width, bounds.height) + 128);
  const w = Math.min(size, width), h = Math.min(size, height);
  return { x: Math.max(0, Math.min(width - w, Math.floor(bounds.x + bounds.width / 2 - w / 2))), y: Math.max(0, Math.min(height - h, Math.floor(bounds.y + bounds.height / 2 - h / 2))), width: w, height: h };
}

export function rgbTensor(data, mean = [0, 0, 0], std = [1, 1, 1]) {
  const pixels = data.length / 4, out = new Float32Array(pixels * 3);
  for (let i = 0; i < pixels; i++) for (let c = 0; c < 3; c++) out[c * pixels + i] = (data[i * 4 + c] / 255 - mean[c]) / std[c];
  return out;
}
export function maskTensor(data) {
  const out = new Float32Array(data.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = data[i * 4 + 3] > 0 ? 1 : 0;
  return out;
}
export function normalizeMatte(data) {
  let min = Infinity, max = -Infinity;
  for (const value of data) { min = Math.min(min, value); max = Math.max(max, value); }
  return Uint8ClampedArray.from(data, value => Math.floor(max - min > 1e-8 ? (value - min) / (max - min) * 255 : value >= 0.5 ? 255 : 0));
}
export function compositeRepair(source, repaired, mask) {
  const out = new Uint8ClampedArray(source);
  for (let i = 0; i < out.length; i += 4) {
    const alpha = mask[i + 3] / 255;
    for (let c = 0; c < 3; c++) out[i + c] = Math.round(source[i + c] * (1 - alpha) + repaired[i + c] * alpha);
  }
  return out;
}
export function applyMatte(source, matte) {
  const out = new Uint8ClampedArray(source);
  for (let i = 0; i < out.length; i += 4) out[i + 3] = Math.round(source[i + 3] * matte[i + 3] / 255);
  return out;
}
