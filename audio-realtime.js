const { WebSocketServer, WebSocket } = require('ws');
const { audioProfile } = require('./media-models.mjs');
const { authorizeAudio } = require('./audio-api');
const { safeDiagnostic } = require('./upstream-diagnostics');

// Browser sends PCM and one "commit" per turn. Model, instructions and credentials stay server-side.
function attachRealtime(server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, perMessageDeflate: false });
  function upgrade(req, socket, head) {
    const host = req.headers.host?.toLowerCase();
    const port = socket.localPort === 80 ? '' : ':' + socket.localPort;
    if (
      !['localhost' + port, '127.0.0.1' + port].includes(host) ||
      req.headers.origin !== 'http://' + host ||
      !req.url.startsWith('/api/audio/realtime?')
    ) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    const model = new URL(req.url, 'http://' + host).searchParams.get('model');
    wss.handleUpgrade(req, socket, head, (client) => bridge(client, model));
  }
  server.on('upgrade', upgrade);
  return () => {
    server.off('upgrade', upgrade);
    for (const client of wss.clients) client.terminate();
    wss.close();
  };
}

async function bridge(client, model) {
  let upstream,
    timer,
    key,
    state = 'connecting',
    samples = 0;
  const sampleRate = audioProfile(model)?.sampleRate;
  const send = (type, text) => {
    if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ type, text }));
  };
  const post = (type, data) => upstream.send(JSON.stringify({ type, ...data }));
  function stop(message) {
    clearTimeout(timer);
    if (state === 'closed') return;
    state = 'closed';
    if (message) send('error', safeDiagnostic(message, key).slice(0, 256));
    client.close();
    upstream?.close();
  }
  function deadline(ms) {
    clearTimeout(timer);
    timer = setTimeout(() => stop('实时对话超时，连接已关闭。'), ms).unref();
  }
  client.on('close', () => stop());
  client.on('error', () => stop());
  client.on('message', (message, binary) => {
    if (state !== 'ready' || upstream?.readyState !== WebSocket.OPEN) return stop('实时语音尚未就绪');
    if (binary && message.length && !(message.length % 2)) {
      samples += message.length / 2;
      if (samples > sampleRate * 65 || upstream.bufferedAmount > 1024 * 1024)
        return stop('说话时间过长或网络拥堵，请重新连接。');
      if (samples === message.length / 2) deadline(70000);
      post('input_audio_buffer.append', { audio: message.toString('base64') });
    } else if (!binary && message.toString() === 'commit' && samples > 0) {
      samples = 0;
      state = 'responding';
      post('input_audio_buffer.commit');
      post('response.create');
      deadline(45000);
    } else stop('请先录入一段语音');
  });
  deadline(30000);
  try {
    const provider = await authorizeAudio(model, 'realtime');
    if (state === 'closed' || client.readyState !== WebSocket.OPEN) return;
    key = provider.apiKey;
    const url = new URL(provider.baseUrl + '/v1/realtime');
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('model', model);
    upstream = new WebSocket(url, {
      headers: { Authorization: 'Bearer ' + key, 'OpenAI-Beta': 'realtime=v1' },
      handshakeTimeout: 15000,
      maxPayload: 2 * 1024 * 1024,
      perMessageDeflate: false,
      followRedirects: false,
    });
    upstream.on('error', (error) => stop('实时语音连接失败 · ' + error.message));
    upstream.on('close', () => stop('上游实时会话已结束'));
    upstream.on('message', (raw) => {
      let event;
      try {
        event = JSON.parse(raw.toString());
      } catch {
        return stop('实时服务返回格式无效');
      }
      if (!event || state === 'closed') return;
      switch (event.type) {
        case 'session.created':
          if (state !== 'connecting') return;
          state = 'configuring';
          post('session.update', {
            session: {
              modalities: ['text', 'audio'],
              turn_detection: null,
              input_audio_format: 'pcm16',
              output_audio_format: 'pcm16',
              instructions: '请用中文简短回应，每次只说一句话。',
            },
          });
          break;
        case 'session.updated':
          if (state === 'configuring') {
            state = 'ready';
            deadline(120000);
            send('ready');
          }
          break;
        case 'response.audio.delta':
        case 'response.output_audio.delta':
          if (typeof event.delta === 'string' && client.readyState === WebSocket.OPEN) {
            if (client.bufferedAmount > 2 * 1024 * 1024) return stop('音频播放连接拥堵');
            client.send(Buffer.from(event.delta, 'base64'));
          }
          break;
        case 'response.audio_transcript.delta':
        case 'response.output_audio_transcript.delta':
        case 'response.output_text.delta':
        case 'response.text.delta':
          if (typeof event.delta === 'string') send('text', event.delta);
          break;
        case 'response.done':
          if (['failed', 'cancelled', 'incomplete'].includes(event.response?.status))
            return stop('实时回答未完成');
          state = 'ready';
          deadline(120000);
          send('done');
          break;
        case 'error':
          stop(event.error?.message || event.message || '实时服务拒绝了请求');
          break;
      }
    });
  } catch (error) {
    stop(error.message);
  }
}
module.exports = { attachRealtime };
