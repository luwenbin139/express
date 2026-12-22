const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { WebSocketServer, WebSocket } = require('ws');
const { base } = require('./server');
const models = ['stepaudio-2.5-realtime', 'qwen-audio-3.0-realtime-plus'];

test('realtime only accepts a local same-origin upgrade', async () => {
  const root = await base();
  const client = new WebSocket(root.replace('http:', 'ws:') + '/api/audio/realtime?model=' + models[0], {
    origin: 'https://foreign.invalid',
  });
  const [err] = await once(client, 'error');
  assert.match(err.message, /403/);
});

test(
  'a local realtime session bridges PCM and multiple turns and closes with the client',
  { timeout: 5000 },
  async (t) => {
    const stub = createServer((req, res) => {
      assert.equal(req.url, '/v1/models');
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: models.map((id) => ({ id })) }));
    });
    const wss = new WebSocketServer({ server: stub });
    stub.listen(0, '127.0.0.1');
    await once(stub, 'listening');
    const original = process.env.OPENAI_BASE_URL;
    process.env.OPENAI_BASE_URL = 'http://127.0.0.1:' + stub.address().port;
    const root = await base();
    let connections = 0;
    const clients = [];
    t.after(() => {
      process.env.OPENAI_BASE_URL = original;
      for (const socket of [...clients, ...wss.clients]) socket.terminate();
      wss.close();
      stub.close();
    });
    let disconnected;
    wss.on('connection', (ws, req) => {
      assert.equal(req.headers.authorization, 'Bearer test-only');
      assert.equal(req.url, '/v1/realtime?model=' + models[connections++]);
      disconnected = once(ws, 'close');
      const send = (type, extra) => ws.send(JSON.stringify({ type, ...extra }));
      send('session.created');
      let appended = false,
        committed = false;
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'session.update') {
          assert.equal(msg.session.turn_detection, null);
          send('session.updated');
        } else if (msg.type === 'input_audio_buffer.append') {
          assert.equal(msg.audio, 'AQIDBA==');
          appended = true;
        } else if (msg.type === 'input_audio_buffer.commit') {
          assert.ok(appended);
          committed = true;
        } else {
          assert.equal(msg.type, 'response.create');
          assert.ok(committed);
          committed = appended = false;
          send('response.audio_transcript.delta', { delta: '你好' });
          send('response.audio.delta', { delta: 'BQYHCA==' });
          send('response.done');
        }
      });
    });
    for (const model of models) {
      const client = new WebSocket(root.replace('http:', 'ws:') + '/api/audio/realtime?model=' + model, {
        origin: root,
      });
      clients.push(client);
      const received = [];
      const ready = once(client, 'message');
      client.on('message', (buf, binary) => received.push(binary ? [...buf] : JSON.parse(buf.toString())));
      await ready;
      assert.deepEqual(received.shift(), { type: 'ready' });
      for (let i = 0; i < 2; i++) {
        const done = new Promise((resolve) => {
          const handler = (buf, binary) => {
            if (!binary && JSON.parse(buf).type === 'done') {
              client.off('message', handler);
              resolve();
            }
          };
          client.on('message', handler);
        });
        client.send(Buffer.from([1, 2, 3, 4]));
        client.send('commit');
        await done;
        assert.deepEqual(received.splice(0), [
          { type: 'text', text: '你好' },
          [5, 6, 7, 8],
          { type: 'done' },
        ]);
      }
      client.close();
      await disconnected;
    }
    assert.equal(connections, 2);
  },
);

test('microphone worklet flushes the last mono PCM samples before the end marker', () => {
  const vm = require('node:vm');
  const fs = require('node:fs');
  const values = [];
  let capture;
  vm.runInNewContext(fs.readFileSync(require.resolve('../frontend/public/pcm-capture.js'), 'utf8'), {
    AudioWorkletProcessor: class {
      port = { postMessage: (message) => values.push(message) };
    },
    registerProcessor: (name, ctor) => {
      assert.equal(name, 'pcm-capture');
      capture = new ctor();
    },
  });
  assert.equal(capture.process([[new Float32Array(1025)]]), true);
  capture.process([[Float32Array.from([-1, 0.5, 1])]]);
  capture.port.onmessage();
  assert.equal(values[0].byteLength, 2048);
  assert.deepEqual([...new Int16Array(values[1])], [0, -32768, 16384, 32767]);
  assert.equal(values[2], 'end');
  assert.equal(capture.process([[new Float32Array(128)]]), false);
});
