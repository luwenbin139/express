import { editCanvasGeometry } from './english-refinement.mjs';

export function selectionRectangle(start, end, width, height) {
  if (start.x === end.x || start.y === end.y) return null;
  const x = Math.max(0, Math.floor(Math.min(start.x, end.x)));
  const y = Math.max(0, Math.floor(Math.min(start.y, end.y)));
  const right = Math.min(width, Math.ceil(Math.max(start.x, end.x)));
  const bottom = Math.min(height, Math.ceil(Math.max(start.y, end.y)));
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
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
