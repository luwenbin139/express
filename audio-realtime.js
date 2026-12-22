const { WebSocketServer, WebSocket } = require('ws');
const { audioProfile } = require('./media-models.mjs');
const { localVoiceError } = require('./local-voices');
const { authorizeAudio } = require('./audio-api');
const { safeDiagnostic } = require('./upstream-diagnostics');

// Browser sends PCM and one "commit" per turn. Model, instructions and credentials stay server-side.
function attachRealtime(server, voices) {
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
    const params = new URL(req.url, 'http://' + host).searchParams;
    wss.handleUpgrade(req, socket, head, (client) =>
      bridge(client, params.get('model'), params.get('voice'), params.get('clone'), voices),
    );
  }
  server.on('upgrade', upgrade);
  return () => {
    server.off('upgrade', upgrade);
    for (const client of wss.clients) client.terminate();
    wss.close();
  };
}

async function bridge(client, model, voice, cloneId, voices) {
  const abort = new AbortController();
  let clone,
    answer = '',
    stream = '';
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
    abort.abort();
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
      answer = stream = '';
      post('input_audio_buffer.commit');
      post('response.create');
      deadline(45000);
    } else stop('请先录入一段语音');
  });
  function readyForNextTurn() {
    state = 'ready';
    deadline(120000);
    send('done');
  }
  function appendReply(type, text, complete = false) {
    if (state !== 'responding' || typeof text !== 'string' || !text) return;
    if (clone) {
      // Use a single stream, even when the gateway sends both raw text and an audio transcript.
      // A final full-text event can supply a missing suffix, or the entire reply.
      if (complete) {
        if (!text.startsWith(answer)) return;
        text = text.slice(answer.length);
        if (!text) return;
      } else if (stream && stream !== type) return;
      stream ||= type;
      if (answer.length + text.length > 1000) return stop('回复超过本机朗读的 1000 字上限。');
      answer += text;
    }
    send('text', text);
  }
  async function readAnswer() {
    if (!answer.trim()) return stop('实时模型没有返回可朗读的文字，请切换模型或使用系统音色。');
    state = 'synthesizing';
    send('synthesizing');
    deadline(120000);
    try {
      const pcm = await voices.render(clone, answer, abort.signal);
      if (state !== 'synthesizing' || client.readyState !== WebSocket.OPEN) return;
      for (let i = 0; i < pcm.length; i += 48000) client.send(pcm.subarray(i, i + 48000));
      readyForNextTurn();
    } catch (error) {
      stop(localVoiceError(error).message);
    }
  }
  deadline(30000);
  try {
    const profile = audioProfile(model);
    if (
      profile?.mode !== 'realtime' ||
      (voice !== null && (cloneId !== null || !profile.voices.some(([id]) => id === voice)))
    )
      return stop('请为当前实时模型选择有效的回复音色');
    if (cloneId !== null) {
      deadline(300000);
      try {
        clone = await voices.prepare(cloneId);
      } catch (error) {
        return stop(localVoiceError(error).message);
      }
      if (abort.signal.aborted) return;
      deadline(30000);
    }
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
              // StepAudio requires both modalities. Only play local PCM for a cloned voice.
              modalities: clone && model === 'qwen-audio-3.0-realtime-plus' ? ['text'] : ['text', 'audio'],
              ...(voice ? { voice } : {}),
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
          if (!clone && typeof event.delta === 'string' && client.readyState === WebSocket.OPEN) {
            if (client.bufferedAmount > 2 * 1024 * 1024) return stop('音频播放连接拥堵');
            client.send(Buffer.from(event.delta, 'base64'));
          }
          break;
        case 'response.audio_transcript.delta':
        case 'response.output_audio_transcript.delta':
        case 'response.output_text.delta':
        case 'response.text.delta':
          appendReply(event.type, event.delta);
          break;
        case 'response.audio_transcript.done':
        case 'response.output_audio_transcript.done':
        case 'response.text.done':
        case 'response.output_text.done': {
          if (clone) appendReply(event.type, event.transcript || event.text, true);
          break;
        }
        case 'response.done':
          if (state !== 'responding') break;
          if (['failed', 'cancelled', 'incomplete'].includes(event.response?.status))
            return stop('实时回答未完成');
          if (clone) {
            const output = event.response?.output;
            if (!answer && Array.isArray(output)) {
              const text = output
                .flatMap((item) => (Array.isArray(item?.content) ? item.content : []))
                .map((part) => part?.text || part?.transcript)
                .filter((value) => typeof value === 'string')
                .join('');
              appendReply(event.type, text, true);
            }
            if (!abort.signal.aborted) void readAnswer();
          } else readyForNextTurn();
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
