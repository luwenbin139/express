export function selectionRectangle(start, end, width, height) {
  if (start.x === end.x || start.y === end.y) return null;
  const x = Math.max(0, Math.floor(Math.min(start.x, end.x)));
  const y = Math.max(0, Math.floor(Math.min(start.y, end.y)));
  const right = Math.min(width, Math.ceil(Math.max(start.x, end.x)));
  const bottom = Math.min(height, Math.ceil(Math.max(start.y, end.y)));
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}

export function editCanvasGeometry(width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1 || Math.max(width / height, height / width) > 3) {
    throw new Error('局部修改画幅须在 1:3～3:1 之间');
  }
  const scale = Math.min(1, 3808 / Math.max(width, height), Math.sqrt(8_000_000 / (width * height)));
  const growth = Math.max(scale, Math.sqrt(660_000 / (width * height)));
  const targetWidth = Math.ceil(width * growth / 16) * 16;
  const targetHeight = Math.ceil(height * growth / 16) * 16;
  const fit = Math.min(targetWidth / width, targetHeight / height);
  const contentWidth = width * fit, contentHeight = height * fit;
  return {
    width: targetWidth, height: targetHeight,
    x: (targetWidth - contentWidth) / 2, y: (targetHeight - contentHeight) / 2,
    contentWidth, contentHeight,
  };
}

export function editorModelGeometry(width, height) {
  // Pad panoramas before adapting to the model's size limits; preserve document coordinates.
  const frameWidth = Math.max(width, Math.ceil(height / 3));
  const frameHeight = Math.max(height, Math.ceil(width / 3));
  const frame = editCanvasGeometry(frameWidth, frameHeight);
  const scale = frame.contentWidth / frameWidth;
  return { width: frame.width, height: frame.height,
    x: frame.x + (frameWidth - width) * scale / 2,
    y: frame.y + (frameHeight - height) * scale / 2,
    contentWidth: width * scale, contentHeight: height * scale };
}

export function modelResultCrop(geometry, width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    throw new Error('模型返回的图片尺寸无效');
  }
  // 模型可能返回不同分辨率，按返回画幅的两个方向分别还原内容坐标。
  const scaleX = width / geometry.width, scaleY = height / geometry.height;
  return {
    x: geometry.x * scaleX, y: geometry.y * scaleY,
    width: geometry.contentWidth * scaleX, height: geometry.contentHeight * scaleY,
  };
}
