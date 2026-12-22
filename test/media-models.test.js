const { test } = require('node:test');
const assert = require('node:assert/strict');
const { base } = require('./server');
const local = global.fetch;
const images = ['MiniMax-H3-Image', 'MiniMax-H3-Image-Highspeed'];
const helpers = ['MiniMax-H3-Context-IR', 'MiniMax-H3-Regeneration'];
const audio = [
  'speech-2.8-hd',
  'speech-2.8-turbo',
  'stepaudio-2.5-tts',
  'qwen-audio-3.0-tts-plus',
  'stepaudio-2.5-asr',
  'qwen-audio-3.0-asr-flash',
  'stepaudio-2.5-chat',
  'stepaudio-2.5-realtime',
  'qwen-audio-3.0-realtime-plus',
];
const list = () =>
  Response.json({
    data: [...images, ...helpers, ...audio, 'MiniMax-H3', 'not-a-model'].map((id) => ({
      id,
      supported_endpoint_types: ['openai'],
    })),
  });
function mock(t, handler) {
  t.after(() => {
    global.fetch = local;
  });
  global.fetch = async (url, opts) =>
    new URL(url).pathname === '/v1/models' ? list() : handler(new URL(url).pathname, opts);
}
test('generic gateway labels do not mix the four media capabilities', async (t) => {
  mock(t);
  for (const [type, models] of Object.entries({
    image: images,
    video: ['MiniMax-H3'],
    'video-tools': helpers,
    audio,
  })) {
    const data = await (await local((await base()) + '/api/models?type=' + type)).json();
    assert.deepEqual(data.models?.sort(), [...models].sort());
    assert.ok(models.includes(data.defaultModel));
  }
});
test('H3 image generation and reference editing request one non-streaming image', async (t) => {
  const calls = [];
  mock(t, (path, { body }) => {
    calls.push([path, body instanceof FormData ? Object.fromEntries(body) : JSON.parse(body)]);
    return Response.json({ data: [{ b64_json: Buffer.alloc(146, 1).toString('base64') }] });
  });
  for (const [i, model] of images.entries()) {
    const body = new FormData();
    body.set('prompt', '小船');
    body.set('model', model);
    body.set('size', '1024x1024');
    if (i)
      body.set(
        'images',
        new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }),
        'ref.png',
      );
    const res = await local((await base()) + '/api/generate-image-stream', { method: 'POST', body });
    assert.match(await res.text(), /event: final_image/);
    const [path, params] = calls[i];
    assert.equal(path, i ? '/v1/images/edits' : '/v1/images/generations');
    assert.equal(params.model, model);
    assert.equal(params.response_format, 'b64_json');
    assert.equal(params.partial_images, undefined);
    assert.ok(!params.stream);
    if (i) assert.ok(params['image[]']?.size);
  }
  assert.equal(calls.length, 2);
});
test('speech uses the selected voice, returns audio only and never leaks the key', async (t) => {
  let calls = 0;
  mock(t, (path, opts) => {
    calls++;
    assert.equal(path, '/v1/audio/speech');
    const data = JSON.parse(opts.body);
    assert.equal(data.input, '春天');
    assert.equal(data.response_format, 'mp3');
    return new Response(Buffer.concat([Buffer.from('ID3'), Buffer.alloc(80)]), {
      headers: { 'content-type': 'audio/mpeg', 'x-oneapi-request-id': 'speech-id' },
    });
  });
  for (const model of audio.slice(0, 4)) {
    const body = new FormData();
    body.set('model', model);
    body.set('input', '春天');
    const res = await local((await base()) + '/api/audio/speech', { method: 'POST', body });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'audio/mpeg');
    assert.equal(res.headers.get('x-request-id'), 'speech-id');
    assert.equal((await res.arrayBuffer()).byteLength, 83);
  }
  assert.equal(calls, 4);
});
test('invalid audio operations, files, models and voice ids cannot invoke generation', async (t) => {
  let calls = 0;
  mock(t, () => {
    calls++;
    return Response.json({});
  });
  for (const [op, model, voice] of [
    ['chat', audio[0]],
    ['speech', 'made-up'],
    ['transcribe', audio[4]],
    ['speech', audio[1], 'fake'],
    ['speech', audio[7]],
  ]) {
    const body = new FormData();
    body.set('model', model);
    body.set('input', '春天');
    if (voice) body.set('voice', voice);
    const res = await local((await base()) + '/api/audio/' + op, { method: 'POST', body });
    assert.equal(res.status, 400);
  }
  assert.equal(calls, 0);
});
test('transcription sends a file and audio chat sends audio with the question', async (t) => {
  const wave = Buffer.concat([Buffer.from('RIFF1234WAVE'), Buffer.alloc(100)]);
  mock(t, (path, opts) => {
    if (path === '/v1/audio/transcriptions') {
      assert.equal(opts.body.get('file').size, wave.length);
      return Response.json({ text: '晴天', segments: [{ start: 0, end: 1, text: '晴天' }] });
    }
    assert.equal(path, '/v1/chat/completions');
    assert.match(opts.body, /input_audio/);
    return Response.json({ choices: [{ message: { content: '晴天' } }] });
  });
  for (const model of audio.slice(4, 7)) {
    const body = new FormData();
    body.set('model', model);
    body.set('file', new Blob([wave], { type: 'audio/wav' }), 'a.wav');
    body.set('input', '天气？');
    const res = await local(
      (await base()) + '/api/audio/' + (model.endsWith('chat') ? 'chat' : 'transcribe'),
      { method: 'POST', body },
    );
    assert.equal(res.status, 200);
    assert.equal((await res.json()).text, '晴天');
  }
});

test('2K regeneration only offers an accepted standard H3 source in the last seven days', () => {
  const { canRegenerate } = require('../media-models.mjs');
  const now = Date.now();
  const task = {
    model: 'MiniMax-H3',
    resolution: '768P',
    status: 'succeeded',
    upstreamTaskId: 'source',
    createdAt: now,
  };
  assert.ok(canRegenerate(task, now));
  for (const item of [
    { model: 'MiniMax-H3-Lite' },
    { resolution: '2K' },
    { status: 'failed' },
    { upstreamTaskId: null },
    { createdAt: now - 7 * 86400000 },
    { createdAt: undefined },
  ]) {
    assert.equal(canRegenerate({ ...task, ...item }, now), false);
  }
});

test('a link-only H3 image is forwarded as the finished image', async (t) => {
  const { readImageStream } = await import('../frontend/src/image-stream.mjs');
  const url = 'https://example.invalid/result.webp?image=1';
  mock(t, () => Response.json({ data: [{ url }] }));
  const body = new FormData();
  body.set('prompt', '测试');
  body.set('model', images[0]);
  body.set('size', 'auto');
  assert.equal(
    await readImageStream(
      await local((await base()) + '/api/generate-image-stream', { method: 'POST', body }),
    ),
    url,
  );
});

test('audio credentials and audio data are redacted and failures are not resubmitted', async (t) => {
  let calls = 0;
  mock(t, () => {
    calls++;
    return Response.json(
      { error: { message: 'Bearer test-only data:audio/wav;base64,private' } },
      { status: 503, headers: { 'x-oneapi-request-id': 'error-id' } },
    );
  });
  const body = new FormData();
  body.set('input', '测试');
  body.set('model', audio[0]);
  const response = await local((await base()) + '/api/audio/speech', { method: 'POST', body });
  assert.equal(response.status, 502);
  assert.equal(response.headers.get('x-request-id'), 'error-id');
  assert.doesNotMatch(await response.text(), /test-only|private/);
  assert.equal(calls, 1);
});

test('an adapted audio model removed from the gateway cannot be submitted', async (t) => {
  let calls = 0;
  t.after(() => {
    global.fetch = local;
  });
  global.fetch = async (url, opts) => {
    calls++;
    assert.equal(new URL(url).pathname, '/v1/models');
    assert.equal(opts.method, undefined);
    return Response.json({ data: [{ id: audio[2] }] });
  };
  const body = new FormData();
  body.set('model', audio[0]);
  body.set('input', '没有权限');
  const res = await local((await base()) + '/api/audio/speech', { method: 'POST', body });
  assert.equal(res.status, 400);
  assert.equal(calls, 1);
});
