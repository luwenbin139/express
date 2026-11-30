import { FabricImage, Group } from 'fabric';

const origin = { originX: 'left', originY: 'top', left: 0, top: 0 };
export function editorBackground(source) {
  return new FabricImage(source, { ...origin, selectable: false, evented: false });
}

export function editorImageLayer(source, width, height) {
  const scale = Math.min(1, width * 0.8 / source.width, height * 0.8 / source.height);
  return new FabricImage(source, { ...origin, scaleX: scale, scaleY: scale,
    left: (width - source.width * scale) / 2, top: (height - source.height * scale) / 2,
    cornerColor: '#28695f', borderColor: '#28695f', transparentCorners: false });
}

export function editorReplacement(image, mask, x, y) {
  // Render directly onto the document: erase the old region before drawing the patch.
  // This also replaces transparent result pixels instead of showing the old content through them.
  const erase = new FabricImage(mask, { ...origin, globalCompositeOperation: 'destination-out', objectCaching: false });
  const patch = new FabricImage(image, { ...origin, objectCaching: false });
  return new Group([erase, patch], { ...origin, left: x, top: y, objectCaching: false,
    cornerColor: '#28695f', borderColor: '#28695f', transparentCorners: false });
}
