const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { base, server } = require('./server');
const { MAX_UPLOAD_IMAGES } = require('../image-uploads');

test('only local, same-origin requests can reach the API', async () => {
  const root = await base();
  const url = root + '/api/generate-image-stream';
  for (const origin of ['https://foreign.example', 'http://localhost:9876', 'null']) {
    const rejected = await fetch(url, { method: 'POST', headers: { origin } });
    assert.equal(rejected.status, 403);
    assert.equal(rejected.headers.has('access-control-allow-origin'), false);
  }
  const local = await fetch(url, { method: 'POST', headers: { origin: root } });
  assert.equal(local.status, 400);
  assert.match(await local.text(), /请输入图片提示词/);
});

test('rejects nonlocal Host headers even without an Origin', async () => {
  const url = await base();
  const status = await new Promise((resolve, reject) => {
    http.get(url, { headers: { host: 'foreign.example' } }, response => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
  assert.equal(status, 403);
});

test('old WeChat endpoint is gone', async () => {
  const res = await fetch(`${await base()}/api/wx_openid`, { headers: { 'x-wx-source': 'test', 'x-wx-openid': 'obsolete' } });
  assert.equal(res.status, 404);
});

test('binds only to loopback and serves every local workspace', async () => {
  const root = await base();
  assert.equal(server.address().address, '127.0.0.1');
  for (const route of ['/', '/generator', '/editor', '/editor/', '/tools', '/video', '/audio']) {
    const response = await fetch(root + route);
    assert.equal(response.status, 200, route);
    assert.match(await response.text(), /id="root"/);
  }
});

test('the retired English workspace and its API routes are not served', async () => {
  const root = await base();
  for (const route of ['/english', '/english/']) {
    const response = await fetch(root + route, { redirect: 'manual' });
    assert.equal(response.status, 404, route);
  }
  for (const action of ['generate-image-stream', 'extract-character', 'refine-image-stream']) {
    const response = await fetch(root + '/api/english/' + action, { method: 'POST' });
    assert.equal(response.status, 404, action);
  }
});

test('the generator still enforces its own multipart reference limit', async () => {
  const body = new FormData();
  body.set('prompt', 'test');
  const image = new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' });
  for (let i = 0; i <= MAX_UPLOAD_IMAGES; i++) body.append('images', image, `${i}.png`);
  const response = await fetch(`${await base()}/api/generate-image-stream`, { method: 'POST', body });
  assert.equal(response.status, 400);
  assert.ok((await response.text()).includes(`最多上传 ${MAX_UPLOAD_IMAGES} 张图片`));
});

test('bad JSON still gets a single SSE error and a request ID', async () => {
  const response = await fetch(`${await base()}/api/generate-image-stream`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{',
  });
  assert.equal(response.status, 400);
  const text = await response.text();
  assert.match(text, /不是有效的 JSON/);
  assert.equal(text.match(/event: error/g)?.length, 1);
  assert.ok(text.includes(response.headers.get('x-request-id')));
});

test('cross-site requests without Origin cannot trigger local API work', async () => {
  const url = `${await base()}/api/editor/models/not-a-model`;
  const response = await fetch(url, { headers: { 'sec-fetch-site': 'cross-site' } });
  assert.equal(response.status, 403);
});
