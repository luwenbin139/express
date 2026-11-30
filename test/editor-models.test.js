const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createModelStore } = require('../editor-models');

async function fixture(run) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'editor-model-'));
  try { await run(dir); } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
const bytes = Buffer.from('fixture model');
const model = { url: 'https://example.com/fixed-model.onnx', size: bytes.length, algorithm: 'sha256', hash: createHash('sha256').update(bytes).digest('hex') };

test('model cache deduplicates downloads and never forwards unknown model names', async () => fixture(async directory => {
  let calls = 0;
  const store = createModelStore({ directory, models: { 'fixture.onnx': model }, fetch: async () => { calls++; return new Response(bytes); } });
  const files = await Promise.all([store.get('fixture.onnx'), store.get('fixture.onnx')]);
  assert.equal(files[0], files[1]);
  assert.deepEqual(await fs.readFile(files[0]), bytes);
  assert.equal(calls, 1);
  await assert.rejects(store.get('../secret'), /未知/);
  await store.get('fixture.onnx');
  assert.equal(calls, 1);
}));

test('model cache rejects corrupt downloads and permits a clean manual retry', async () => fixture(async directory => {
  let calls = 0;
  const store = createModelStore({ directory, models: { 'fixture.onnx': model }, fetch: async () => new Response(++calls === 1 ? Buffer.alloc(bytes.length) : bytes) });
  await assert.rejects(store.get('fixture.onnx'), /校验/);
  assert.deepEqual(await fs.readdir(directory), []);
  assert.deepEqual(await fs.readFile(await store.get('fixture.onnx')), bytes);
}));

test('model cache revalidates existing files and enforces the declared download size', async () => fixture(async directory => {
  await fs.writeFile(path.join(directory, 'fixture.onnx'), Buffer.from('wrong'));
  const store = createModelStore({ directory, models: { 'fixture.onnx': model }, fetch: async () => new Response(Buffer.alloc(bytes.length + 1)) });
  await assert.rejects(store.get('fixture.onnx'), /大小/);
  assert.ok(!(await fs.readdir(directory)).some(name => name.endsWith('.tmp')));
}));

test('editor route supports direct navigation without an API key and rejects arbitrary model URLs', async () => {
  const { app } = require('../index');
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const previousKey = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  try {
    for (const route of ['/editor', '/editor/']) {
      const response = await fetch(`${origin}${route}`);
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /text\/html/);
      assert.match(await response.text(), /id="root"/);
    }
    const unknown = await fetch(`${origin}/api/editor/models/arbitrary.onnx?url=https://example.com`);
    assert.equal(unknown.status, 404);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previousKey;
    await new Promise(resolve => server.close(resolve));
  }
});
