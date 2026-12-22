const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { WebSocketServer, WebSocket } = require('ws');
const { audioProfile, localSpeech } = require('../media-models.mjs');
const { startLocalServer } = require('../index');
const { createLocalVoices } = require('../local-voices');
const { modelGuide } = require('../frontend/src/model-guide.mjs');
const step = 'stepaudio-2.5-realtime';
const qwen = 'qwen-audio-3.0-realtime-plus';
const speech = 'stepaudio-2.5-tts';
const realFetch = global.fetch;
const source = Buffer.alloc(48000 * 4);
for (let i = 0; i < source.length; i += 2) source.writeInt16LE(Math.round(4000 * Math.sin(i / 30)), i);
const mockResult = Buffer.from([12, 3, 40, 5]);
const transcript = '这是单人朗读的录音';
const sampleFields = { name: '声音一', transcript, consent: 'yes' };
function form(fields, pcm) {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.set(key, value);
  if (pcm) body.set('file', new Blob([pcm], { type: 'application/octet-stream' }), 'sample.pcm');
  return { method: 'POST', body };
}

async function setup(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'local-voices-'));
  const renders = [];
  const voiceOptions = {
    directory,
    backend: {
      async installed() {
        return true;
      },
      async prepareVoiceModel() {},
      async synthesize(voice, text, signal) {
        assert.equal(signal.aborted, false);
        assert.deepEqual(voice.pcm, source);
        assert.equal(voice.transcript, transcript);
        renders.push(text);
        return mockResult;
      },
    },
  };
  const server = startLocalServer({
    port: 0,
    voiceOptions,
    videoOptions: {
      storageDir: path.join(directory, 'tasks'),
      videoDir: path.join(directory, 'videos'),
      workerIntervalMs: 0,
    },
  });
  await once(server, 'listening');
  const root = 'http://127.0.0.1:' + server.address().port;
  const request = (route, options) => realFetch(root + '/api/audio/' + route, options);
  t.after(async () => {
    await new Promise((r) => server.close(r));
    await fs.rm(directory, { recursive: true, force: true });
  });
  const create = async () => {
    const res = await request('voices', form(sampleFields, source));
    assert.equal(res.status, 201);
    return res.json();
  };
  return { request, root, create, voiceOptions, renders };
}

test('presets match each model, retaining spaces and providing unique searchable IDs', () => {
  for (const [model, count] of [
    ['speech-2.8-turbo', 327],
    ['speech-2.8-hd', 327],
    [speech, 66],
    ['qwen-audio-3.0-tts-plus', 599],
    [qwen, 5],
  ]) {
    const rows = audioProfile(model).voices;
    assert.equal(new Set(rows.map((row) => row[0])).size, count);
    assert.equal(rows.length, count);
    assert.ok(rows.every(([id, name]) => id && id.trim() === id && name));
  }
  assert.ok(audioProfile('speech-2.8-hd').voices.some(([id]) => id === 'Chinese (Mandarin)_News_Anchor'));
  assert.match(modelGuide(localSpeech.id).summary, /本机/);
});
test('local clone persists across reloads, exposes metadata only, synthesizes WAV without upstream and can be removed', async (t) => {
  const { request, create, voiceOptions, renders } = await setup(t);
  let calls = 0;
  global.fetch = async () => {
    calls++;
    throw new Error('unexpected upstream');
  };
  t.after(() => {
    global.fetch = realFetch;
  });
  const item = await create();
  assert.deepEqual(Object.keys(item).sort(), ['duration', 'id', 'name']);
  assert.equal(item.duration, 4);
  assert.deepEqual(await createLocalVoices(voiceOptions).list(), [item]);
  assert.deepEqual(await (await request('voices')).json(), { voices: [item], installed: true });
  const speak = () => request('speech', form({ model: localSpeech.id, voice: item.id, input: '你好呀。' }));
  const res = await speak();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'audio/wav');
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.equal(bytes.readUInt32LE(24), 24000);
  assert.equal(bytes.readUInt32LE(40), mockResult.length);
  assert.deepEqual(bytes.subarray(44), mockResult);
  assert.deepEqual(renders, ['你好呀。']);
  assert.equal((await request('speech', form({ model: speech, voice: item.id, input: '测试' }))).status, 400);
  assert.equal((await request('voices/' + item.id, { method: 'DELETE' })).status, 204);
  assert.deepEqual(await createLocalVoices(voiceOptions).list(), []);
  assert.equal((await speak()).status, 404);
  assert.equal(calls, 0);
});

test('reject unapproved, silent, too short, too long or malformed samples and arbitrary paths', async (t) => {
  const { request } = await setup(t);
  for (const [fields, pcm] of [
    [{ consent: 'no' }, source],
    [{ transcript: '  ' }, source],
    [{ name: '' }, source],
    [{}, undefined],
    [{}, Buffer.alloc(source.length)],
    [{}, source.subarray(0, 100)],
    [{}, source.subarray(0, source.length - 1)],
    [{}, Buffer.alloc(16 * 48000, 5)],
    [{}, Buffer.alloc(source.length, 12)],
  ]) {
    const res = await request('voices', form({ ...sampleFields, ...fields }, pcm));
    assert.equal(res.status, 400);
  }
  assert.equal(
    (await request('voices/' + encodeURIComponent('../outside'), { method: 'DELETE' })).status,
    400,
  );
  assert.equal(
    (await request('speech', form({ model: localSpeech.id, voice: '../outside', input: '你好' }))).status,
    400,
  );
  assert.deepEqual((await (await request('voices')).json()).voices, []);
});

test('a single unreadable record does not hide other saved voices', async (t) => {
  const { request, create, voiceOptions } = await setup(t);
  const first = await create();
  const second = await create();
  await fs.writeFile(path.join(voiceOptions.directory, first.id + '.json'), '{');
  const result = await request('voices');
  assert.equal(result.status, 200);
  assert.deepEqual((await result.json()).voices, [second]);
});

test(
  'both realtime models can read replies in the same local clone without sharing it or playing two voices',
  { timeout: 10000 },
  async (t) => {
    const { root, create, renders } = await setup(t);
    const { id } = await create();
    const previous = { ...process.env };
    const stub = createServer((req, res) => {
      assert.equal(req.url, '/v1/models');
      res.end(JSON.stringify({ data: [{ id: qwen }, { id: step }] }));
    });
    const wss = new WebSocketServer({ server: stub });
    stub.listen(0, '127.0.0.1');
    await once(stub, 'listening');
    process.env.OPENAI_BASE_URL = 'http://127.0.0.1:' + stub.address().port;
    process.env.OPENAI_PROVIDER = 'primary';
    process.env.OPENAI_API_KEY = 'stub';
    const sessions = [];
    wss.on('connection', (socket, req) => {
      assert.ok(!req.url.includes(id));
      const send = (type, fields) => socket.send(JSON.stringify({ type, ...fields }));
      send('session.created');
      let turn = 0;
      socket.on('message', (raw) => {
        const event = JSON.parse(raw);
        assert.ok(!raw.toString().includes(id) && !raw.toString().includes(transcript));
        if (event.type === 'session.update') {
          sessions.push(event.session);
          send('session.updated');
        } else if (event.type === 'response.create') {
          send('response.audio.delta', { delta: 'AQIDBA==' });
          if (turn++ === 0) {
            send('response.text.delta', { delta: '你好' });
            send('response.audio_transcript.delta', { delta: '你好' });
            send('response.done');
          } else if (turn === 2)
            send('response.done', { response: { output: [{ content: [{ transcript: '再见' }] }] } });
          else if (turn === 3) {
            send('response.output_text.delta', { delta: '请' });
            send('response.output_text.done', { text: '请坐' });
            send('response.done');
          } else send('response.done');
        }
      });
    });
    t.after(() => {
      for (const key of ['OPENAI_BASE_URL', 'OPENAI_API_KEY', 'OPENAI_PROVIDER']) {
        if (previous[key] === undefined) delete process.env[key];
        else process.env[key] = previous[key];
      }
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      stub.close();
    });
    async function connect(model, query, success = true) {
      const client = new WebSocket(
        root.replace('http:', 'ws:') + '/api/audio/realtime?model=' + model + '&' + query,
        { origin: root },
      );
      const [ready] = await once(client, 'message');
      assert.equal(JSON.parse(ready).type, success ? 'ready' : 'error');
      return client;
    }
    for (const query of ['voice=longanlingxin', 'clone=bad', 'clone=' + id + '&voice=xiaoyue']) {
      (await connect(step, query, false)).close();
    }
    assert.equal(sessions.length, 0);
    for (const model of [step, qwen]) {
      const ws = await connect(model, 'clone=' + id);
      const settings = sessions.at(-1);
      assert.equal(settings.voice, undefined);
      assert.deepEqual(settings.modalities, model === step ? ['text', 'audio'] : ['text']);
      for (const answer of ['你好', '再见', '请坐']) {
        const parts = [];
        const done = new Promise((resolve) => {
          function handle(data, binary) {
            if (binary) return parts.push(data);
            const event = JSON.parse(data);
            if (event.type === 'done') {
              ws.off('message', handle);
              resolve();
            } else parts.push(event);
          }
          ws.on('message', handle);
        });
        ws.send(Buffer.from([1, 2]));
        ws.send('commit');
        await done;
        assert.deepEqual(parts.slice(-2), [{ type: 'synthesizing' }, mockResult]);
        assert.equal(
          parts
            .slice(0, -2)
            .map((part) => part.text)
            .join(''),
          answer,
        );
      }
      const missing = once(ws, 'message');
      ws.send(Buffer.from([1, 2]));
      ws.send('commit');
      const [error, binary] = await missing;
      assert.equal(binary, false);
      assert.equal(JSON.parse(error).type, 'error');
      ws.close();
    }
    assert.deepEqual(renders, ['你好', '再见', '请坐', '你好', '再见', '请坐']);
    (await connect(qwen, 'voice=longanlingxin')).close();
    assert.equal(sessions.at(-1).voice, 'longanlingxin');
  },
);
