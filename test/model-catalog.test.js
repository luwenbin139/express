const { test } = require('node:test');
const assert = require('node:assert/strict');
const { base } = require('./server');
const realFetch = global.fetch;
const rows = [
  { id: 'gpt-6.1-sol', supported_endpoint_types: ['openai-response'] },
  { id: 'wan2.7-image', supported_endpoint_types: ['image-generation', 'openai'] },
  { id: 'gpt-image-2.6-flare', supported_endpoint_types: ['image-generation', 'openai-response'] },
  { id: 'gpt-image-2.6-flare', supported_endpoint_types: ['image-generation'] },
  { id: 'looks-like-image-but-is-text', supported_endpoint_types: ['openai'] },
  { id: 'MiniMax-H3-Lite' },
  { id: 'MiniMax-H3' },
  { id: 'MiniMax-H3-Highspeed' },
  { id: 'MiniMax-H3-Max' },
  { id: 'MiniMax-H3-Image' },
  { id: 'happywan', supported_endpoint_types: ['openai'] },
  { id: 'wan3.0-video', supported_endpoint_types: ['openai'] },
  { id: 'wan2.7-image-pro', supported_endpoint_types: ['openai'] },
  { id: 'speech-2.8-hd', supported_endpoint_types: ['openai'] },
  { id: 'MiniMax-H3' },
];
function modelsResponse(data = rows) {
  return new Response(JSON.stringify({ object: 'list', data }), { headers: { 'content-type': 'application/json' } });
}
test('catalog reflects the authenticated upstream image models and omits text-only models', async () => {
  global.fetch = async (url, options) => {
    assert.equal(new URL(url).pathname, '/v1/models');
    assert.match(options.headers.Authorization, /^Bearer /);
    return modelsResponse();
  };
  try {
    const response = await realFetch(`${await base()}/api/models?type=image`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const catalog = await response.json();
    assert.deepEqual(catalog.models, ['wan2.7-image', 'gpt-image-2.6-flare', 'MiniMax-H3-Image']);
    assert.equal(catalog.defaultModel, 'gpt-image-2.6-flare');
    assert.equal(catalog.source, 'upstream');
    assert.equal(catalog.maxReferenceImages, 4);
  } finally { global.fetch = realFetch; }
});
test('video catalog includes supported Wan and H3 models from the task provider', async t => {
  const { once } = require('node:events');
  const { mkdtemp, rm } = require('node:fs/promises');
  const { tmpdir } = require('node:os');
  const path = require('node:path');
  const { startLocalServer } = require('../index');
  const storageDir = await mkdtemp(path.join(tmpdir(), 'studio-catalog-'));
  const server = startLocalServer({
    port: 0,
    videoOptions: {
      storageDir, workerIntervalMs: 0,
      resolveProvider: () => ({ baseUrl: 'https://video.invalid/v1/', apiKey: 'video-key' }),
      fetchUpstream: async (url, options) => {
        assert.equal(String(url), 'https://video.invalid/v1/models');
        assert.equal(options.headers.Authorization, 'Bearer video-key');
        return modelsResponse();
      },
    },
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(storageDir, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const response = await realFetch(`http://127.0.0.1:${server.address().port}/api/models?type=video`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const catalog = await response.json();
  assert.deepEqual(catalog.models, ['MiniMax-H3-Lite', 'MiniMax-H3', 'MiniMax-H3-Highspeed', 'MiniMax-H3-Max', 'happywan', 'wan3.0-video']);
  assert.equal(catalog.defaultModel, 'MiniMax-H3');
  assert.equal(catalog.source, 'upstream');
  assert.equal(catalog.maxReferenceImages, undefined);
  assert.doesNotMatch(JSON.stringify(catalog), /video-key/);
});
test('video catalog reflects changes in access and never invents a default', async () => {
  const data = [{ id: 'happywan' }];
  global.fetch = async () => modelsResponse(data);
  try {
    const url = `${await base()}/api/models?type=video`;
    assert.equal((await (await realFetch(url)).json()).defaultModel, 'happywan');
    data.length = 0;
    const response = await realFetch(url);
    assert.equal(response.status, 200);
    const catalog = await response.json();
    assert.deepEqual(catalog.models, []);
    assert.equal(catalog.defaultModel, '');
    assert.match(catalog.message, /视频模型/);
    assert.doesNotMatch(catalog.message, /MiniMax/);
  } finally { global.fetch = realFetch; }
});
test('the video catalog includes newly advertised video endpoints but not generic task plugins',async()=>{
  global.fetch=async()=>modelsResponse([
    {id:'new-model',supported_endpoint_types:['video-generation']},
    {id:'second-model',supported_endpoint_types:['/v1/videos']},
    {id:'text-only',supported_endpoint_types:['openai']},
    {id:'MiniMax-H3-Regeneration',owned_by:'task plugin',supported_endpoint_types:['openai']},
    {id:'MiniMax-H3-Context-IR',owned_by:'task plugin',supported_endpoint_types:['openai']},
    {id:'test-video-encoder',supported_endpoint_types:['image-generation']},
  ]);
  try {
    const result=await(await realFetch(`${await base()}/api/models?type=video`)).json();
    assert.deepEqual(result.models,['new-model','second-model']);
    assert.equal(result.defaultModel,'new-model');
  } finally { global.fetch=realFetch; }
});
test('missing, unsupported or repeated model type is rejected before contacting upstream', async () => {
  let calls = 0;
  global.fetch = async () => { calls++; return modelsResponse(); };
  try {
    for (const query of ['', '?type=', '?type=text', '?type=image&type=video']) {
      const response = await realFetch(`${await base()}/api/models${query}`);
      assert.equal(response.status, 400, query);
      assert.match((await response.json()).message, /type/);
    }
    assert.equal(calls, 0);
  } finally { global.fetch = realFetch; }
});
test('catalog failure is exposed instead of returning a fictional local model list', async () => {
  global.fetch = async () => new Response('bad gateway', { status: 504 });
  try {
    for (const type of ['image', 'video']) {
      const response = await realFetch(`${await base()}/api/models?type=${type}`);
      assert.equal(response.status, 502);
      const body = await response.json();
      assert.match(body.message, /504/);
      assert.equal(body.models, undefined);
    }
  } finally { global.fetch = realFetch; }
});
test('catalog reports missing image capability rather than guessing from model names', async () => {
  global.fetch = async () => modelsResponse([{ id: 'gpt-image-2.6-flare', supported_endpoint_types: ['openai-response'] }]);
  try {
    const response = await realFetch(`${await base()}/api/models?type=image`);
    assert.equal(response.status, 502);
    assert.match((await response.json()).message, /图片模型/);
  } finally { global.fetch = realFetch; }
});
test('catalog falls back to known image model families when the gateway omits capability fields', async () => {
  // vibe.soyoung.com returns {id, object, created, owned_by, type, display_name} only.
  global.fetch = async () => modelsResponse([
    { id: 'gpt-6.1-terra' },
    { id: 'gpt-image-2.6-flare' },
    { id: 'gpt-image-2.6-sunburst' },
    { id: 'qwen-image-3.0-pro' },
    { id: 'wan2.7-image' },
    { id: 'wan2.7-image-pro' },
    { id: 'wan3.0-video' },
  ]);
  try {
    const response = await realFetch(`${await base()}/api/models?type=image`);
    assert.equal(response.status, 200);
    const catalog = await response.json();
    assert.deepEqual(catalog.models, ['gpt-image-2.6-flare', 'gpt-image-2.6-sunburst', 'qwen-image-3.0-pro', 'wan2.7-image', 'wan2.7-image-pro']);
    assert.equal(catalog.defaultModel, 'gpt-image-2.6-flare');
  } finally { global.fetch = realFetch; }
});
test('catalog with mixed capability declarations still trusts the declared field', async () => {
  // One item declaring types makes the declaration authoritative for the whole list.
  global.fetch = async () => modelsResponse([
    { id: 'gpt-image-2.6-flare', supported_endpoint_types: ['openai-response'] },
    { id: 'gpt-6.1-sol' },
    { id: 'wan2.7-image', supported_endpoint_types: ['image-generation'] },
  ]);
  try {
    const response = await realFetch(`${await base()}/api/models?type=image`);
    const catalog = await response.json();
    assert.deepEqual(response.status === 200 ? catalog.models : catalog.message, ['wan2.7-image']);
  } finally { global.fetch = realFetch; }
});
test('catalog fails explicitly when the upstream payload is malformed', async () => {
  for (const body of ['not-json', JSON.stringify({ object: 'list' })]) {
    global.fetch = async () => new Response(body, { headers: { 'content-type': 'application/json' } });
    try {
      const response = await realFetch(`${await base()}/api/models?type=image`);
      assert.equal(response.status, 502);
      assert.equal((await response.json()).models, undefined);
    } finally { global.fetch = realFetch; }
  }
});
test('a missing configured default falls back to an actual discovered model on submission', async () => {
  global.fetch = async (url, options) => {
    if (new URL(url).pathname === '/v1/models') return modelsResponse([rows[1]]);
    assert.equal(JSON.parse(options.body).model, 'wan2.7-image');
    return new Response(JSON.stringify({ data: [{ b64_json: Buffer.alloc(100, 1).toString('base64') }] }), { headers: { 'content-type': 'application/json' } });
  };
  try {
    const catalogResponse = await realFetch(`${await base()}/api/models?type=image`);
    assert.equal((await catalogResponse.json()).defaultModel, 'wan2.7-image');
    const response = await realFetch(`${await base()}/api/generate-image-stream`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: 'draw', size: 'auto' }),
    });
    assert.match(await response.text(), /event: final_image/);
  } finally { global.fetch = realFetch; }
});
test('a discovered image model can be submitted and a text model is rejected before generation', async () => {
  let imageCalls = 0;
  global.fetch = async (url, options) => {
    if (new URL(url).pathname === '/v1/models') return modelsResponse();
    imageCalls++;
    const payload = JSON.parse(options.body);
    assert.equal(payload.model, 'wan2.7-image');
    return new Response(JSON.stringify({ data: [{ b64_json: Buffer.alloc(100, 1).toString('base64') }] }), { headers: { 'content-type': 'application/json' } });
  };
  try {
    for (const [model, status] of [['wan2.7-image', 200], ['gpt-6.1-sol', 400]]) {
      const response = await realFetch(`${await base()}/api/generate-image-stream`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, prompt: 'draw', size: 'auto' }),
      });
      assert.equal(response.status, status);
      const body = await response.text();
      assert.match(body, status === 200 ? /event: final_image/ : /图片模型/);
    }
    assert.equal(imageCalls, 1);
  } finally { global.fetch = realFetch; }
});
