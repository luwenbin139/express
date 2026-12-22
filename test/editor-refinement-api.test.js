const { test } = require('node:test');
const assert = require('node:assert/strict');
const { base } = require('./server');
const realFetch = global.fetch;
function png(width, height) {
  const bytes = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes);
  bytes.writeUInt32BE(13, 8); bytes.write('IHDR', 12);
  bytes.writeUInt32BE(width, 16); bytes.writeUInt32BE(height, 20);
  bytes[24] = 8; bytes[25] = 6;
  return bytes;
}
function form(maskSize = [32, 32], model = 'gpt-image-2.6-sunburst') {
  const data = new FormData();
  data.append('prompt', '只修正手与桶把'); data.append('model', model); data.append('size', 'auto');
  data.append('images', new Blob([png(32, 32)], { type: 'image/png' }), 'base.png');
  if (maskSize) data.append('mask', new Blob([png(...maskSize)], { type: 'image/png' }), 'mask.png');
  return data;
}
test('regional refinement forwards one alpha mask separately from reference images', async () => {
  const originalKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'test-only';
  let received;
  global.fetch = async (url, options) => {
    if (String(url).endsWith('/v1/models')) return new Response(JSON.stringify({ data: [{ id: 'gpt-image-2.6-sunburst', supported_endpoint_types: ['image-generation'] }] }), { headers: { 'content-type': 'application/json' } });
    received = options.body;
    return new Response(JSON.stringify({ data: [{ b64_json: Buffer.alloc(100, 1).toString('base64') }] }), { headers: { 'content-type': 'application/json' } });
  };
  try {
    const response = await realFetch(`${await base()}/api/editor/refine-image-stream`, { method: 'POST', body: form() });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /event: final_image/);
    assert.equal(received.getAll('image[]').length, 1);
    assert.equal(received.get('mask').type, 'image/png');
    assert.deepEqual(Buffer.from(await received.get('mask').arrayBuffer()), png(32, 32));
  } finally {
    global.fetch = realFetch;
    if (originalKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = originalKey;
  }
});
test('regional refinement requires a mask matching the first PNG and never falls back to unmasked generation', async () => {
  for (const body of [form(null), form([16, 32])]) {
    const response = await realFetch(`${await base()}/api/editor/refine-image-stream`, { method: 'POST', body });
    assert.equal(response.status, 400);
    assert.match((await response.json()).message, /蒙版|尺寸/);
  }
});

for (const scenario of [
  { status: 404, error: { message: 'Api not found.', type: 'bad_response_status_code' }, expected: /网关.*编辑接口/ },
  { status: 502, error: { message: 'Your token-plan 1-month quota has been exhausted.', type: 'invalid_request_error', code: 'insufficient_quota' }, expected: /额度.*用完/ },
]) {
  test(`Wan refinement preserves the chosen model and alpha mask when upstream rejects with ${scenario.status}`, async () => {
    const calls = [];
    global.fetch = async (url, options) => {
      if (String(url).endsWith('/v1/models')) return new Response(JSON.stringify({ data: [{ id: 'wan2.7-image', supported_endpoint_types: ['image-generation', 'openai'] }] }), { headers: { 'content-type': 'application/json' } });
      calls.push({ url: String(url), body: options.body });
      return new Response(JSON.stringify({ error: scenario.error }), { status: scenario.status, headers: { 'content-type': 'application/json' } });
    };
    try {
      const response = await realFetch(`${await base()}/api/editor/refine-image-stream`, { method: 'POST', body: form([32, 32], 'wan2.7-image') });
      assert.equal(response.status, 200);
      const events = (await response.text()).split(/\r?\n\r?\n/).filter(block => block.startsWith('event: error')).map(block => JSON.parse(block.split('data: ')[1]));
      assert.equal(events.length, 1);
      assert.match(events[0].message, scenario.expected);
      assert.equal(events[0].model, 'wan2.7-image');
      assert.equal(events[0].retryable, false);
      assert.equal(calls.length, 1, 'configuration and quota failures must not be retried or fall back');
      assert.ok(calls[0].url.endsWith('/v1/images/edits'));
      assert.equal(calls[0].body.get('model'), 'wan2.7-image');
      assert.equal(calls[0].body.getAll('image[]').length, 1);
      assert.deepEqual(Buffer.from(await calls[0].body.get('mask').arrayBuffer()), png(32, 32));
    } finally { global.fetch = realFetch; }
  });
}

test('a trailing slash cannot bypass mandatory mask validation', async () => {
  const response = await realFetch(`${await base()}/api/editor/refine-image-stream/`, { method: 'POST', body: form(null) });
  assert.equal(response.status, 400);
  assert.match((await response.json()).message, /蒙版/);
});

test('editor rejects a non-transparent mask and forged PNG headers before sending an edit', async () => {
  const opaque = png(32, 32);
  opaque[25] = 2;
  for (const [bytes, expected] of [[opaque, /透明通道/], [Buffer.alloc(33), /PNG/]]) {
    const body = form();
    body.set('mask', new Blob([bytes], { type: 'image/png' }), 'mask.png');
    const response = await realFetch(`${await base()}/api/editor/refine-image-stream`, { method: 'POST', body });
    assert.equal(response.status, 400);
    assert.match((await response.json()).message, expected);
  }
});

test('H3 cannot silently discard a mask or bill an ordinary reference edit', async t => {
  const model = 'MiniMax-H3-Image';
  let edits = 0;
  global.fetch = async url => {
    if (String(url).endsWith('/v1/models')) return Response.json({ data: [{ id: model }] });
    edits++;
    return Response.json({});
  };
  t.after(() => { global.fetch = realFetch; });
  const response = await realFetch(`${await base()}/api/editor/refine-image-stream`, {
    method: 'POST', body: form([32, 32], model),
  });
  assert.equal(response.status, 400);
  assert.match(await response.text(), /不支持蒙版/);
  assert.equal(edits, 0);
});
