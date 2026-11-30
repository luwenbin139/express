const assert = require('node:assert/strict');
const { test } = require('node:test');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const helpers = import(pathToFileURL(path.join(__dirname, '../frontend/src/editor-image.mjs')).href);

test('editor rejects oversized and unsupported source images before allocating canvases', async () => {
  const { validateImage } = await helpers;
  assert.doesNotThrow(() => validateImage({ width: 1600, height: 900, size: 1024, type: 'image/png' }));
  assert.throws(() => validateImage({ width: 9000, height: 10, size: 1024, type: 'image/png' }), /8192/);
  assert.throws(() => validateImage({ width: 5000, height: 5000, size: 1024, type: 'image/png' }), /1600/);
  assert.throws(() => validateImage({ width: 0, height: 10, size: 1024, type: 'image/png' }), /尺寸/);
  assert.throws(() => validateImage({ width: 10, height: 10, size: 21 * 1024 * 1024, type: 'image/png' }), /20MB/);
  assert.throws(() => validateImage({ width: 10, height: 10, size: 1024, type: 'image/svg+xml' }), /PNG/);
});

test('repair crop includes painted edges, context, and remains inside a narrow image', async () => {
  const { maskBounds, repairRegion } = await helpers;
  const mask = new Uint8ClampedArray(8 * 4 * 4);
  mask[(1 * 8 + 6) * 4 + 3] = 100;
  mask[(3 * 8 + 7) * 4 + 3] = 255;
  assert.deepEqual(maskBounds(mask, 8, 4), { x: 6, y: 1, width: 2, height: 3 });
  assert.equal(maskBounds(new Uint8ClampedArray(128), 8, 4), null);
  assert.deepEqual(repairRegion({ x: 6, y: 1, width: 2, height: 3 }, 8, 4), { x: 0, y: 0, width: 8, height: 4 });
  const area = repairRegion({ x: 850, y: 950, width: 50, height: 50 }, 1000, 1000);
  assert.ok(area.x <= 850 && area.y <= 950 && area.x + area.width >= 900 && area.y + area.height === 1000);
});

test('model inputs use channel-first RGB and alpha determines the inpainting mask', async () => {
  const { rgbTensor, maskTensor } = await helpers;
  const rgba = new Uint8ClampedArray([255, 0, 128, 0, 0, 255, 64, 255]);
  const data = rgbTensor(rgba);
  assert.deepEqual(Array.from(data.slice(0, 4)), [1, 0, 0, 1]);
  assert.ok(Math.abs(data[4] - 128 / 255) < 1e-6);
  assert.deepEqual(Array.from(maskTensor(rgba)), [0, 1]);
  assert.ok(Math.abs(rgbTensor(rgba, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225])[0] - (1 - 0.485) / 0.229) < 1e-5);
});

test('repair composites only inside the painted mask and preserves original alpha', async () => {
  const { compositeRepair } = await helpers;
  const original = new Uint8ClampedArray([10, 20, 30, 90, 40, 50, 60, 255, 70, 80, 90, 128]);
  const repaired = new Uint8ClampedArray([200, 190, 180, 255, 100, 110, 120, 255, 10, 20, 30, 255]);
  const mask = new Uint8ClampedArray([255, 0, 0, 0, 0, 0, 0, 255, 0, 0, 0, 128]);
  const result = compositeRepair(original, repaired, mask);
  assert.deepEqual(Array.from(result.slice(0, 8)), [10, 20, 30, 90, 100, 110, 120, 255]);
  assert.equal(result[11], 128);
  assert.equal(original[4], 40);
});

test('cutout respects existing transparency and normalizes a constant prediction safely', async () => {
  const { applyMatte, normalizeMatte } = await helpers;
  assert.deepEqual(Array.from(normalizeMatte(new Float32Array([0.2, 0.4, 0.6]))), [0, 127, 255]);
  assert.deepEqual(Array.from(normalizeMatte(new Float32Array([0.8, 0.8]))), [255, 255]);
  const source = new Uint8ClampedArray([10, 20, 30, 128, 40, 50, 60, 0]);
  const matte = new Uint8ClampedArray([255, 255, 255, 128, 255, 255, 255, 255]);
  assert.deepEqual(Array.from(applyMatte(source, matte)), [10, 20, 30, 64, 40, 50, 60, 0]);
});

test('Fabric background covers the full image from its top-left corner', async () => {
  const { editorBackground } = await import(pathToFileURL(path.join(__dirname, '../frontend/src/editor-fabric.mjs')).href);
  const image = editorBackground({ width: 640, height: 400 });
  assert.deepEqual(image.getBoundingRect(), { left: 0, top: 0, width: 640, height: 400 });
});

test('inserted images fit within the canvas and keep a top-left origin', async () => {
  const { editorImageLayer } = await import(pathToFileURL(path.join(__dirname, '../frontend/src/editor-fabric.mjs')).href);
  const image = editorImageLayer({ width: 1600, height: 1000 }, 640, 400);
  assert.deepEqual(image.getBoundingRect(), { left: 64, top: 40, width: 512, height: 320 });
  assert.equal(image.originX, 'left');
  assert.equal(image.originY, 'top');
});

test('rectangle selection handles reverse drags, clips at edges, and rejects a click', async () => {
  const { selectionRectangle } = await import(pathToFileURL(path.join(__dirname, '../frontend/src/editor-region.mjs')).href);
  assert.deepEqual(selectionRectangle({ x: 601.2, y: 301.7 }, { x: 99.9, y: -20 }, 640, 400), { x: 99, y: 0, width: 503, height: 302 });
  assert.deepEqual(selectionRectangle({ x: 0, y: 0 }, { x: 640, y: 400 }, 640, 400), { x: 0, y: 0, width: 640, height: 400 });
  assert.equal(selectionRectangle({ x: 42, y: 70 }, { x: 42, y: 70 }, 640, 400), null);
});

test('regional model geometry preserves full document coordinates, including panoramas', async () => {
  const { editorModelGeometry } = await import(pathToFileURL(path.join(__dirname, '../frontend/src/editor-region.mjs')).href);
  for (const [width, height] of [[640,400], [8192,100], [100,8192], [4096,4096], [1,1]]) {
    const g = editorModelGeometry(width, height);
    assert.equal(g.width % 16, 0); assert.equal(g.height % 16, 0);
    assert.ok(g.width * g.height >= 660000 && g.width * g.height <= 8388608);
    assert.ok(Math.max(g.width/g.height, g.height/g.width) <= 3);
    assert.ok(g.x >= 0 && g.y >= 0 && g.x + g.contentWidth <= g.width + 1e-8 && g.y + g.contentHeight <= g.height + 1e-8);
    assert.ok(Math.abs(g.contentWidth / g.contentHeight - width / height) < 1e-8);
  }
});

test('regional replacement keeps erasure and no-cache behavior through history serialization', async () => {
  const { editorReplacement } = await import(pathToFileURL(path.join(__dirname, '../frontend/src/editor-fabric.mjs')).href);
  const source = { width: 100, height: 60, toDataURL: () => 'data:image/png;base64,cGF0Y2g=' };
  const layer = editorReplacement(source, source, 80, 40);
  assert.deepEqual(layer.getBoundingRect(), { left: 80, top: 40, width: 100, height: 60 });
  const snapshot = layer.toObject(['objectCaching']);
  assert.equal(snapshot.objectCaching, false);
  assert.equal(snapshot.objects[0].globalCompositeOperation, 'destination-out');
  assert.equal(snapshot.objects[0].objectCaching, false);
  assert.equal(snapshot.objects[1].objectCaching, false);
});
