"use strict";

/**
 * 参考图压缩：发往上游 Images API 之前把每张参考图压到设定预算内。
 *
 * 为什么需要：当前网关（Tengine）对上游请求有约 37s 的硬超时；参考图越大，
 * 上传+模型处理越慢，高质量全图编辑会直接踩线 504。实测 5 张参考图从 9MB
 * 压到 457KB 后，同样质量的请求 34.3s 首发成功。
 *
 * 规则：
 *  - 每张参考图最长边默认 1280px、JPEG 质量 90；超过预算时按比例降尺寸/降质量。
 *  - PNG 透明通道保留（输出 WebP 带 alpha，避免 JPEG 把透明压成黑/白底）。
 *  - 蒙版（mask）永远不压缩——蒙版像素必须和底图严格对齐。
 *  - 【只缩不裁】参考图（尤其是角色的正面/侧面/背面三视图）必须整张保留，
 *    任何情况下不得裁切视图、不得只取正面视图；侧视图和背视图是模型还原
 *    转身、侧面动作和背面细节的唯一依据。压缩只做等比缩放 + 重编码。
 */

const sharp = require("sharp");

const DEFAULT_MAX_EDGE = 1280;
const DEFAULT_JPEG_QUALITY = 90;
const DEFAULT_TARGET_BYTES = 256 * 1024; // 单张目标 ≤256KB
const MIN_TARGET_BYTES = 32 * 1024;
const HARD_MAX_EDGE = 2048;

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function getCompressorConfig() {
  return {
    maxEdge: clampInt(process.env.IMAGE_REF_MAX_EDGE, 256, HARD_MAX_EDGE, DEFAULT_MAX_EDGE),
    quality: clampInt(process.env.IMAGE_REF_JPEG_QUALITY, 60, 100, DEFAULT_JPEG_QUALITY),
    targetBytes: clampInt(process.env.IMAGE_REF_TARGET_BYTES, MIN_TARGET_BYTES, 2 * 1024 * 1024, DEFAULT_TARGET_BYTES),
    enabled: process.env.IMAGE_REF_COMPRESS !== "0",
  };
}

function hasAlpha(metadata) {
  return Boolean(metadata.hasAlpha) || metadata.channels === 4;
}

/**
 * 压缩单张参考图。返回 { mimetype, buffer, size, originalSize, originalWidth, originalHeight, width, height }
 * 任何压缩失败都回退为原图（宁可慢一点，也不能因为压缩器故障导致请求失败）。
 */
async function compressReferenceImage(image, config = getCompressorConfig()) {
  const input = image && Buffer.isBuffer(image.buffer) ? image.buffer : null;
  if (!config.enabled || !input || input.length === 0) return image;

  try {
    const meta = await sharp(input).metadata();
    const width = meta.width || 0;
    const height = meta.height || 0;
    if (!width || !height) return image;

    const longest = Math.max(width, height);
    const alpha = hasAlpha(meta);
    const scale = Math.min(1, config.maxEdge / longest);
    const resizeWidth = Math.max(1, Math.round(width * scale));
    const resizeHeight = Math.max(1, Math.round(height * scale));

    const candidates = [];
    if (alpha) {
      // 带透明：用 WebP 保 alpha；先试目标尺寸+质量，不够再降质量
      for (const q of [config.quality, Math.max(60, config.quality - 10), 80]) {
        candidates.push({ format: "webp", quality: q, resizeWidth, resizeHeight });
      }
    } else {
      candidates.push({ format: "jpeg", quality: config.quality, resizeWidth, resizeHeight });
      candidates.push({ format: "jpeg", quality: Math.max(60, config.quality - 10), resizeWidth, resizeHeight });
      candidates.push({ format: "jpeg", quality: 80, resizeWidth: Math.round(resizeWidth * 0.8), resizeHeight: Math.round(resizeHeight * 0.8) });
    }

    let best = null;
    for (const c of candidates) {
      // 只缩不裁：按 EXIF 摆正后整张等比缩放，绝不 extract 裁切，保证三视图完整
      let pipeline = sharp(input).rotate();
      pipeline = pipeline.resize(c.resizeWidth, c.resizeHeight, { fit: "inside", withoutEnlargement: true });
      if (c.format === "webp") pipeline = pipeline.webp({ quality: c.quality, alphaQuality: 90 });
      else pipeline = pipeline.jpeg({ quality: c.quality, mozjpeg: true, chromaSubsampling: "4:4:4" });
      const out = await pipeline.toBuffer({ resolveWithObject: true });
      const mimetype = c.format === "webp" ? "image/webp" : "image/jpeg";
      const candidate = { mimetype, buffer: out.data, size: out.data.length, originalSize: input.length, originalWidth: width, originalHeight: height, width: out.info.width, height: out.info.height };
      if (!best) best = candidate;
      if (out.data.length <= config.targetBytes) { best = candidate; break; }
    }

    // 只有确实变小才采用压缩结果，否则保留原图（避免小图被重编码反而变大）
    if (best.size < input.length) return best;
    return image;
  } catch (error) {
    return image;
  }
}

async function compressReferenceImages(images, config) {
  const list = Array.isArray(images) ? images : [];
  // 串行压缩，避免一次性吃满 CPU/内存；参考图数量上限 16，串行耗时在百毫秒量级
  const out = [];
  for (const image of list) out.push(await compressReferenceImage(image, config));
  return out;
}

module.exports = {
  DEFAULT_MAX_EDGE,
  DEFAULT_JPEG_QUALITY,
  DEFAULT_TARGET_BYTES,
  getCompressorConfig,
  compressReferenceImage,
  compressReferenceImages,
};
