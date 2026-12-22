const { DEFAULT_IMAGE_MODEL, getModelCatalog, resolveModelProvider } = require("./model-catalog");
const { h3Images } = require("./media-models.mjs");
const CUSTOM_IMAGE_SIZE_PATTERN = /^(\d+)x(\d+)$/;
const MIN_CUSTOM_IMAGE_PIXELS = 655_360;
const MAX_CUSTOM_IMAGE_PIXELS = 8_294_400;
const MAX_CUSTOM_IMAGE_EDGE = 3840;
const IMAGE_PARTIAL_COUNT = 1;
const DEFAULT_IMAGE_SIZE = "auto";

async function validateImageModelRequest(request, maxPromptChars = 2000) {
  const invalid = validateImageStreamRequest(request, null, maxPromptChars);
  if (invalid) return invalid;

  try {
    const catalog = await getModelCatalog("image", { provider: request.provider });
    if (!request.explicitModel) request.model = catalog.defaultModel;
    if (request.mask && h3Images.includes(request.model)) {
      return { message: '该模型不支持蒙版，请在图片生成页使用参考图编辑', statusCode: 400, errorStage: 'model' };
    }
    return validateModel(request.model, catalog.models);
  } catch (error) {
    return { message: error.message, statusCode: 502, errorStage: "model_catalog" };
  }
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

function createImageGenerationPayload(prompt, size, model = DEFAULT_IMAGE_MODEL) {
  if (h3Images.includes(model)) {
    return { model, prompt, size, ...(size === 'auto' && { area: '1K' }), response_format: 'b64_json' };
  }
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

function createImageEditFormData(prompt, size, images, model = DEFAULT_IMAGE_MODEL, mask = null) {
  const formData = new FormData();
  formData.append("model", model);
  formData.append("prompt", prompt);
  formData.append("size", size);
  if (h3Images.includes(model)) {
    formData.append('response_format', 'b64_json');
    if (size === 'auto') formData.append('area', '1K');
  } else {
    formData.append("stream", "true");
    formData.append("partial_images", String(IMAGE_PARTIAL_COUNT));
  }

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
    provider: resolveModelProvider(),
    model: selectedModel || DEFAULT_IMAGE_MODEL,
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
  getImageStreamRequest, validateImageModelRequest,
  validateImageStreamRequest, isAllowedImageSize, createImageGenerationPayload, createImageEditFormData, getImagesApiPath,
};
