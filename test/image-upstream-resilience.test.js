const { test } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { base } = require('./server');
const { compressReferenceImage, compressReferenceImages, getCompressorConfig } = require('../image-reference-compressor');

const realFetch = global.fetch;
// 模型清单和图片接口都在本地模拟，测试不连接真实图片服务。
function fakeImagesFetch(handler) {
  global.fetch = async (url, options) => {
    const pathname = new URL(url).pathname;
    if (pathname === '/v1/models') {
      return new Response(JSON.stringify({ data: [
        { id: 'gpt-image-2.6-flare', supported_endpoint_types: ['image-generation'] },
        { id: 'gpt-image-2.6-sunburst', supported_endpoint_types: ['image-generation'] },
      ] }), { headers: { 'content-type': 'application/json' } });
    }
    if (pathname.startsWith('/v1/images/')) return handler(url, options);
    throw new Error(`Unexpected upstream request in test: ${pathname}`);
  };
}

// ---------- 参考图压缩 ----------
// 真实角色设定图的样子：大块渐变 + 细纹理，JPEG 能明显压小
async function photoLikePng(width, height, { alpha = false, seed = 1 } = {}) {
  const channels = alpha ? 4 : 3;
  const data = Buffer.alloc(width * height * channels);
  let x = seed;
  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const i = (py * width + px) * channels;
      x = (x * 1103515245 + 12345) & 0x7fffffff;
      const grain = ((x >> 16) & 0xff) - 128;
      const r = Math.max(0, Math.min(255, Math.round(120 + 90 * Math.sin(px / 90) + grain / 6)));
      const g = Math.max(0, Math.min(255, Math.round(110 + 80 * Math.cos(py / 70) + grain / 6)));
      const b = Math.max(0, Math.min(255, Math.round(100 + 70 * Math.sin((px + py) / 120) + grain / 6)));
      data[i] = r; data[i + 1] = g; data[i + 2] = b;
      if (alpha) data[i + 3] = 80 + Math.round(175 * (px / width));
    }
  }
  return sharp(data, { raw: { width, height, channels } }).png({ compressionLevel: 3 }).toBuffer();
}

// 纯噪声图：几乎不可压缩，用于验证“不会把文件压大”的回退路径
async function pngBytes(width, height, { alpha = false, seed = 1 } = {}) {
  // 噪声图：不可压缩，保证压缩后有明显体积变化
  const channels = alpha ? 4 : 3;
  const data = Buffer.alloc(width * height * channels);
  let x = seed;
  for (let i = 0; i < data.length; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; data[i] = (x >> 16) & 0xff; }
  if (alpha) for (let i = 3; i < data.length; i += 4) data[i] = i % 256; // 半透明渐变
  return sharp(data, { raw: { width, height, channels } }).png().toBuffer();
}

test('reference compression shrinks a large opaque PNG into a bounded JPEG', async () => {
  const input = { mimetype: 'image/png', buffer: await photoLikePng(2400, 1600, { seed: 7 }), size: 0 };
  input.size = input.buffer.length;
  const out = await compressReferenceImage(input, { ...getCompressorConfig(), enabled: true, maxEdge: 1280, quality: 90, targetBytes: 256 * 1024 });
  assert.equal(out.mimetype, 'image/jpeg');
  assert.ok(Math.abs(Math.max(out.width, out.height) - 1280) <= 1, `expected ~1280 longest edge, got ${out.width}x${out.height}`);
  assert.ok(Math.abs(out.width / out.height - 2400 / 1600) < 0.01, 'aspect ratio preserved (no crop)');
  assert.ok(out.size < input.size / 4, `expected big shrink, got ${out.size} vs ${input.size}`);
  assert.ok(out.size <= 256 * 1024, `expected <= 256KB, got ${out.size}`);
  assert.equal(out.originalSize, input.size);
});

test('reference compression keeps transparency as WebP alpha instead of flattening', async () => {
  const input = { mimetype: 'image/png', buffer: await photoLikePng(1600, 1200, { alpha: true, seed: 3 }), size: 0 };
  input.size = input.buffer.length;
  const out = await compressReferenceImage(input, { ...getCompressorConfig(), enabled: true, maxEdge: 1280, quality: 90, targetBytes: 256 * 1024 });
  assert.equal(out.mimetype, 'image/webp');
  const meta = await sharp(out.buffer).metadata();
  assert.equal(meta.hasAlpha, true);
  assert.ok(out.size < input.size);
});

test('reference compression leaves small images untouched and never grows a file', async () => {
  const small = { mimetype: 'image/png', buffer: await pngBytes(64, 64, { seed: 9 }), size: 0 };
  small.size = small.buffer.length;
  const out = await compressReferenceImage(small, { ...getCompressorConfig(), enabled: true, maxEdge: 1280, quality: 90, targetBytes: 256 * 1024 });
  assert.equal(out, small, 'should return the original object when no shrink is possible');
});

test('reference compression never returns a larger file for incompressible noise', async () => {
  const input = { mimetype: 'image/png', buffer: await pngBytes(1800, 1200, { seed: 5 }), size: 0 };
  input.size = input.buffer.length;
  const out = await compressReferenceImage(input, { ...getCompressorConfig(), enabled: true, maxEdge: 1280, quality: 90, targetBytes: 256 * 1024 });
  assert.ok(out.size <= input.size, `grew: ${out.size} > ${input.size}`);
});

test('reference compression is disabled by config and preserves order across many images', async () => {
  const a = { mimetype: 'image/png', buffer: await photoLikePng(1400, 1000, { seed: 1 }), size: 0 }; a.size = a.buffer.length;
  const b = { mimetype: 'image/png', buffer: await photoLikePng(1400, 1000, { seed: 2 }), size: 0 }; b.size = b.buffer.length;
  const out = await compressReferenceImages([a, b], { ...getCompressorConfig(), enabled: false });
  assert.equal(out[0], a); assert.equal(out[1], b);
  const compressed = await compressReferenceImages([a, b], { ...getCompressorConfig(), enabled: true });
  assert.equal(compressed[0].originalSize, a.size);
  assert.equal(compressed[1].originalSize, b.size);
  assert.ok(compressed[0].size < a.size && compressed[1].size < b.size);
});

test('reference compression falls back to the original when given garbage', async () => {
  const junk = { mimetype: 'image/png', buffer: Buffer.from('not an image'), size: 13 };
  const out = await compressReferenceImage(junk, { ...getCompressorConfig(), enabled: true });
  assert.equal(out, junk);
});

// ---------- 流式转发与单并发 ----------
// 16×16 真实 PNG（服务端要求 b64 长度 > 100）
const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAJUlEQVR4nGM8UWHzn4ECwESJ5lEDIICJgULANGoAw2gYMFAeBgBS7gKb3jFX7AAAAABJRU5ErkJggg==';
function sseImage(image = TINY_PNG_B64) {
  return `event: final_image\ndata: ${JSON.stringify({ image })}\n\nevent: done\ndata: {}\n\n`;
}

// 上游先保活，收到下游 heartbeat 后才放行成图，验证没有等整个响应结束再转发。
for (const [route, referenceCount] of [
  ['/api/generate-image-stream', 0],
  ['/api/generate-image-stream', 4],
  ['/api/editor/refine-image-stream', 1],
]) {
  test(`${route} streams upstream keepalive before the final image (${referenceCount} references)`, async () => {
    let upstream, cancelled = false, calls = 0, reader, deadline;
    const encoder = new TextEncoder();
    fakeImagesFetch(async (url, options) => {
      calls++;
      assert.match(options.headers.Accept, /text\/event-stream/);
      if (referenceCount) {
        assert.equal(new URL(url).pathname, '/v1/images/edits');
        assert.equal(options.body.get('stream'), 'true');
        assert.equal(options.body.getAll('image[]').length, referenceCount);
      } else {
        assert.equal(new URL(url).pathname, '/v1/images/generations');
        const payload = JSON.parse(options.body);
        assert.equal(payload.stream, true);
        assert.equal(payload.size, '1536x864');
      }
      return new Response(new ReadableStream({
        start(controller) {
          upstream = controller;
          const heartbeat = 'event: keepalive\r\ndata: {"type":"keepalive"}\r\n\r\n';
          // 包含跨 chunk 的 CRLF，贴近真实网络分片。
          controller.enqueue(encoder.encode(heartbeat.slice(0, -1)));
          controller.enqueue(encoder.encode(heartbeat.slice(-1)));
        },
        cancel() { cancelled = true; },
      }), { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
    });
    try {
      const form = new FormData();
      form.append('prompt', 'Draw two cats');
      form.append('model', 'gpt-image-2.6-flare');
      form.append('size', '1536x864');
      for (let i = 0; i < referenceCount; i++) {
        form.append('images', new Blob([Buffer.from(TINY_PNG_B64, 'base64')], { type: 'image/png' }), `reference-${i}.png`);
      }
      if (route === '/api/editor/refine-image-stream') {
        form.append('mask', new Blob([Buffer.from(TINY_PNG_B64, 'base64')], { type: 'image/png' }), 'mask.png');
      }
      const response = await realFetch(`${await base()}${route}`, { method: 'POST', body: form });
      assert.match(response.headers.get('content-type'), /text\/event-stream/);
      assert.match(response.headers.get('cache-control'), /no-transform/);
      reader = response.body.getReader();
      const decoder = new TextDecoder();
      let received = '';
      const heartbeatArrived = (async () => {
        while (true) {
          const { value, done } = await reader.read();
          if (done) return false;
          received += decoder.decode(value, { stream: true });
          if (/event: heartbeat\ndata: [^\n]*"source":"upstream"/.test(received)) return true;
        }
      })();
      assert.equal(await Promise.race([
        heartbeatArrived,
        new Promise(resolve => { deadline = setTimeout(() => resolve(false), 1000); }),
      ]), true, 'upstream heartbeat must reach the client before the image is released');
      clearTimeout(deadline);
      assert.doesNotMatch(received, /event: final_image|event: done/);
      upstream.enqueue(encoder.encode(`event: image_generation.completed\ndata: ${JSON.stringify({ type: 'image_generation.completed', b64_json: TINY_PNG_B64 })}\n\n`));
      // 不主动关闭上游；完成事件应让代理结束读取并释放连接。
      while (true) {
        const { value, done } = await reader.read();
        received += decoder.decode(value, { stream: !done });
        if (done) break;
      }
      assert.equal(calls, 1);
      assert.equal(cancelled, true);
      assert.equal((received.match(/event: final_image/g) || []).length, 1);
      assert.match(received, /event: done/);
      assert.doesNotMatch(received, /event: error/);
    } finally {
      clearTimeout(deadline);
      if (upstream && !cancelled) upstream.close();
      await reader?.cancel().catch(() => {});
      global.fetch = realFetch;
    }
  });
}

test('a heartbeat-only stream is an explicit failure and is not submitted again', async () => {
  let calls = 0;
  fakeImagesFetch(async () => {
    calls++;
    return new Response('event: keepalive\ndata: {"type":"keepalive"}\n\n', {
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  try {
    const form = new FormData();
    form.append('prompt', 'Draw two cats');
    form.append('model', 'gpt-image-2.6-flare');
    form.append('size', '1536x864');
    const response = await realFetch(`${await base()}/api/generate-image-stream`, { method: 'POST', body: form });
    const text = await response.text();
    assert.equal(calls, 1);
    assert.match(text, /"upstreamResponseMode":"sse"/);
    assert.match(text, /"source":"upstream"/);
    assert.match(text, /event: error/);
    assert.match(text, /未返回最终图片/);
    assert.doesNotMatch(text, /event: final_image|event: done/);
  } finally { global.fetch = realFetch; }
});

test('reference edits request upstream SSE and accept a final event without a preview', async () => {
  let calls = 0, submittedForm, submittedPath;
  fakeImagesFetch(async (url, options) => {
    calls++;
    submittedPath = new URL(url).pathname;
    submittedForm = options.body;
    const event = `event: image_edit.completed\ndata: ${JSON.stringify({ type: 'image_edit.completed', b64_json: TINY_PNG_B64 })}\n\n`;
    const encoder = new TextEncoder();
    const split = Math.floor(event.length / 2);
    return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(encoder.encode(event.slice(0, split)));
      controller.enqueue(encoder.encode(event.slice(split)));
      controller.close();
    } }), { headers: { 'content-type': 'text/event-stream' } });
  });
  try {
    const form = new FormData();
    form.append('prompt', 'Welcome the two cats');
    form.append('model', 'gpt-image-2.6-flare');
    form.append('size', '1536x1024');
    form.append('images', new Blob([Buffer.from(TINY_PNG_B64, 'base64')], { type: 'image/png' }), 'character.png');
    const response = await realFetch(`${await base()}/api/generate-image-stream`, { method: 'POST', body: form });
    const text = await response.text();
    assert.equal(response.status, 200);
    assert.equal(calls, 1);
    assert.equal(submittedPath, '/v1/images/edits');
    assert.equal(submittedForm.get('stream'), 'true');
    assert.equal(submittedForm.get('partial_images'), '1');
    assert.equal(submittedForm.get('size'), '1536x1024');
    assert.equal(submittedForm.getAll('image[]').length, 1);
    assert.equal((text.match(/event: final_image/g) || []).length, 1);
    assert.match(text, /event: done/);
    assert.doesNotMatch(text, /event: error|event: partial_image/);
    assert.match(text, new RegExp(TINY_PNG_B64.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  } finally { global.fetch = realFetch; }
});

for (const failure of [502, 503, 504, 'disconnect']) {
  test(`a ${failure} never resubmits a paid image request`, async () => {
    let calls = 0;
    fakeImagesFetch(async () => {
      if (++calls > 1) return Response.json({ data: [{ b64_json: TINY_PNG_B64 }] });
      if (failure === 'disconnect') throw new TypeError('fetch failed');
      return new Response('gateway error', { status: failure });
    });
    try {
      const body = new FormData();
      body.append('prompt', 'test');
      const response = await realFetch(`${await base()}/api/generate-image-stream`, { method: 'POST', body });
      const text = await response.text();
      assert.equal(calls, 1);
      assert.equal((text.match(/event: error/g) || []).length, 1);
      assert.doesNotMatch(text, /event: final_image|event: done|正在重试/);
    } finally { global.fetch = realFetch; }
  });
}

test('non-retryable upstream errors are not retried', async () => {
  let calls = 0;
  fakeImagesFetch(async () => { calls++; return new Response(JSON.stringify({ error: { message: 'bad request' } }), { status: 400, headers: { 'content-type': 'application/json' } }); });
  try {
    const form = new FormData(); form.append('prompt', 'test'); form.append('model', 'gpt-image-2.6-flare'); form.append('size', '1024x1024');
    const response = await realFetch(`${await base()}/api/generate-image-stream`, { method: 'POST', body: form });
    const text = await response.text();
    assert.match(text, /event: error/);
    assert.equal(calls, 1);
  } finally { global.fetch = realFetch; }
});

test('two clients hitting the server at once are serialized into one upstream slot', async () => {
  let inFlight = 0, maxInFlight = 0, calls = 0;
  const order = [];
  fakeImagesFetch(async () => {
    calls++; inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); order.push(`start${calls}`);
    await new Promise(r => setTimeout(r, 60));
    inFlight--; order.push(`end${calls}`);
    return new Response(sseImage(), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  });
  try {
    const endpoint = `${await base()}/api/generate-image-stream`;
    const submit = () => { const form = new FormData(); form.append('prompt', 'p'); form.append('model', 'gpt-image-2.6-flare'); form.append('size', '1024x1024'); return realFetch(endpoint, { method: 'POST', body: form }).then(r => r.text()); };
    await Promise.all([submit(), submit()]);
    assert.equal(calls, 2);
    assert.equal(maxInFlight, 1, 'second client waits for the first slot');
    assert.deepEqual(order, ['start1', 'end1', 'start2', 'end2']);
  } finally { global.fetch = realFetch; }
});

test('masked edits preserve the original PNG base while compressing extra references', async () => {
  const input = await photoLikePng(1536, 864);
  const mask = await sharp({ create: { width: 1536, height: 864, channels: 4, background: '#0000' } }).png().toBuffer();
  let submitted;
  fakeImagesFetch(async (_, options) => {
    submitted = options.body;
    return Response.json({ data: [{ b64_json: TINY_PNG_B64 }] });
  });
  try {
    const body = new FormData();
    body.append('prompt', '只修复选区');
    for (const name of ['base.png', 'reference.png']) body.append('images', new Blob([input], { type: 'image/png' }), name);
    body.append('mask', new Blob([mask], { type: 'image/png' }), 'mask.png');
    const response = await realFetch(`${await base()}/api/editor/refine-image-stream`, { method: 'POST', body });
    assert.match(await response.text(), /event: final_image/);
    const [baseImage, reference] = submitted.getAll('image[]');
    assert.equal(baseImage.type, 'image/png');
    assert.ok(input.equals(Buffer.from(await baseImage.arrayBuffer())));
    assert.ok(mask.equals(Buffer.from(await submitted.get('mask').arrayBuffer())));
    assert.ok(reference.size < input.length);
  } finally { global.fetch = realFetch; }
});

test('compression keeps the smallest candidate if none meets the byte target', async () => {
  const buffer = await photoLikePng(640, 480);
  const input = { mimetype: 'image/png', size: buffer.length, buffer };
  const highQuality = await compressReferenceImage(input, { enabled: true, maxEdge: 640, quality: 95, targetBytes: Infinity });
  const best = await compressReferenceImage(input, { enabled: true, maxEdge: 640, quality: 95, targetBytes: 1 });
  assert.ok(best.size < highQuality.size);
});

for (const mode of ['http', 'sse']) {
  test(`${mode} diagnostics never return a reflected provider key to the browser`, async () => {
    fakeImagesFetch(async (_, options) => {
      const error = { message: `invalid credential ${options.headers.Authorization}` };
      return mode === 'http' ? Response.json({ error }, { status: 401 })
        : new Response(`event: error\ndata: ${JSON.stringify({ error })}\n\n`, {
          headers: { 'content-type': 'text/event-stream' },
        });
    });
    try {
      const body = new FormData();
      body.append('prompt', 'test');
      const response = await realFetch(`${await base()}/api/generate-image-stream`, { method: 'POST', body });
      const text = await response.text();
      assert.match(text, /invalid credential/);
      assert.equal(text.includes(process.env.OPENAI_API_KEY), false);
    } finally { global.fetch = realFetch; }
  });
}
