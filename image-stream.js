const { readErrorBody, safeDiagnostic } = require("./upstream-diagnostics");
const { compressReferenceImages } = require("./image-reference-compressor");
const { createImageGenerationPayload, createImageEditFormData } = require("./image-request");

const { h3Images } = require("./media-models.mjs");
const IMAGE_REQUEST_TIMEOUT_MS = 12 * 60 * 1000;
// 图片编辑使用上游 SSE，允许只有完成事件、没有阶段性预览；保留独立的请求超时。
const IMAGE_EDIT_REQUEST_TIMEOUT_MS = 3 * 60 * 1000;

// 图片接口的返回格式在不同兼容服务之间不完全一致，这里统一抽成浏览器可直接展示的 URL/data URL。
function isLikelyBase64Image(value) {
  return typeof value === "string" && value.length > 100 && /^[A-Za-z0-9+/=]+$/.test(value);
}

function normalizeImagePayload(value) {
  if (!value) {
    return null;
  }

  if (typeof value === "string") {
    if (value.startsWith("http://") || value.startsWith("https://") || value.startsWith("data:image/")) {
      return value;
    }

    if (isLikelyBase64Image(value)) {
      return `data:image/png;base64,${value}`;
    }

    return null;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const image = normalizeImagePayload(item);
      if (image) {
        return image;
      }
    }
    return null;
  }

  if (typeof value === "object") {
    return (
      normalizeImagePayload(value.url) ||
      normalizeImagePayload(value.image_url) ||
      normalizeImagePayload(value.b64_json) ||
      normalizeImagePayload(value.image_base64) ||
      normalizeImagePayload(value.result) ||
      normalizeImagePayload(value.data) ||
      normalizeImagePayload(value.output) ||
      normalizeImagePayload(value.content)
    );
  }

  return null;
}

function sendSseEvent(res, event, data) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function writeSseHead(res, statusCode = 200) {
  res.writeHead(statusCode, {
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "Content-Type": "text/event-stream; charset=utf-8",
  });
  res.flushHeaders();
}

function sendSseEventIfWritable(res, event, data) {
  if (!res.destroyed && !res.writableEnded) {
    sendSseEvent(res, event, data);
    return true;
  }

  return false;
}

function startSseHeartbeat(res) {
  const timer = setInterval(() => {
    sendSseEventIfWritable(res, "heartbeat", {
      source: "local",
      message: "生成仍在进行，请继续等待",
      timestamp: Date.now(),
    });
  }, 20000);

  res.on("close", () => {
    clearInterval(timer);
  });

  return timer;
}

function parseSseBlock(block) {
  const lines = block.split(/\r?\n/);
  const eventLine = lines.find((line) => line.startsWith("event:"));
  const data = lines
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");

  return {
    event: eventLine ? eventLine.slice(6).trim() : "message",
    data,
  };
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function getStreamImageMetadata(context) {
  return {
    model: context.model,
    api: context.operation === "edit" ? "images_edit" : "images_generation",
    endpoint: context.endpoint,
    requestId: context.requestId,
  };
}

function markFirstImage(context) {
  if (context.metrics && !context.metrics.firstImageAt) {
    context.metrics.firstImageAt = Date.now();
  }
}

function markStreamCompleted(context) {
  context.completed = true;
  if (context.metrics) {
    context.metrics.completedAt = Date.now();
  }
}

function getImagesApiErrorMessage(data) {
  if (isPlainObject(data) && isPlainObject(data.error) && typeof data.error.message === "string") {
    return data.error.message;
  }

  if (isPlainObject(data) && typeof data.message === "string") {
    return data.message;
  }

  return "图片服务返回了错误事件";
}

function sendImagesStreamError(context, message, options = {}) {
  if (context.completed) {
    return;
  }

  context.failed = true;
  sendSseEventIfWritable(context.res, "error", {
    message: safeDiagnostic(message, context.apiKey),
    ...(options.detail ? { detail: safeDiagnostic(options.detail, context.apiKey) } : {}),
    ...(options.errorCode ? { errorCode: safeDiagnostic(options.errorCode, context.apiKey) } : {}),
    ...(typeof options.retryable === "boolean" ? { retryable: options.retryable } : {}),
    ...getStreamImageMetadata(context),
  });
  markStreamCompleted(context);
}

function sendImagesUpstreamHeartbeat(context) {
  if (context.metrics) {
    context.metrics.upstreamHeartbeatCount = (context.metrics.upstreamHeartbeatCount || 0) + 1;
  }
  sendSseEventIfWritable(context.res, "heartbeat", {
    source: "upstream",
    message: "图片服务仍在生成，请继续等待",
    timestamp: Date.now(),
    ...getStreamImageMetadata(context),
  });
}

// 把 Images API 的生成/编辑事件翻译成前端稳定使用的 SSE 协议。
function processImagesSseBlock(block, context) {
  if (context.completed || !block.trim()) return;
  if (context.metrics && !context.metrics.firstUpstreamEventAt) {
    context.metrics.firstUpstreamEventAt = Date.now();
  }

  const parsed = parseSseBlock(block.trim());
  // 网关可能用事件或 SSE 注释保活；收到后立即转发，不等待成图。
  if (parsed.event === "keepalive" || parsed.event === "heartbeat"
    || (!parsed.data && block.trim().startsWith(":"))) {
    sendImagesUpstreamHeartbeat(context);
    return;
  }
  if (!parsed.data || parsed.data === "[DONE]") return;

  let data;
  try {
    data = JSON.parse(parsed.data);
  } catch (error) {
    return;
  }

  if (!isPlainObject(data)) {
    return;
  }

  const type = typeof data.type === "string" ? data.type : parsed.event;

  if (type === "keepalive" || type === "heartbeat") {
    sendImagesUpstreamHeartbeat(context);
    return;
  }

  if (type === "image_generation.partial_image" || type === "image_edit.partial_image") {
    const image = normalizeImagePayload(data.b64_json);
    if (image) {
      markFirstImage(context);
      sendSseEventIfWritable(context.res, "partial_image", {
        image,
        partialImageIndex: data.partial_image_index,
        ...getStreamImageMetadata(context),
      });
    }
    return;
  }

  if (type === "image_generation.completed" || type === "image_edit.completed") {
    processImagesJsonResponse(data.b64_json, context);
    return;
  }

  if (type === "error" || type.endsWith(".failed")) {
    sendImagesStreamError(context, getImagesApiErrorMessage(data));
  }
}

function processImagesSseChunk(chunk, state, context) {
  state.buffer += chunk;
  const blocks = state.buffer.split(/\r?\n\r?\n/);
  state.buffer = blocks.pop() || "";

  for (const block of blocks) {
    processImagesSseBlock(block, context);
  }
}

function flushImagesSseBuffer(state, context) {
  if (!state.buffer.trim()) {
    return;
  }

  processImagesSseBlock(state.buffer, context);
  state.buffer = "";
}

function processImagesJsonResponse(payload, context) {
  const image = normalizeImagePayload(payload);
  if (!image) {
    sendImagesStreamError(context, "图片服务已完成，但未返回可展示的图片");
    return false;
  }

  markFirstImage(context);
  const metadata = getStreamImageMetadata(context);
  sendSseEventIfWritable(context.res, "final_image", { image, ...metadata });
  sendSseEventIfWritable(context.res, "done", metadata);
  markStreamCompleted(context);
  return true;
}

function getBadUpstreamImageMessage(statusCode, contentType) {
  return `图片服务返回异常：HTTP ${statusCode} ${contentType}`;
}

function parseUpstreamImageError(body) {
  if (typeof body !== "string" || !body.trim()) {
    return { code: "", message: "" };
  }

  try {
    const payload = JSON.parse(body);
    const error = isPlainObject(payload) && isPlainObject(payload.error) ? payload.error : payload;

    return {
      code:
        isPlainObject(error) && typeof error.code === "string" && error.code.trim()
          ? error.code.trim()
          : isPlainObject(error) && typeof error.type === "string"
            ? error.type.trim()
            : "",
      message: isPlainObject(error) && typeof error.message === "string" ? error.message.trim() : "",
    };
  } catch (error) {
    return { code: "", message: "" };
  }
}

function getBadUpstreamImageError(statusCode, contentType, body, request = {}) {
  const parsed = parseUpstreamImageError(body);

  if (["insufficient_quota", "quota_exceeded", "billing_hard_limit_reached"].includes(parsed.code)
    || /token-plan\b.*\bquota\b.*\bexhausted\b/i.test(parsed.message)) {
    return {
      message: "上游图片服务的可用额度已用完，请补充额度或等待额度重置后重试。",
      detail: parsed.message,
      errorCode: parsed.code || "insufficient_quota",
      retryable: false,
    };
  }

  if (statusCode === 404 && request.operation === "edit" && /^wan2\.7-image(?:-pro)?$/.test(request.model || "")
    && /^api not found\.?$/i.test(parsed.message)) {
    return {
      message: `当前图片网关无法调用 ${request.model} 的编辑接口，请在网关配置该模型的参考图与局部编辑支持后重试。`,
      detail: parsed.message,
      errorCode: parsed.code || "image_edit_route_unavailable",
      retryable: false,
    };
  }

  if (statusCode === 429 || parsed.code === "rate_limit_exceeded") {
    const isRequestsPerMinuteLimit = /requests-per-minute/i.test(parsed.message);

    return {
      message: isRequestsPerMinuteLimit
        ? "上游图片服务的每分钟请求次数已达上限，请稍后再试。"
        : "上游图片服务暂时限流，请稍后再试。",
      detail: parsed.message,
      errorCode: parsed.code || "rate_limit_exceeded",
      retryable: true,
    };
  }

  return {
    message: getBadUpstreamImageMessage(statusCode, contentType),
    detail: parsed.message || (typeof body === "string" ? body.slice(0, 500) : ""),
    ...(parsed.code ? { errorCode: parsed.code } : {}),
  };
}

function createImagesStreamContext(request, res, metrics) {
  return {
    completed: false,
    failed: false,
    operation: request.operation,
    endpoint: request.endpoint,
    model: request.model,
    apiKey: request.provider.apiKey,
    requestId: metrics?.requestId ?? "",
    metrics,
    res,
  };
}

async function consumeImagesSseResponse(upstreamResponse, context) {
  if (!upstreamResponse.body) {
    sendImagesStreamError(context, "图片服务没有返回可读取的响应流");
    return;
  }

  const reader = upstreamResponse.body.getReader();
  const decoder = new TextDecoder();
  const state = { buffer: "" };

  try {
    while (!context.completed) {
      const { done, value } = await reader.read();
      if (value) {
        processImagesSseChunk(decoder.decode(value, { stream: !done }), state, context);
      }

      if (done) {
        break;
      }
    }

    if (!context.completed) {
      const remainder = decoder.decode();
      if (remainder) {
        processImagesSseChunk(remainder, state, context);
      }
      flushImagesSseBuffer(state, context);
    }
  } finally {
    if (context.completed) {
      await reader.cancel().catch(() => {});
    }
    reader.releaseLock();
  }

  if (!context.completed) {
    sendImagesStreamError(context, "图片生成流已结束，但未返回最终图片");
  }
}

async function submitImageRequest(request, res, metrics) {
  const controller = new AbortController();
  const url = new URL(`${request.provider.baseUrl}${request.endpoint}`);
  const context = createImagesStreamContext(request, res, metrics);
  let timedOut = false;
  const requestTimeoutMs = request.operation === "edit" && !h3Images.includes(request.model) ? IMAGE_EDIT_REQUEST_TIMEOUT_MS : IMAGE_REQUEST_TIMEOUT_MS;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, requestTimeoutMs);
  const closeUpstream = () => controller.abort();
  res.once("close", closeUpstream);

  sendSseEventIfWritable(res, "status", {
    message: request.operation === "edit" ? "正在上传参考图并连接图片编辑服务..." : "正在连接图片生成服务...",
    ...getStreamImageMetadata(context),
  });

  try {
    const headers = {
      Authorization: `Bearer ${request.provider.apiKey}`,
      Accept: h3Images.includes(request.model) ? "application/json" : "text/event-stream, application/json",
    };
    let body;

    if (request.operation === "edit") {
      body = createImageEditFormData(request.prompt, request.size, request.referenceImages, request.model, request.mask);
    } else {
      body = JSON.stringify(createImageGenerationPayload(request.prompt, request.size, request.model));
      headers["Content-Type"] = "application/json";
    }

    const upstreamResponse = await fetch(url, {
      method: "POST",
      redirect: "error",
      headers,
      body,
      signal: controller.signal,
    });
    metrics.upstreamConnectedAt = Date.now();
    metrics.upstreamHttpStatus = upstreamResponse.status;
    const contentType = upstreamResponse.headers.get("content-type") || "";

    if (!upstreamResponse.ok) {
      const body = await readErrorBody(upstreamResponse);
      const upstreamError = getBadUpstreamImageError(upstreamResponse.status, contentType, body, request);
      sendImagesStreamError(context, upstreamError.message, upstreamError);
      return {
        outcome: "upstream_error",
        httpStatus: 502,
        upstreamHttpStatus: upstreamResponse.status,
        errorStage: "upstream_http",
      };
    }

    const normalizedContentType = contentType.toLowerCase();
    metrics.upstreamResponseMode = normalizedContentType.includes("text/event-stream")
      ? "sse" : normalizedContentType.includes("json") ? "json" : "unknown";
    sendSseEventIfWritable(res, "status", {
      message: metrics.upstreamResponseMode === "sse"
        ? "已连接图片服务，正在流式接收结果..."
        : "图片服务返回非流式响应，正在读取结果...",
      upstreamResponseMode: metrics.upstreamResponseMode,
      ...getStreamImageMetadata(context),
    });

    if (metrics.upstreamResponseMode === "sse") {
      await consumeImagesSseResponse(upstreamResponse, context);
    } else {
      const responseText = await upstreamResponse.text();
      let payload;

      try {
        payload = JSON.parse(responseText);
      } catch (error) {
        sendImagesStreamError(context, getBadUpstreamImageMessage(upstreamResponse.status, contentType), {
          detail: safeDiagnostic(responseText, context.apiKey).slice(0, 500),
        });
      }

      if (!context.completed) {
        if (payload) {
          processImagesJsonResponse(payload, context);
        } else {
          sendImagesStreamError(context, "图片服务已完成，但未返回可展示的图片");
        }
      }
    }

    return {
      outcome: context.failed ? "upstream_error" : "success",
      httpStatus: context.failed ? 502 : 200,
      upstreamHttpStatus: upstreamResponse.status,
      ...(context.failed ? { errorStage: "upstream_response" } : {}),
    };
  } catch (error) {
    if (res.destroyed || res.writableEnded) {
      return {
        outcome: "cancelled",
        httpStatus: 499,
        errorStage: "client_disconnect",
      };
    }

    const operationLabel = request.operation === "edit" ? "图片编辑" : "图片生成";
    const causeCode = error && error.cause && typeof error.cause.code === "string" ? error.cause.code : "";
    const message = timedOut
      ? `${operationLabel}请求超时（超过 ${Math.round(requestTimeoutMs / 60000)} 分钟），请稍后重试`
      : causeCode
        ? `无法连接${operationLabel}服务（${causeCode}），请检查服务地址或网络后重试`
        : error instanceof Error && error.message === "fetch failed"
          ? `无法连接${operationLabel}服务，请检查服务地址或网络后重试`
          : error instanceof Error && error.message
            ? error.message
            : `${operationLabel}请求失败`;
    sendImagesStreamError(context, message, {
      ...(causeCode ? { errorCode: causeCode } : {}),
      ...(timedOut || causeCode === "ECONNRESET" || causeCode === "ETIMEDOUT" ? { retryable: true } : {}),
    });
    return {
      outcome: timedOut ? "timeout" : "upstream_error",
      httpStatus: timedOut ? 504 : 502,
      errorStage: timedOut ? "timeout" : "upstream_request",
    };
  } finally {
    clearTimeout(timeout);
    res.off("close", closeUpstream);
  }
}

// 每次点击最多提交一次。即使网关超时，服务商也可能已受理并计费。
// 串行执行压缩和提交，避免多份大图同时占用内存；前一项失败也要放行下一项。
let pending = Promise.resolve();

function streamImagesApi(request, res, metrics) {
  const task = pending.then(async () => {
    const cancelled = { outcome: "cancelled", httpStatus: 499, errorStage: "client_disconnect" };
    if (res.destroyed || res.writableEnded) return cancelled;

    // 有蒙版时第一张 PNG 就是坐标基准，不能单独缩放或转成 JPEG。
    const firstReference = request.mask ? 1 : 0;
    if (request.referenceImages.length > firstReference) {
      const originals = request.referenceImages.slice(firstReference);
      const compressed = await compressReferenceImages(originals);
      if (res.destroyed || res.writableEnded) return cancelled;
      const before = request.totalImageBytes;
      request.referenceImages = [...request.referenceImages.slice(0, firstReference), ...compressed];
      const after = request.referenceImages.reduce((sum, image) => sum + image.size, 0);
      if (after < before) {
        sendSseEventIfWritable(res, "status", {
          message: `参考图已压缩 ${(before / 1024).toFixed(0)}KB → ${(after / 1024).toFixed(0)}KB`,
          ...getStreamImageMetadata(createImagesStreamContext(request, res, metrics)),
        });
      }
    }
    return submitImageRequest(request, res, metrics);
  });
  pending = task.then(() => {}, () => {});
  return task;
}

module.exports = {
  streamImagesApi, writeSseHead, sendSseEventIfWritable, startSseHeartbeat,
  processImagesSseBlock, processImagesJsonResponse, normalizeImagePayload,
  getBadUpstreamImageMessage, parseUpstreamImageError, getBadUpstreamImageError,
};
