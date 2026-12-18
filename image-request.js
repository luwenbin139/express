const imageModel = process.env.OPENAI_IMAGE_MODEL || "gpt-image-2.6-flare";
const CUSTOM_IMAGE_SIZE_PATTERN = /^(\d+)x(\d+)$/;
const MIN_CUSTOM_IMAGE_PIXELS = 655_360;
const MAX_CUSTOM_IMAGE_PIXELS = 8_294_400;
const MAX_CUSTOM_IMAGE_EDGE = 3840;
const IMAGE_PARTIAL_COUNT = 1;
const DEFAULT_IMAGE_SIZE = "auto";

async function getImageModelCatalog(provider = resolveImageProvider()) {
  if (!provider.apiKey) throw new Error(`服务端缺少 ${provider.missingKeyEnv} 环境变量`);
  let response;
  try {
    response = await fetch(`${provider.baseUrl}/v1/models`, {
      headers: { Authorization: `Bearer ${provider.apiKey}`, Accept: "application/json" },
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    throw new Error("无法连接上游模型列表，请检查服务地址或网络");
  }
  if (!response.ok) throw new Error(`获取上游模型列表失败：HTTP ${response.status}`);
  let payload;
  try { payload = await response.json(); } catch { throw new Error("上游模型列表不是有效的 JSON"); }
  if (!Array.isArray(payload?.data)) throw new Error("上游模型列表格式不正确");
  const items = payload.data.filter(item => typeof item?.id === "string" && item.id.trim());
  const declaresCapability = items.some(item => Array.isArray(item.supported_endpoint_types));
  // Gateways that declare endpoint types are authoritative: a model is an image model
  // only when it says so. Gateways that omit the field entirely (vibe) leave the
  // model name as the only signal, so fall back to the known image model families.
  const IMAGE_MODEL_ID = /^(gpt-image-\d|dall-e-|qwen-image|wan\d[\d.]*-image|flux|stable-diffusion|sd-|imagen|seedream|kolors|hidream|midjourney)/i;
  const isImageModel = declaresCapability
    ? item => Array.isArray(item.supported_endpoint_types) && item.supported_endpoint_types.includes("image-generation")
    : item => IMAGE_MODEL_ID.test(item.id.trim());
  const models = [...new Set(items.filter(isImageModel).map(item => item.id.trim()))];
  if (!models.length) throw new Error(declaresCapability
    ? "上游未返回声明支持图像生成的图片模型"
    : "上游模型列表中未找到可识别的图片模型");
  return {
    models,
    defaultModel: models.includes(imageModel) ? imageModel : models[0],
    source: "upstream",
  };
}

async function validateImageModelRequest(request, maxPromptChars = 2000) {
  const invalid = validateImageStreamRequest(request, null, maxPromptChars);
  if (invalid) return invalid;

  try {
    const catalog = await getImageModelCatalog(request.provider);
    if (!request.explicitModel) request.model = catalog.defaultModel;
    return validateModel(request.model, catalog.models);
  } catch (error) {
    return { message: error.message, statusCode: 502, errorStage: "model_catalog" };
  }
}

// Default upstream for both providers when the corresponding *_BASE_URL env var is unset.
const DEFAULT_IMAGE_PROVIDER_BASE_URL = "https://wasai.soyoung.com";

function resolveImageProvider() {
  const providerId = String(process.env.OPENAI_PROVIDER || "primary").trim().toLowerCase() === "backup"
    ? "backup"
    : "primary";

  if (providerId === "backup") {
    return {
      id: "backup",
      baseUrl: (process.env.OPENAI_BACKUP_BASE_URL || DEFAULT_IMAGE_PROVIDER_BASE_URL).replace(/\/+$/, ""),
      apiKey: process.env.OPENAI_BACKUP_API_KEY || "",
      missingKeyEnv: "OPENAI_BACKUP_API_KEY",
    };
  }

  return {
    id: "primary",
    baseUrl: (process.env.OPENAI_BASE_URL || DEFAULT_IMAGE_PROVIDER_BASE_URL).replace(/\/+$/, ""),
    apiKey: process.env.OPENAI_API_KEY || "",
    missingKeyEnv: "OPENAI_API_KEY",
  };
}

function isAllowedImageSize(value) {
  if (value === "auto") {
    return true;
  }

  const match = typeof value === "string" ? value.match(CUSTOM_IMAGE_SIZE_PATTERN) : null;
  if (!match) {
    return false;
  }

  const width = Number.parseInt(match[1], 10);
  const height = Number.parseInt(match[2], 10);
  const pixels = width * height;
  const ratio = width / height;

  return (
    width % 16 === 0 &&
    height % 16 === 0 &&
    width <= MAX_CUSTOM_IMAGE_EDGE &&
    height <= MAX_CUSTOM_IMAGE_EDGE &&
    pixels >= MIN_CUSTOM_IMAGE_PIXELS &&
    pixels <= MAX_CUSTOM_IMAGE_PIXELS &&
    ratio >= 1 / 3 &&
    ratio <= 3
  );
}

function createImageGenerationPayload(prompt, size, model = imageModel) {
  return {
    model,
    prompt,
    size,
    stream: true,
    partial_images: IMAGE_PARTIAL_COUNT,
  };
}

function getImageFileExtension(mimetype) {
  if (mimetype === "image/jpeg") {
    return "jpg";
  }

  if (mimetype === "image/webp") {
    return "webp";
  }

  return "png";
}

function createImageEditFormData(prompt, size, images, model = imageModel, mask = null) {
  const formData = new FormData();
  formData.append("model", model);
  formData.append("prompt", prompt);
  formData.append("size", size);
  formData.append("stream", "true");
  formData.append("partial_images", String(IMAGE_PARTIAL_COUNT));

  images.forEach((image, index) => {
    const blob = new Blob([image.buffer], { type: image.mimetype });
    formData.append("image[]", blob, `reference-${index + 1}.${getImageFileExtension(image.mimetype)}`);
  });
  if (mask) formData.append("mask", new Blob([mask.buffer], { type: "image/png" }), "mask.png");

  return formData;
}

function getImagesApiPath(operation) {
  return operation === "edit" ? "/v1/images/edits" : "/v1/images/generations";
}

function getImageStreamRequest(req, referenceImages) {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const size = body.size == null || body.size === "" ? DEFAULT_IMAGE_SIZE : body.size;
  const selectedModel = typeof body.model === "string" ? body.model.trim() : "";
  const operation = referenceImages.length > 0 ? "edit" : "generate";

  return {
    referenceImages,
    operation,
    endpoint: getImagesApiPath(operation),
    prompt: typeof body.prompt === "string" ? body.prompt.trim() : "",
    provider: resolveImageProvider(),
    model: selectedModel || imageModel,
    explicitModel: Boolean(selectedModel),
    size,
    totalImageBytes: referenceImages.reduce((total, image) => total + image.size, 0),
  };
}

function validateModel(model, allowedModels) {
  if (!model || (allowedModels && !allowedModels.includes(model))) {
    return {
      message: "图片模型不支持，请刷新模型列表并选择上游声明的图片模型",
      statusCode: 400,
      errorStage: "model",
    };
  }

  return null;
}

function validateImageStreamRequest(request, allowedModels = null, maxPromptChars = 2000) {
  if (!request.prompt) {
    return {
      message: "请输入图片提示词",
      statusCode: 400,
      errorStage: "prompt",
    };
  }

  if (request.prompt.length > maxPromptChars) {
    return {
      message: `提示词最多 ${maxPromptChars} 个字符`,
      statusCode: 400,
      errorStage: "prompt",
    };
  }

  const modelError = validateModel(request.model, allowedModels);
  if (modelError) return modelError;

  if (!isAllowedImageSize(request.size)) {
    return {
      message: "输出尺寸不合法：宽高须为 16 的倍数，比例为 1:3～3:1，最长边不超过 3840px，总像素为 655360～8294400",
      statusCode: 400,
      errorStage: "size",
    };
  }

  if (!request.provider.apiKey) {
    return {
      message: `服务端缺少 ${request.provider.missingKeyEnv} 环境变量`,
      statusCode: 500,
      errorStage: "configuration",
    };
  }

  return null;
}

module.exports = {
  resolveImageProvider, getImageModelCatalog, getImageStreamRequest, validateImageModelRequest,
  validateImageStreamRequest, isAllowedImageSize, createImageGenerationPayload, createImageEditFormData, getImagesApiPath,
};
