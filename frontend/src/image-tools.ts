type CompressedImageResult = {
  blob: Blob;
  reachedTarget: boolean;
};

type BorderTrimResult = {
  blob: Blob;
  wasTrimmed: boolean;
};

type IdPhotoSpec = {
  id: string;
  label: string;
  width: number;
  height: number;
  millimeters: string;
};

type IdPhotoBackground = {
  id: string;
  label: string;
  color: string;
};

export const ALLOWED_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
export const ID_PHOTO_SPECS: IdPhotoSpec[] = [
  { id: "one-inch", label: "一寸", width: 295, height: 413, millimeters: "25 x 35 mm" },
  { id: "small-one-inch", label: "小一寸", width: 260, height: 378, millimeters: "22 x 32 mm" },
  { id: "two-inch", label: "二寸", width: 413, height: 579, millimeters: "35 x 49 mm" },
];
export const ID_PHOTO_BACKGROUNDS: IdPhotoBackground[] = [
  { id: "blue", label: "蓝底", color: "#438EDB" },
  { id: "white", label: "白底", color: "#FFFFFF" },
  { id: "red", label: "红底", color: "#C8222A" },
];
export const MAX_COMPRESSION_DIMENSION = 4096;
const BORDER_ANALYSIS_MAX_DIMENSION = 1600;
const BORDER_WHITE_LUMA = 247;
const BORDER_WHITE_CHROMA = 14;
const BORDER_ACTIVE_RATIO = 0.18;
const BORDER_MAX_INACTIVE_GAP = 4;

function getDataUrlMimeType(source: string) {
  const match = source.match(/^data:(image\/(?:png|jpe?g|webp));base64,/i);
  if (!match) return "";
  return match[1].toLowerCase() === "image/jpg" ? "image/jpeg" : match[1].toLowerCase();
}

function getImageFileExtension(mimeType: string) {
  if (mimeType === "image/jpeg") return "jpg";
  if (mimeType === "image/webp") return "webp";
  return "png";
}

export async function createImageFileFromSource(source: string) {
  const response = await fetch(source);

  if (!response.ok) {
    throw new Error("无法读取当前生成图片，请重新生成后再追加提示词。");
  }

  const blob = await response.blob();
  const mimeType = blob.type || getDataUrlMimeType(source) || "image/png";

  if (!ALLOWED_TYPES.has(mimeType)) {
    throw new Error("当前生成图片格式不支持追加编辑。");
  }

  return new File([blob], `generated-result-${Date.now()}.${getImageFileExtension(mimeType)}`, {
    type: mimeType,
  });
}

export function createTransparentFileName(fileName: string) {
  return `${getFileBaseName(fileName)}-transparent.png`;
}

export function createCompressedFileName(fileName: string, mimeType: string) {
  return `${getFileBaseName(fileName)}-compressed.${getImageFileExtension(mimeType)}`;
}

export function createBorderlessFileName(fileName: string, mimeType: string) {
  return `${getFileBaseName(fileName)}-no-border.${getImageFileExtension(mimeType)}`;
}

export function createIdPhotoFileName(fileName: string, spec: IdPhotoSpec, background: IdPhotoBackground) {
  return `${getFileBaseName(fileName)}-${background.id}-${spec.id}-${spec.width}x${spec.height}.png`;
}

export function createIdPhotoPrompt(spec: IdPhotoSpec, background: IdPhotoBackground) {
  return [
    "Use case: identity-preserve.",
    "Create a standard Chinese ID photo from this reference image.",
    "Keep exactly the same person, face, glasses, hairstyle, pose, expression, clothing, and natural facial features.",
    `Replace only the background with a uniform solid ${background.label} background (${background.color}), with no gradient, texture, shadow, border, watermark, or text.`,
    `Use a ${spec.width}:${spec.height} vertical portrait composition. Center the head and shoulders, preserve appropriate top headroom, and keep the shoulders visible.`,
    "Use clean, even studio lighting. Do not beautify, change identity, alter facial features, or add accessories.",
  ].join("\n");
}

export function getFileBaseName(fileName: string) {
  const dotIndex = fileName.lastIndexOf(".");
  return dotIndex > 0 ? fileName.slice(0, dotIndex) : fileName;
}

export function loadImageElement(file: File) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();

    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("图片读取失败，请换一张 PNG、JPG 或 WebP 图片。"));
    };
    image.src = url;
  });
}

export function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
        return;
      }

      reject(new Error("图片导出失败，请换一张图片重试。"));
    }, type, quality);
  });
}

export async function createStandardIdPhotoBlob(source: string, spec: IdPhotoSpec) {
  const imageFile = await createImageFileFromSource(source);
  const image = await loadImageElement(imageFile);
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");

  if (!context) throw new Error("当前浏览器不支持证件照尺寸处理。");

  canvas.width = spec.width;
  canvas.height = spec.height;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";

  const scale = Math.max(spec.width / image.naturalWidth, spec.height / image.naturalHeight);
  const width = image.naturalWidth * scale;
  const height = image.naturalHeight * scale;
  context.drawImage(image, (spec.width - width) / 2, (spec.height - height) / 2, width, height);

  return canvasToBlob(canvas, "image/png");
}

function isNearWhiteBorderPixel(data: Uint8ClampedArray, index: number) {
  const alpha = data[index + 3];
  if (alpha < 16) return true;

  const red = data[index];
  const green = data[index + 1];
  const blue = data[index + 2];
  const maxChannel = Math.max(red, green, blue);
  const minChannel = Math.min(red, green, blue);
  const chroma = maxChannel - minChannel;
  const luma = 0.2126 * red + 0.7152 * green + 0.0722 * blue;

  return luma >= BORDER_WHITE_LUMA && chroma <= BORDER_WHITE_CHROMA;
}

function findLargestContentRange(activity: boolean[]) {
  let bestStart = 0;
  let bestEnd = 0;
  let currentStart = -1;
  let lastActive = -1;

  const commitCurrentRange = () => {
    if (currentStart >= 0 && lastActive + 1 - currentStart > bestEnd - bestStart) {
      bestStart = currentStart;
      bestEnd = lastActive + 1;
    }
    currentStart = -1;
    lastActive = -1;
  };

  activity.forEach((isActive, index) => {
    if (isActive) {
      if (currentStart < 0) currentStart = index;
      lastActive = index;
      return;
    }

    if (currentStart >= 0 && index - lastActive > BORDER_MAX_INACTIVE_GAP) {
      commitCurrentRange();
    }
  });
  commitCurrentRange();

  return bestEnd > bestStart ? { start: bestStart, end: bestEnd } : null;
}

function getNonWhiteActivity(data: Uint8ClampedArray, width: number, height: number, isRow: boolean, start: number, end: number) {
  const activity: boolean[] = [];

  for (let outer = 0; outer < (isRow ? height : width); outer += 1) {
    let samples = 0;
    let contentPixels = 0;

    for (let inner = start; inner < end; inner += 2) {
      const x = isRow ? inner : outer;
      const y = isRow ? outer : inner;
      const index = (y * width + x) * 4;
      samples += 1;
      if (!isNearWhiteBorderPixel(data, index)) contentPixels += 1;
    }

    activity.push(samples > 0 && contentPixels / samples >= BORDER_ACTIVE_RATIO);
  }

  return activity;
}

function findBorderContentBounds(imageData: ImageData) {
  const { data, width, height } = imageData;
  const rows = findLargestContentRange(getNonWhiteActivity(data, width, height, true, 0, width));
  if (!rows) return null;

  const columns = findLargestContentRange(getNonWhiteActivity(data, width, height, false, rows.start, rows.end));
  if (!columns) return null;

  return {
    x: columns.start,
    y: rows.start,
    width: columns.end - columns.start,
    height: rows.end - rows.start,
  };
}

export async function createBorderlessImageBlob(file: File): Promise<BorderTrimResult> {
  const image = await loadImageElement(file);
  const analysisScale = Math.min(1, BORDER_ANALYSIS_MAX_DIMENSION / Math.max(image.naturalWidth, image.naturalHeight));
  const analysisCanvas = document.createElement("canvas");
  const analysisContext = analysisCanvas.getContext("2d", { willReadFrequently: true });

  if (!analysisContext) throw new Error("当前浏览器不支持图片边框识别。");

  analysisCanvas.width = Math.max(1, Math.round(image.naturalWidth * analysisScale));
  analysisCanvas.height = Math.max(1, Math.round(image.naturalHeight * analysisScale));
  analysisContext.drawImage(image, 0, 0, analysisCanvas.width, analysisCanvas.height);
  const detectedBounds = findBorderContentBounds(analysisContext.getImageData(0, 0, analysisCanvas.width, analysisCanvas.height));

  if (!detectedBounds) throw new Error("未识别到可裁切的图片内容。");

  const sourceX = Math.max(0, Math.floor(detectedBounds.x / analysisScale));
  const sourceY = Math.max(0, Math.floor(detectedBounds.y / analysisScale));
  const sourceRight = Math.min(image.naturalWidth, Math.ceil((detectedBounds.x + detectedBounds.width) / analysisScale));
  const sourceBottom = Math.min(image.naturalHeight, Math.ceil((detectedBounds.y + detectedBounds.height) / analysisScale));
  const sourceWidth = Math.max(1, sourceRight - sourceX);
  const sourceHeight = Math.max(1, sourceBottom - sourceY);
  const wasTrimmed = sourceX > 2 || sourceY > 2 || sourceRight < image.naturalWidth - 2 || sourceBottom < image.naturalHeight - 2;
  const outputCanvas = document.createElement("canvas");
  const outputContext = outputCanvas.getContext("2d");

  if (!outputContext) throw new Error("当前浏览器不支持图片裁切。");

  outputCanvas.width = sourceWidth;
  outputCanvas.height = sourceHeight;
  outputContext.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, sourceWidth, sourceHeight);
  const outputType = getCompressionMimeType(file);

  return {
    blob: await canvasToBlob(outputCanvas, outputType, outputType === "image/png" ? undefined : 0.96),
    wasTrimmed,
  };
}

function applyTransparentMatte(imageData: ImageData) {
  const { data } = imageData;

  for (let index = 0; index < data.length; index += 4) {
    const red = data[index];
    const green = data[index + 1];
    const blue = data[index + 2];
    const existingAlpha = data[index + 3] / 255;
    const maxChannel = Math.max(red, green, blue);
    const minChannel = Math.min(red, green, blue);
    const chroma = maxChannel - minChannel;
    const luma = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    const inkFromDark = Math.max(0, Math.min(1, (248 - luma) / 118));
    const inkFromColor = Math.max(0, Math.min(1, (chroma - 9) / 42));
    let alpha = Math.max(inkFromDark, inkFromColor);

    if (luma > 236 && chroma < 14) {
      alpha = 0;
    }

    if (luma < 170 || chroma > 72) {
      alpha = 1;
    }

    data[index + 3] = Math.round(Math.min(existingAlpha, Math.max(0, Math.min(1, alpha ** 0.82))) * 255);
  }
}

export async function createTransparentPngBlob(file: File) {
  const image = await loadImageElement(file);
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });

  if (!context) {
    throw new Error("当前浏览器不支持图片透明处理。");
  }

  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  context.drawImage(image, 0, 0);

  const imageData = context.getImageData(0, 0, canvas.width, canvas.height);
  applyTransparentMatte(imageData);
  context.putImageData(imageData, 0, 0);

  return canvasToBlob(canvas, "image/png");
}

export function getCompressionMimeType(file: File) {
  return file.type === "image/png" ? "image/png" : file.type === "image/webp" ? "image/webp" : "image/jpeg";
}

export async function createCompressedImageBlob(file: File, targetBytes: number): Promise<CompressedImageResult> {
  const image = await loadImageElement(file);
  const outputType = getCompressionMimeType(file);
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");

  if (!context) {
    throw new Error("当前浏览器不支持图片压缩。");
  }

  const initialScale = Math.min(1, MAX_COMPRESSION_DIMENSION / Math.max(image.naturalWidth, image.naturalHeight));
  let width = Math.max(1, Math.round(image.naturalWidth * initialScale));
  let height = Math.max(1, Math.round(image.naturalHeight * initialScale));
  let quality = 0.92;
  let smallestBlob: Blob | null = null;

  for (let attempt = 0; attempt < 16; attempt += 1) {
    canvas.width = width;
    canvas.height = height;
    context.clearRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);

    const blob = await canvasToBlob(canvas, outputType, outputType === "image/png" ? undefined : quality);
    if (!smallestBlob || blob.size < smallestBlob.size) smallestBlob = blob;
    if (blob.size <= targetBytes) return { blob, reachedTarget: true };

    if (outputType !== "image/png" && quality > 0.5) {
      quality = Math.max(0.5, quality - 0.08);
      continue;
    }

    const targetScale = Math.max(0.58, Math.min(0.86, Math.sqrt(targetBytes / blob.size) * 0.94));
    const minimumScale = Math.min(1, 320 / Math.max(width, height));
    const scale = Math.max(minimumScale, targetScale);
    const nextWidth = Math.max(1, Math.round(width * scale));
    const nextHeight = Math.max(1, Math.round(height * scale));

    if (nextWidth === width && nextHeight === height) break;
    width = nextWidth;
    height = nextHeight;
    quality = 0.92;
  }

  if (!smallestBlob) throw new Error("图片压缩失败，请换一张图片重试。");
  return { blob: smallestBlob, reachedTarget: false };
}
