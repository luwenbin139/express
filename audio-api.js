const express = require('express');
const multer = require('multer');
const { localVoiceError, wave } = require('./local-voices');
const { localSpeech, audioProfile } = require('./media-models.mjs');
const { getModelCatalog, resolveModelProvider } = require('./model-catalog');
const { readErrorBody, safeDiagnostic } = require('./upstream-diagnostics');

const MB = 1024 * 1024;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    files: 1,
    fileSize: 20 * MB,
    fields: 4,
    fieldSize: 16000,
  },
}).single('file');

function audioFormat(buffer) {
  if (!buffer || buffer.length < 12) return '';
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WAVE') return 'wav';
  if (buffer.toString('ascii', 0, 3) === 'ID3' || (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0))
    return 'mp3';
  return '';
}

function badInput(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

function audioRequest(mode, fields, file) {
  const { model, voice } = fields;
  const profile = audioProfile(model);
  if (!profile || profile.mode !== mode || mode === 'realtime') badInput('请选择与当前功能匹配的语音模型');
  const input = typeof fields.input === 'string' ? fields.input.trim() : '';
  const json = (path, data) => ({ path, body: JSON.stringify({ model, ...data }), type: 'application/json' });
  if (mode === 'speech') {
    if (file || !input || input.length > 1000) badInput('请填写 1–1000 字的配音文字');
    if (voice !== undefined && !profile.voices.some(([id]) => id === voice))
      badInput('当前模型不支持这个音色');
    return json('/v1/audio/speech', { input, voice: voice ?? profile.voices[0][0], response_format: 'mp3' });
  }
  const format = audioFormat(file?.buffer);
  if (!format) badInput('请上传有效的 WAV 或 MP3 音频');
  const mime = format === 'wav' ? 'audio/wav' : 'audio/mpeg';
  if (mode === 'transcribe') {
    const body = new FormData();
    body.set('model', model);
    body.set('file', new Blob([file.buffer], { type: mime }), 'audio.' + format);
    body.set('response_format', 'json');
    return { path: '/v1/audio/transcriptions', body };
  }
  if (!input || input.length > 1000) badInput('请填写关于录音的问题，最多 1000 字');
  return json('/v1/chat/completions', {
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'input_audio',
            input_audio: { data: 'data:' + mime + ';base64,' + file.buffer.toString('base64'), format },
          },
          { type: 'text', text: input },
        ],
      },
    ],
    max_tokens: 512,
    stream: false,
  });
}

async function authorizeAudio(model, mode) {
  if (audioProfile(model)?.mode !== mode) badInput('不支持此语音操作');
  const provider = resolveModelProvider();
  const catalog = await getModelCatalog('audio', { provider });
  if (!catalog.models.includes(model)) badInput('当前网关未授权此语音模型，请刷新模型列表');
  return provider;
}

async function readAudio(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 48 * MB) throw new Error('返回音频过大，请缩短文本');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function createAudioRouter(voices) {
  const router = express.Router();
  const localRoute = (handler) => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      await handler(req, res);
    } catch (error) {
      const { status, message } = localVoiceError(error);
      if (!res.destroyed) res.status(status).json({ message });
    }
  };
  router.get(
    '/voices',
    localRoute(async (_req, res) => {
      res.json({ voices: await voices.list(), installed: await voices.installed() });
    }),
  );
  router.delete(
    '/voices/:id',
    localRoute(async (req, res) => {
      await voices.remove(req.params.id);
      res.sendStatus(204);
    }),
  );
  const saveVoice = localRoute(async (req, res) => {
    res.status(201).json(await voices.save(req.body, req.file));
  });
  const localSpeechRequest = localRoute(async (req, res) => {
    if (req.file) badInput('请先保存录音，再选择本机音色');
    const abort = new AbortController();
    res.once('close', () => abort.abort());
    const voice = await voices.prepare(req.body.voice);
    const pcm = await voices.render(voice, req.body.input, abort.signal);
    if (!res.destroyed) res.type('audio/wav').send(wave(pcm));
  });
  router.post('/:mode', (req, res) =>
    upload(req, res, async (error) => {
      res.set('Cache-Control', 'no-store');
      if (error)
        return res
          .status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400)
          .json({ message: '只能上传一段不超过 20 MB 的音频' });
      const { mode } = req.params;
      if (mode === 'voices') return saveVoice(req, res);
      if (mode === 'speech' && req.body?.model === localSpeech.id) return localSpeechRequest(req, res);
      let key = '';
      const abort = new AbortController();
      res.once('close', () => abort.abort());
      try {
        const request = audioRequest(mode, req.body || {}, req.file);
        const provider = await authorizeAudio(req.body.model, mode);
        key = provider.apiKey;
        if (res.destroyed) return;
        const headers = { Authorization: 'Bearer ' + key };
        if (request.type) headers['Content-Type'] = request.type;
        const response = await fetch(provider.baseUrl + request.path, {
          method: 'POST',
          headers,
          body: request.body,
          redirect: 'error',
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(180000)]),
        });
        const trace = response.headers.get('x-oneapi-request-id') || response.headers.get('x-request-id');
        if (trace && /^[A-Za-z0-9._:-]{1,200}$/.test(trace) && !trace.includes(key))
          res.set('X-Request-ID', trace);
        if (!response.ok) {
          const body = await readErrorBody(response);
          let reason;
          try {
            const info = JSON.parse(body);
            reason = info.error?.message || info.message;
          } catch {
            /* no raw HTML */
          }
          throw new Error('语音服务返回 HTTP ' + response.status + (reason ? ' · ' + reason : ''));
        }
        if (mode === 'speech' && !response.headers.get('content-type')?.includes('json')) {
          const bytes = await readAudio(response);
          const format = audioFormat(bytes);
          if (!format) throw new Error('配音结果缺少有效的音频文件头');
          return res.type(format === 'mp3' ? 'audio/mpeg' : 'audio/wav').send(bytes);
        }
        const payload = await response.json();
        if (payload.error) throw new Error(payload.error.message || '语音服务处理失败');
        const text = mode === 'chat' ? payload.choices?.[0]?.message?.content : payload.text;
        if (mode === 'speech' || typeof text !== 'string' || !text.trim())
          throw new Error('未收到有效结果，请核对网关日志');
        const segments =
          mode === 'transcribe' && Array.isArray(payload.segments)
            ? payload.segments
                .filter(
                  (s) =>
                    s &&
                    Number.isFinite(s.start) &&
                    s.start >= 0 &&
                    Number.isFinite(s.end) &&
                    s.end > s.start &&
                    typeof s.text === 'string' &&
                    s.text.trim(),
                )
                .map(({ start, end, text }) => ({ start, end, text }))
            : [];
        res.json({ text: text.trim(), segments });
      } catch (err) {
        if (res.destroyed) return;
        const message = safeDiagnostic(err.message, key)
          .replace(/data:audio\/[^ ]+/gi, '[音频已隐藏]')
          .slice(0, 400);
        res
          .status(err.status === 400 ? 400 : 502)
          .json({ message: message || '语音请求失败，请核对使用日志' });
      }
    }),
  );
  return router;
}
module.exports = { createAudioRouter, authorizeAudio };
