const multer = require("multer");

const MAX_IMAGES_API_REFERENCE_IMAGES = 16;
const MAX_REFINEMENT_PROMPT_CHARS = 16000;
const DEFAULT_MAX_UPLOAD_IMAGES = 4;
const MAX_UPLOAD_IMAGES = getMaxUploadImages(process.env.MAX_UPLOAD_IMAGES);
const MAX_UPLOAD_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_UPLOAD_TOTAL_BYTES = 40 * 1024 * 1024;
const MAX_MULTIPART_METADATA_OVERHEAD_BYTES = 64 * 1024;
const MAX_MULTIPART_BOUNDARY_OVERHEAD_BYTES = 512;
const allowedUploadMimeTypes = new Set(["image/png", "image/jpeg", "image/webp"]);
const imageDataUrlPattern = /^data:(image\/(?:png|jpe?g|webp));base64,([A-Za-z0-9+/]+={0,2})$/i;

function getMaxUploadImages(value) {
  const parsed = Number(String(value ?? "").trim());

  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_IMAGES_API_REFERENCE_IMAGES) {
    return DEFAULT_MAX_UPLOAD_IMAGES;
  }

  return parsed;
}

function createUploadStorage(maxBytes = MAX_UPLOAD_TOTAL_BYTES) {
  return {
    _handleFile(req, file, callback) {
      let chunks = [];
      let size = 0;
      let finished = false;
      file.stream.on('data', chunk => {
        if (finished) return;
        req.uploadedImageBytes = (req.uploadedImageBytes || 0) + chunk.length;
        if (req.uploadedImageBytes > maxBytes) {
          finished = true;
          chunks = [];
          callback(new Error(getUploadTotalLimitMessage(maxBytes)));
          return;
        }
        size += chunk.length;
        chunks.push(chunk);
      });
      file.stream.on('end', () => {
        if (finished) return;
        finished = true;
        callback(null, { buffer: Buffer.concat(chunks, size), size });
        chunks = [];
      });
      // Multer handles stream errors and decrements its pending-write counter.
      file.stream.on('error', () => { finished = true; chunks = []; });
    },
    _removeFile(req, file, callback) {
      delete file.buffer;
      callback(null);
    },
  };
}

const uploadImages = multer({
  storage: createUploadStorage(),
  limits: {
    files: MAX_UPLOAD_IMAGES,
    parts: MAX_UPLOAD_IMAGES + 5,
    fileSize: MAX_UPLOAD_IMAGE_BYTES,
    fields: 4,
    fieldSize: 8 * 1024,
    fieldNameSize: 32,
  },
  fileFilter(req, file, callback) {
    if (file.fieldname !== "images") {
      callback(new Error("请使用 images 字段上传图片"));
      return;
    }

    if (!allowedUploadMimeTypes.has(file.mimetype)) {
      callback(new Error("仅支持 PNG、JPG 或 WebP 图片"));
      return;
    }

    callback(null, true);
  },
});

function getUploadImageLimitMessage(maxImages = MAX_UPLOAD_IMAGES) {
  return `最多上传 ${maxImages} 张图片`;
}

function getUploadTotalLimitMessage(maxTotalBytes = MAX_UPLOAD_TOTAL_BYTES) {
  return `参考图合计最大 ${Math.round(maxTotalBytes / (1024 * 1024))}MB`;
}

function normalizeImageMimeType(mimetype) {
  return mimetype === "image/jpg" ? "image/jpeg" : mimetype;
}

// 解析一次即可在分配 Buffer 之前检查单张和总字节数。
function parseImageDataUrl(value) {
  const match = typeof value === "string" && value.match(imageDataUrlPattern);
  if (!match) return null;
  const [, type, base64] = match;
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  if (base64.length % 4 === 1 || (padding && base64.length % 4 !== 0)) return null;
  return { mimetype: normalizeImageMimeType(type.toLowerCase()), base64, size: Buffer.byteLength(base64, "base64") };
}

function collectJsonImageDataUrls(body) {
  const images = Array.isArray(body?.images) ? body.images : [];
  return [body?.image, ...images].filter(value => typeof value === "string").map(value => value.trim()).filter(Boolean);
}

// multipart 请求由 multer 初筛，这里再次检查文件头；JSON 和 multipart 最终共用数量与字节限制。
function isImageMagicValid(mimetype, buffer) {
  if (mimetype === "image/png") {
    return (
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    );
  }

  if (mimetype === "image/jpeg") {
    return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }

  if (mimetype === "image/webp") {
    return buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP";
  }

  return false;
}

function getReferenceImageLimits(overrides = {}) {
  return {
    maxImages: overrides.maxImages ?? MAX_UPLOAD_IMAGES,
    maxImageBytes: overrides.maxImageBytes ?? MAX_UPLOAD_IMAGE_BYTES,
    maxTotalBytes: overrides.maxTotalBytes ?? MAX_UPLOAD_TOTAL_BYTES,
  };
}

function validateReferenceImages(images, overrides) {
  const limits = getReferenceImageLimits(overrides);

  if (images.length > limits.maxImages) {
    throw new Error(getUploadImageLimitMessage(limits.maxImages));
  }

  let totalBytes = 0;

  for (const image of images) {
    if (!image || !allowedUploadMimeTypes.has(image.mimetype) || !Buffer.isBuffer(image.buffer)) {
      throw new Error("仅支持 PNG、JPG 或 WebP 图片");
    }

    const size = image.buffer.length;

    if (size > limits.maxImageBytes || (Number.isFinite(image.declaredSize) && image.declaredSize > limits.maxImageBytes)) {
      throw new Error(`单张图片最大 ${Math.round(limits.maxImageBytes / (1024 * 1024))}MB`);
    }

    if (!isImageMagicValid(image.mimetype, image.buffer)) {
      throw new Error("仅支持 PNG、JPG 或 WebP 图片");
    }

    image.size = size;
    totalBytes += size;

    if (totalBytes > limits.maxTotalBytes) {
      throw new Error(getUploadTotalLimitMessage(limits.maxTotalBytes));
    }
  }

  return images;
}

function validateImageDataUrls(imageDataUrls, overrides) {
  const limits = getReferenceImageLimits(overrides);

  if (imageDataUrls.length > limits.maxImages) {
    throw new Error(getUploadImageLimitMessage(limits.maxImages));
  }

  let estimatedTotalBytes = 0;
  const images = imageDataUrls.map((imageDataUrl) => {
    const parsed = parseImageDataUrl(imageDataUrl);
    if (!parsed) throw new Error("仅支持 PNG、JPG 或 WebP 图片");
    if (parsed.size > limits.maxImageBytes) {
      throw new Error(`单张图片最大 ${Math.round(limits.maxImageBytes / (1024 * 1024))}MB`);
    }
    estimatedTotalBytes += parsed.size;
    if (estimatedTotalBytes > limits.maxTotalBytes) throw new Error(getUploadTotalLimitMessage(limits.maxTotalBytes));
    return { mimetype: parsed.mimetype, buffer: Buffer.from(parsed.base64, "base64") };
  });

  return validateReferenceImages(images, limits);
}

function normalizeUploadedFiles(files, overrides) {
  const uploadedFiles = Array.isArray(files) ? files : [];
  const limits = getReferenceImageLimits(overrides);

  if (uploadedFiles.length > limits.maxImages) {
    throw new Error(getUploadImageLimitMessage(limits.maxImages));
  }

  const images = uploadedFiles.map((file) => {
    const mimetype = file && normalizeImageMimeType(file.mimetype);
    const buffer = file && Buffer.isBuffer(file.buffer) ? file.buffer : Buffer.alloc(0);

    return {
      mimetype,
      buffer,
      size: buffer.length,
      declaredSize: file && typeof file.size === "number" ? file.size : undefined,
    };
  });

  return validateReferenceImages(images, limits);
}

function isMultipartRequest(req) {
  return Boolean(req.is && req.is("multipart/form-data"));
}

function getMaxMultipartRequestBytes(maxImages = MAX_UPLOAD_IMAGES) {
  return (
    MAX_UPLOAD_TOTAL_BYTES +
    MAX_MULTIPART_METADATA_OVERHEAD_BYTES +
    maxImages * MAX_MULTIPART_BOUNDARY_OVERHEAD_BYTES
  );
}

function getMultipartContentLengthError(req) {
  if (!isMultipartRequest(req)) {
    return "";
  }

  const header = req.headers && req.headers["content-length"];
  const value = Array.isArray(header) ? header[0] : header;

  if (typeof value !== "string" || !/^\d+$/.test(value.trim())) {
    return "";
  }

  const contentLength = Number(value);
  return contentLength > getMaxMultipartRequestBytes() ? getUploadTotalLimitMessage() : "";
}

function getMulterErrorMessage(error) {
  if (error && error.code) {
    const messages = {
      LIMIT_FILE_SIZE: "单张图片最大 20MB",
      LIMIT_FILE_COUNT: getUploadImageLimitMessage(),
      LIMIT_FIELD_COUNT: "上传字段过多",
      LIMIT_FIELD_VALUE: "上传字段内容过长",
      LIMIT_PART_COUNT: "上传内容过多",
      LIMIT_FIELD_KEY: "上传字段名过长",
    };

    if (error.code === "LIMIT_UNEXPECTED_FILE") {
      return error.field && error.field !== "images" ? "请使用 images 字段上传图片" : getUploadImageLimitMessage();
    }

    if (messages[error.code]) {
      return messages[error.code];
    }
  }

  return (error && error.message) || "图片上传失败";
}

const parseImages = uploadImages.fields([{ name: "images", maxCount: MAX_UPLOAD_IMAGES }]);

function parseMultipartImageRequest(req, res, next) {
  if (!isMultipartRequest(req)) {
    next();
    return;
  }

  const contentLengthError = getMultipartContentLengthError(req);
  if (contentLengthError) {
    next(new Error(contentLengthError));
    return;
  }

  parseImages(req, res, (error) => {
    if (error) {
      next(new Error(getMulterErrorMessage(error)));
      return;
    }

    next();
  });
}

function getRequestImageInput(req) {
  if (isMultipartRequest(req)) return normalizeUploadedFiles(req.files?.images);
  return validateImageDataUrls(collectJsonImageDataUrls(req.body));
}

const parseRefinementFiles = multer({
  storage: createUploadStorage(),
  limits: {
    files: MAX_IMAGES_API_REFERENCE_IMAGES + 1,
    fileSize: MAX_UPLOAD_IMAGE_BYTES,
    fields: 4,
    fieldSize: MAX_REFINEMENT_PROMPT_CHARS * 4,
    parts: MAX_IMAGES_API_REFERENCE_IMAGES + 6,
    fieldNameSize: 32,
  },
  fileFilter(req, file, callback) {
    const allowed = file.fieldname === "mask" ? file.mimetype === "image/png" : allowedUploadMimeTypes.has(file.mimetype);
    if (!allowed) return callback(new Error("参考图仅支持 PNG、JPG、WebP；蒙版必须是 PNG"));
    callback(null, true);
  },
}).fields([{ name: "images", maxCount: MAX_IMAGES_API_REFERENCE_IMAGES }, { name: "mask", maxCount: 1 }]);

function pngDimensions(file) {
  const data = file.buffer;
  if (file.mimetype !== "image/png" || data.length < 33 || !isImageMagicValid("image/png", data) ||
      data.readUInt32BE(8) !== 13 || data.toString("ascii", 12, 16) !== "IHDR") {
    throw new Error("局部修改的底图和蒙版必须为 PNG");
  }
  const width = data.readUInt32BE(16), height = data.readUInt32BE(20);
  if (!width || !height || width * height > 16_777_216) throw new Error("图片尺寸无效或过大");
  return { width, height };
}

function parseRefinementUpload(req, res, next) {
  const reject = message => res.status(400).json({ message });
  if (!isMultipartRequest(req)) return reject("请使用 multipart/form-data 上传图片");
  if (Number(req.headers["content-length"]) > MAX_UPLOAD_TOTAL_BYTES + 128 * 1024) return reject(getUploadTotalLimitMessage());
  parseRefinementFiles(req, res, error => {
    if (error) {
      if (error.code === "LIMIT_FILE_COUNT" || error.code === "LIMIT_UNEXPECTED_FILE") {
        return reject(`最多上传 ${MAX_IMAGES_API_REFERENCE_IMAGES} 张参考图和 1 张 PNG 蒙版`);
      }
      return reject(getMulterErrorMessage(error));
    }
    try {
      const images = normalizeUploadedFiles(req.files.images, { maxImages: MAX_IMAGES_API_REFERENCE_IMAGES });
      const mask = req.files.mask?.[0];
      if (!mask || !images.length) throw new Error("请同时上传底图与 PNG 蒙版");
      const base = pngDimensions(images[0]), overlay = pngDimensions(mask);
      if (![4, 6].includes(mask.buffer[25])) throw new Error("PNG 蒙版必须包含透明通道");
      if (base.width !== overlay.width || base.height !== overlay.height) throw new Error("蒙版尺寸必须与第一张底图一致");
      req.refinement = { images, mask };
    } catch (validationError) {
      return reject(validationError.message);
    }
    next();
  });
}

module.exports = {
  MAX_REFINEMENT_PROMPT_CHARS, MAX_UPLOAD_IMAGES, MAX_UPLOAD_IMAGE_BYTES, MAX_UPLOAD_TOTAL_BYTES,
  parseRefinementUpload, getMaxUploadImages, getMaxMultipartRequestBytes, getMultipartContentLengthError,
  createUploadStorage, parseMultipartImageRequest, getRequestImageInput, normalizeUploadedFiles,
  validateReferenceImages, validateImageDataUrls, parseImageDataUrl, collectJsonImageDataUrls,
};
