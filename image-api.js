const { randomUUID } = require("node:crypto");
const express = require("express");
const { getImageModelCatalog, getImageStreamRequest, validateImageModelRequest } = require("./image-request");
const {
  MAX_UPLOAD_IMAGES, MAX_REFINEMENT_PROMPT_CHARS, getRequestImageInput, parseMultipartImageRequest, parseRefinementUpload,
} = require("./image-uploads");
const { writeSseHead, sendSseEventIfWritable, startSseHeartbeat, streamImagesApi } = require("./image-stream");

function createImageRequestMetric(metrics, result = {}, endedAt = Date.now()) {
  const startedAt = Number.isFinite(metrics?.startedAt) ? metrics.startedAt : endedAt;
  const durationFromStart = (timestamp) =>
    Number.isFinite(timestamp) ? Math.max(0, timestamp - startedAt) : undefined;
  const record = {
    event: "image_request",
    requestId: metrics?.requestId ?? "",
    operation: metrics?.operation,
    imageCount: metrics?.imageCount,
    totalImageBytes: metrics?.totalImageBytes,
    size: metrics?.size,
    endpoint: metrics?.endpoint,
    model: metrics?.model,
    upstreamHttpStatus: result.upstreamHttpStatus ?? metrics?.upstreamHttpStatus,
    upstreamResponseMode: metrics?.upstreamResponseMode,
    upstreamHeartbeatCount: metrics?.upstreamHeartbeatCount,
    firstUpstreamEventMs: durationFromStart(metrics?.firstUpstreamEventAt),
    connectMs: durationFromStart(metrics?.upstreamConnectedAt),
    firstImageMs: durationFromStart(metrics?.firstImageAt),
    completedMs: durationFromStart(metrics?.completedAt),
    durationMs: Math.max(0, endedAt - startedAt),
    httpStatus: result.httpStatus,
    outcome: result.outcome || "unknown",
    errorStage: result.errorStage,
  };

  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));
}

function finishImageRequestMetric(req, result) {
  const metrics = req.imageRequestMetrics;
  if (!metrics || metrics.logged) {
    return;
  }

  metrics.logged = true;
  console.info(JSON.stringify(createImageRequestMetric(metrics, result)));
}

function enrichImageRequestMetrics(req, request) {
  if (!req.imageRequestMetrics) {
    return;
  }

  Object.assign(req.imageRequestMetrics, {
    operation: request.operation,
    imageCount: request.referenceImages.length,
    totalImageBytes: request.totalImageBytes,
    size: request.size,
    endpoint: request.endpoint,
    model: request.model,
  });
}

function initializeImageRequest(req, res, next) {
  const requestId = randomUUID();
  req.imageRequestMetrics = { requestId, startedAt: Date.now() };
  res.setHeader("X-Request-ID", requestId);
  next();
}

function rejectImageRequest(req, res, statusCode, message, errorStage) {
  writeSseHead(res, statusCode);
  sendSseEventIfWritable(res, "error", { message, requestId: req.imageRequestMetrics.requestId });
  finishImageRequestMetric(req, {
    outcome: statusCode === 429 ? "rate_limited" : statusCode >= 500 ? "configuration_error" : "rejected",
    httpStatus: statusCode,
    errorStage,
  });
  res.end();
}

function getImageRateLimitPerHour() {
  const limit = Number(process.env.IMAGE_RATE_LIMIT_PER_HOUR || 20);
  return Number.isSafeInteger(limit) && limit >= 0 ? limit : 20;
}

// 本机只有一个使用者，每个工作台独立计数，不需要按 IP 维护列表。
function createImageRateLimiter() {
  const limit = getImageRateLimitPerHour();
  let resetAt = 0;
  let count = 0;
  return (req, res, next) => {
    if (!limit) return next();
    const now = Date.now();
    if (now >= resetAt) {
      count = 0;
      resetAt = now + 3600000;
    }
    if (++count <= limit) return next();
    const message = "图片生成请求过于频繁，请稍后再试";
    if (req.imageRequestMetrics) return rejectImageRequest(req, res, 429, message, "rate_limit");
    res.status(429).json({ message });
  };
}

function generateImage(req, res) {
  let request;
  try {
    request = getImageStreamRequest(req, getRequestImageInput(req));
  } catch (error) {
    return rejectImageRequest(req, res, 400, error.message, "upload");
  }
  return streamImageRequest(req, res, request);
}

function refineImage(req, res) {
  const { images, mask } = req.refinement;
  const request = getImageStreamRequest(req, images);
  request.mask = mask;
  return streamImageRequest(req, res, request, MAX_REFINEMENT_PROMPT_CHARS);
}

async function streamImageRequest(req, res, request, maxPromptChars) {
  const invalid = await validateImageModelRequest(request, maxPromptChars);
  enrichImageRequestMetrics(req, request);
  if (res.destroyed) return;
  if (invalid) return rejectImageRequest(req, res, invalid.statusCode, invalid.message, invalid.errorStage);

  writeSseHead(res);
  const heartbeat = startSseHeartbeat(res);
  try {
    const result = await streamImagesApi(request, res, req.imageRequestMetrics);
    finishImageRequestMetric(req, result);
  } catch (error) {
    sendSseEventIfWritable(res, "error", { message: error.message, requestId: req.imageRequestMetrics.requestId });
    finishImageRequestMetric(req, { outcome: "server_error", httpStatus: 500, errorStage: "server" });
  } finally {
    clearInterval(heartbeat);
    res.end();
  }
}

function handleBodyError(error, req, res, next) {
  if (res.headersSent) return next(error);
  const isJson = req.is("application/json");
  const message = !isJson ? error.message : error.type === "entity.too.large"
    ? "JSON 请求体过大，请缩小参考图后重试" : "请求内容不是有效的 JSON";
  rejectImageRequest(req, res, 400, message, isJson ? "json" : "upload");
}

function createImageRouter() {
  const router = express.Router();
  router.get("/image-models", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      res.json({ ...await getImageModelCatalog(), maxReferenceImages: MAX_UPLOAD_IMAGES });
    } catch (error) {
      res.status(502).json({ message: error.message });
    }
  });
  router.post("/generate-image-stream", initializeImageRequest, createImageRateLimiter(),
    express.json({ limit: "60mb" }), parseMultipartImageRequest, generateImage, handleBodyError);
  router.post("/editor/refine-image-stream", createImageRateLimiter(), parseRefinementUpload,
    initializeImageRequest, refineImage);
  return router;
}

module.exports = { createImageRouter, createImageRequestMetric, getImageRateLimitPerHour, createImageRateLimiter };
