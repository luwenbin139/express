const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const { saveVideoArtifact } = require('./video-artifacts');
const { readErrorBody, safeDiagnostic } = require('./upstream-diagnostics');

const VIDEO_MODEL = /^MiniMax-H3(?:-(?:Highspeed|Lite|Max))?$/;
const ID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const ACTIVE = new Set(['queued', 'running']);

function safeUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value.replace(/&amp;/g, '&'));
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function extractVideoUrls(value) {
  const urls = new Set();
  function add(value) { const url = safeUrl(value); if (url) urls.add(url); }
  function visit(node, videoContext = false) {
    if (typeof node === 'string') {
      if (videoContext) add(node);
      for (const match of node.matchAll(/https?:\/\/[^\s<>"'`\)\]\\]+/g)) {
        try { if (/\.(mp4|webm|mov|m4v)$/i.test(new URL(match[0]).pathname)) add(match[0]); } catch { /* not a URL */ }
      }
      for (const match of node.matchAll(/(?<!!)\[([^\]]*(?:视频|video|download|下载)[^\]]*)\]\((https?:\/\/[^\s)]+)\)/gi)) add(match[2]);
      if (/^[\s]*[\[{]/.test(node)) { try { visit(JSON.parse(node)); } catch { /* ordinary text */ } }
    } else if (Array.isArray(node)) node.forEach(item => visit(item, videoContext));
    else if (node && typeof node === 'object') {
      for (const [key, child] of Object.entries(node)) visit(child, /^(video_url|videoUrl|download_url)$/.test(key) || (videoContext && key === 'url'));
    }
  }
  visit(value);
  return [...urls];
}

async function upstreamFailure(response, apiKey) {
  return failureFields(await readErrorBody(response), apiKey);
}

function failureFields(text, apiKey) {
  let payload; try { payload = JSON.parse(text); } catch { /* Plain text and HTML errors are common. */ }
  const message = payload?.error?.message ?? payload?.base_resp?.status_msg ?? payload?.message ?? (typeof payload?.error === 'string' ? payload.error : text);
  const rawCode = payload?.error?.code ?? payload?.base_resp?.status_code ?? payload?.code ?? /\((\d+)\)\s*$/.exec(message)?.[1];
  const code = typeof rawCode === 'number' ? rawCode : typeof rawCode === 'string' ? (/^\d+$/.test(rawCode) ? Number(rawCode) : safeDiagnostic(rawCode, apiKey).slice(0, 80)) : undefined;
  return { detail: safeDiagnostic(message, apiKey) || undefined, upstreamCode: code, ...(typeof payload?.request_id === 'string' ? { upstreamRequestId: safeDiagnostic(payload.request_id, apiKey).slice(0, 200) } : {}) };
}

function publicTask(task) {
  const { fingerprint, clientRequestId, upstreamVideoUrl, ...view } = task;
  return view;
}

function createMiniMaxVideoRouter({ resolveProvider, fetchUpstream = (...args) => fetch(...args), storageDir = path.join(__dirname, '.cache/video-tasks'), videoDir = path.join(__dirname, 'output/videos'), workerIntervalMs = 5000 } = {}) {
  const router = express.Router();
  const tasks = new Map();
  const writes = new Map();
  const queries = new Map();
  const downloads = new Map();
  const localVideoUrl = id => `/api/video/tasks/${id}/video`;
  const videoFile = id => path.join(videoDir, `${id}.mp4`);
  function localFileExists(task) {
    try { const stat = fs.statSync(videoFile(task.id)); return stat.isFile() && stat.size >= 24; } catch { return false; }
  }
  const uploads = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 10, fieldSize: 16000 } });
  // Restarting the app must never silently submit another paid generation.
  fs.mkdirSync(storageDir, { recursive: true });
  const saved = fs.readdirSync(storageDir).filter(name => ID.test(name.replace(/\.json$/, '')) && name.endsWith('.json'));
  for (const name of saved) {
    try {
      const task = JSON.parse(fs.readFileSync(path.join(storageDir, name), 'utf8'));
      if (!ID.test(task.id) || name !== `${task.id}.json`) continue;
      if (ACTIVE.has(task.status)) {
        task.status = 'uncertain';
        task.message = '服务重启，无法确认上次生成结果。请先查看平台任务与使用日志，避免重复扣费。';
      }
      if (task.status === 'succeeded') {
        task.upstreamVideoUrl = safeUrl(task.upstreamVideoUrl) || safeUrl(task.videoUrl);
        delete task.videoUrl;
        delete task.videoStorageError;
        if (localFileExists(task)) {
          task.videoUrl = localVideoUrl(task.id); task.videoStorage = 'saved';
          task.message = '视频已保存到本地';
        } else { delete task.videoStorage; }
      }
      tasks.set(task.id, task);
    } catch { /* A damaged local record does not prevent other tasks loading. */ }
  }

  async function save(task) {
    task.updatedAt = Date.now();
    const snapshot = JSON.stringify(task);
    const previous = writes.get(task.id) || Promise.resolve();
    const write = previous.catch(() => {}).then(async () => {
      const temp = path.join(storageDir, `${task.id}.${crypto.randomUUID()}.tmp`);
      await fsp.writeFile(temp, snapshot, { mode: 0o600 });
      await fsp.rename(temp, path.join(storageDir, `${task.id}.json`));
    });
    writes.set(task.id, write);
    try { await write; } finally { if (writes.get(task.id) === write) writes.delete(task.id); }
  }
  function providerSnapshot() {
    const value = resolveProvider();
    if (!value.apiKey) throw Object.assign(new Error('服务端尚未配置视频服务 API Key'), { status: 503 });
    return { ...value, baseUrl: value.baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '') };
  }
  async function getModels(provider) {
    const response = await fetchUpstream(`${provider.baseUrl}/v1/models`, { headers: { Authorization: `Bearer ${provider.apiKey}`, Accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error(`获取 MiniMax 模型失败：HTTP ${response.status}`);
    const payload = await response.json();
    if (!Array.isArray(payload.data)) throw new Error('上游模型目录格式不正确');
    return [...new Set(payload.data.map(item => item?.id).filter(id => typeof id === 'string' && VIDEO_MODEL.test(id)))];
  }
  router.get('/models', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const models = await getModels(providerSnapshot());
      res.json({ models, defaultModel: models.includes('MiniMax-H3') ? 'MiniMax-H3' : models[0] || '', source: 'upstream', message: models.length ? '' : '当前 API Key 没有可用的 MiniMax H3 视频模型' });
    } catch (error) { res.status(error.status || 502).json({ message: error.message }); }
  });
  router.get('/tasks/:id', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const task = ID.test(req.params.id) && tasks.get(req.params.id);
    if (!task) return res.status(404).json({ message: '未找到这个视频任务，请核对任务编号' });
    if (task.upstreamTaskId && !['succeeded', 'failed'].includes(task.status)) await refreshNativeTask(task);
    if (task.status === 'succeeded') {
      if (task.videoStorage === 'saved' && !localFileExists(task)) {
        delete task.videoUrl; delete task.videoStorage;
      }
      if (!task.videoStorage) void archiveTask(task);
    }
    res.json(publicTask(task));
  });

  router.get('/tasks/:id/video', (req, res) => {
    const task = ID.test(req.params.id) && tasks.get(req.params.id);
    if (!task || task.status !== 'succeeded' || !localFileExists(task)) return res.status(404).json({ message: '本地视频尚未保存完成，请刷新任务或重试保存' });
    res.set('Content-Type', 'video/mp4');
    if (req.query.download === '1') res.attachment(`minimax-${task.id}.mp4`);
    res.sendFile(path.resolve(videoFile(task.id)), { dotfiles: 'deny', headers: { 'Cache-Control': 'private, max-age=0, must-revalidate' } }, error => {
      if (!error) return;
      if (!res.headersSent) res.status(error.statusCode || 500).end();
      else res.destroy();
    });
  });
  router.post('/tasks/:id/save', (req, res) => {
    const task = ID.test(req.params.id) && tasks.get(req.params.id);
    if (!task) return res.status(404).json({ message: '未找到这个视频任务' });
    if (task.status !== 'succeeded') return res.status(409).json({ message: '视频尚未生成完成' });
    if (task.videoStorage === 'saved' && localFileExists(task)) return res.json(publicTask(task));
    void archiveTask(task);
    res.status(202).json(publicTask(task));
  });

  router.get('/requests/:id', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const task = ID.test(req.params.id) && [...tasks.values()].find(item => item.clientRequestId === req.params.id);
    if (!task) return res.status(404).json({ message: '暂未找到这个提交编号对应的任务' });
    res.json(publicTask(task));
  });

  function rejectTask(task, fields, status) {
    Object.assign(task, fields, { upstreamStatus: status });
    const ambiguous = status >= 500 || status === 408;
    task.status = ambiguous ? 'uncertain' : 'failed';
    task.message = ambiguous ? `上游返回 HTTP ${status}，暂时无法确认生成结果。请先查看平台任务与使用日志，避免重复生成。`
      : /unknown model/i.test(task.detail || '') ? `视频服务不识别模型 ${task.model}（HTTP ${status}），请检查视频服务的模型支持。`
      : `视频服务拒绝了请求（HTTP ${status}），请查看上游详情。`;
  }

  function hasBusinessError(payload) {
    return Boolean(payload?.error || (payload?.base_resp && payload.base_resp.status_code !== 0));
  }

  async function runTask(task, provider, image) {
    try {
      task.status = 'running'; task.message = '正在向视频服务创建任务'; await save(task);
      const content = [{ type: 'text', text: task.prompt }];
      if (image) content.push({ type: 'image_url', image_url: { url: image }, role: 'first_frame' });
      // H3 uses the asynchronous video protocol. Chat Completions routes H3 to the text adapter.
      const response = await fetchUpstream(`${provider.baseUrl}/v2/video_generation`, {
        method: 'POST', headers: { Authorization: `Bearer ${provider.apiKey}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ model: task.model, content, duration: task.duration, resolution: task.resolution, ratio: task.aspectRatio }),
        signal: AbortSignal.timeout(90000),
      });
      task.upstreamRequestId = response.headers.get('x-request-id') || undefined;
      if (!response.ok) { rejectTask(task, await upstreamFailure(response, provider.apiKey), response.status); return; }
      const payload = await response.json();
      if (hasBusinessError(payload)) { rejectTask(task, failureFields(JSON.stringify(payload), provider.apiKey), response.status); return; }
      if (typeof payload.task_id !== 'string' || !payload.task_id.trim() || payload.task_id.length > 256 || /[\x00-\x1f]/.test(payload.task_id)) {
        task.status = 'uncertain'; task.message = '视频服务未返回有效任务编号，请先核对平台任务与使用日志，避免重复生成。'; return;
      }
      // Make the accepted ID durable before exposing it to any status query.
      const accepted = { ...task, upstreamTaskId: payload.task_id, message: '视频任务已创建，正在生成，请耐心等待' };
      await save(accepted); Object.assign(task, accepted);
    } catch (error) {
      task.status = 'uncertain'; task.message = '创建视频任务时连接中断或返回异常，请先核对平台任务与使用日志，避免重复生成。';
      task.detail = safeDiagnostic(error.message || error, provider.apiKey);
    } finally {
      try { await save(task); } catch { task.message += ' 本地任务记录保存失败，请保留任务编号。'; }
    }
  }

  async function refreshNativeTask(task) {
    if (queries.has(task.id)) return queries.get(task.id);
    const query = (async () => {
      let provider;
      try {
        provider = providerSnapshot();
        if (provider.baseUrl !== task.providerBaseUrl) {
          task.status = 'uncertain'; task.message = '视频服务地址已变更，请切回原服务后查询这个任务。'; return;
        }
        const response = await fetchUpstream(`${provider.baseUrl}/v2/query/video_generation/${encodeURIComponent(task.upstreamTaskId)}`, {
          method: 'GET', headers: { Authorization: `Bearer ${provider.apiKey}`, Accept: 'application/json' }, signal: AbortSignal.timeout(20000),
        });
        if (!response.ok) {
          const failure = await upstreamFailure(response, provider.apiKey);
          task.detail = failure.detail;
          // Query failures do not mean an accepted generation failed. Keep its button locked.
          task.message = `视频状态查询暂时失败（HTTP ${response.status}），正在继续查询；不会重新创建任务。`;
          return;
        }
        const payload = await response.json();
        if (hasBusinessError(payload)) {
          task.detail = failureFields(JSON.stringify(payload), provider.apiKey).detail;
          task.message = '视频状态查询暂时失败，请稍后刷新；不会重新创建任务。'; return;
        }
        const remote = payload.task;
        if (!remote || !['queued', 'running', 'succeeded', 'failed', 'cancelled'].includes(remote.status)) {
          task.status = 'uncertain'; task.message = '视频服务返回了无法识别的任务状态，请刷新状态或查看平台任务日志。'; return;
        }
        delete task.detail;
        if (remote.status === 'succeeded') {
          const url = safeUrl(remote.content?.url) || extractVideoUrls(remote)[0];
          if (!url) { task.status = 'uncertain'; task.message = '上游任务已完成，但没有返回有效的视频链接，请查看平台任务日志。'; return; }
          task.upstreamVideoUrl = url; task.status = 'succeeded'; task.message = '视频已生成，正在保存到本地';
          void archiveTask(task);
        } else if (remote.status === 'failed' || remote.status === 'cancelled') {
          task.status = 'failed'; task.message = remote.status === 'cancelled' ? '上游视频任务已取消' : '上游视频任务生成失败，请查看上游详情。';
          Object.assign(task, failureFields(JSON.stringify({ error: remote.error || { message: task.message } }), provider.apiKey));
        } else {
          task.status = remote.status; task.message = remote.status === 'queued' ? '视频任务正在上游排队，请耐心等待' : '正在生成视频，请耐心等待';
        }
      } catch (error) {
        task.message = '视频状态暂时无法查询，请稍后刷新；不会重新创建任务。';
        task.detail = safeDiagnostic(error.message || error, provider?.apiKey || '');
      } finally {
        try { await save(task); } catch { task.message += ' 本地任务记录保存失败，请保留任务编号。'; }
      }
    })();
    queries.set(task.id, query);
    try { await query; } finally { if (queries.get(task.id) === query) queries.delete(task.id); }
  }

  async function refreshArtifactUrl(task) {
    if (!task.upstreamTaskId) throw new Error('原视频链接已失效，且没有上游任务编号可查询');
    const provider = providerSnapshot();
    if (task.providerBaseUrl && task.providerBaseUrl !== provider.baseUrl) throw new Error('请切回生成该视频时的服务后重试保存');
    const response = await fetchUpstream(`${provider.baseUrl}/v2/query/video_generation/${encodeURIComponent(task.upstreamTaskId)}`, {
      method: 'GET', headers: { Authorization: `Bearer ${provider.apiKey}`, Accept: 'application/json' }, signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw new Error(`刷新视频链接失败（HTTP ${response.status}）`);
    const payload = await response.json();
    const url = payload.task?.status === 'succeeded' && safeUrl(payload.task.content?.url);
    if (!url) throw new Error('上游没有返回可下载的成片链接');
    task.upstreamVideoUrl = url;
    return url;
  }
  async function archiveTask(task) {
    if (downloads.has(task.id)) return downloads.get(task.id);
    task.videoStorage = 'saving'; task.message = '视频已生成，正在保存到本地';
    delete task.videoUrl; delete task.videoStorageError;
    const download = (async () => {
      try {
        await save(task);
        const url = safeUrl(task.upstreamVideoUrl) || await refreshArtifactUrl(task);
        const result = await saveVideoArtifact({ url, filename: videoFile(task.id), fetchMedia: fetchUpstream, refreshUrl: () => refreshArtifactUrl(task) });
        task.upstreamVideoUrl = result.sourceUrl;
        task.videoUrl = localVideoUrl(task.id); task.videoBytes = result.bytes;
        task.videoSavedAt = Date.now(); task.videoStorage = 'saved'; task.message = '视频已保存到本地';
      } catch (error) {
        task.videoStorage = 'failed'; task.message = '视频已生成，本地保存失败，请重试保存';
        // Never show signed links or fetch error details in the browser.
        task.videoStorageError = `本地保存失败：${error.code || (error.message?.startsWith('视频') || error.message?.startsWith('下载') ? error.message : '下载连接或本地磁盘暂时不可用')}。重试保存不会重新生成视频。`;
      } finally {
        try { await save(task); } catch { task.videoStorageError = '本地任务记录保存失败，请检查磁盘后重试保存。'; }
      }
    })();
    downloads.set(task.id, download);
    try { await download; } finally { if (downloads.get(task.id) === download) downloads.delete(task.id); }
  }

  let stopped = false; let workerTimer;
  async function work() {
    if (stopped) return;
    await Promise.allSettled([...tasks.values()].map(async task => {
      if (task.upstreamTaskId && ['queued', 'running', 'uncertain'].includes(task.status)) await refreshNativeTask(task);
      if (task.status === 'succeeded' && (!task.videoStorage || task.videoStorage === 'saving')) await archiveTask(task);
    }));
    if (!stopped) workerTimer = setTimeout(work, workerIntervalMs).unref();
  }
  let started = false;
  router.start = () => {
    if (started || stopped || workerIntervalMs <= 0) return;
    started = true; workerTimer = setTimeout(work, workerIntervalMs).unref();
  };
  router.close = async () => {
    stopped = true; clearTimeout(workerTimer);
    await Promise.allSettled([...queries.values(), ...downloads.values()]);
  };

  router.post('/tasks', (req, res) => uploads.single('reference')(req, res, async uploadError => {
    if (uploadError) return res.status(uploadError.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ message: uploadError.code === 'LIMIT_FILE_SIZE' ? '参考图不能超过 10MB' : '上传内容不正确，只能上传一张参考图' });
    try {
      const { model, duration, resolution, aspectRatio: submittedAspectRatio, clientRequestId } = req.body || {};
      const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
      if (!VIDEO_MODEL.test(model || '') || !prompt || prompt.length > 4000 || !(model === 'MiniMax-H3' ? ['768P', '2K'] : ['480P', '768P']).includes(resolution) || !(req.file ? ['adaptive','16:9','9:16','1:1'] : ['16:9','9:16','1:1']).includes(submittedAspectRatio) || !ID.test(clientRequestId || '')) return res.status(400).json({ message: '请填写有效的提示词、模型和视频参数（提示词最多 4000 字）' });
      // A first frame determines the output ratio; the native API ignores fixed ratios.
      const aspectRatio = req.file ? 'adaptive' : submittedAspectRatio;
      const durationSeconds = typeof duration === 'string' ? Number(duration) : NaN;
      const minimumDuration = model === 'MiniMax-H3-Max' ? 5 : 4;
      if (!Number.isInteger(durationSeconds) || durationSeconds < minimumDuration || durationSeconds > 15) return res.status(400).json({ message: `${model} 的时长需为 ${minimumDuration}–15 秒的整数` });
      const fingerprint = crypto.createHash('sha256').update(JSON.stringify({ model, prompt, duration, resolution, aspectRatio })).update(req.file?.buffer || '').digest('hex');
      function existing() { return [...tasks.values()].find(task => task.clientRequestId === clientRequestId); }
      function reuse(task) { return task.fingerprint === fingerprint ? res.status(200).json(publicTask(task)) : res.status(409).json({ message: '这个提交编号已经用于另一个任务，请重新提交' }); }
      if (existing()) return reuse(existing());
      if ([...tasks.values()].filter(task => ACTIVE.has(task.status)).length >= 2) return res.status(429).json({ message: '已有两个视频任务正在生成，请等待完成后再提交' });
      let image;
      if (req.file) {
        if (!['image/png','image/jpeg','image/webp'].includes(req.file.mimetype)) return res.status(400).json({ message: '参考图仅支持 PNG、JPG、WebP' });
        try {
          const pipeline = sharp(req.file.buffer, { limitInputPixels: 40000000 });
          const metadata = await pipeline.metadata();
          if (!['png','jpeg','webp'].includes(metadata.format)) throw new Error('unsupported image');
          const compressed = await pipeline.rotate().resize({ width: 1920, height: 1920, fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 82 }).toBuffer();
          image = `data:image/jpeg;base64,${compressed.toString('base64')}`;
        } catch { return res.status(400).json({ message: '参考图无法读取或像素过大，请换一张图片' }); }
      }
      const provider = providerSnapshot();
      const models = await getModels(provider);
      if (!models.includes(model)) return res.status(400).json({ message: '当前 API Key 未授权这个 MiniMax 视频模型，请刷新模型列表' });
      // A concurrent duplicate may have completed catalog/image validation while we awaited it.
      if (existing()) return reuse(existing());
      if ([...tasks.values()].filter(task => ACTIVE.has(task.status)).length >= 2) return res.status(429).json({ message: '已有两个视频任务正在生成，请稍后再提交' });
      const task = { id: crypto.randomUUID(), clientRequestId, fingerprint, status: 'queued', message: '任务已提交，即将开始生成', protocol: 'minimax-v2', providerBaseUrl: provider.baseUrl, model, prompt, duration: durationSeconds, resolution, aspectRatio, hasReference: Boolean(image), createdAt: Date.now(), updatedAt: Date.now() };
      tasks.set(task.id, task);
      try { await save(task); } catch (error) { tasks.delete(task.id); throw error; }
      res.status(202).json(publicTask(task));
      void runTask(task, provider, image);
    } catch (error) { res.status(error.status || 502).json({ message: '提交视频任务失败：' + (error.status === 503 ? error.message : '请检查模型服务或本地存储后重试') }); }
  }));
  return router;
}
module.exports = { createMiniMaxVideoRouter, extractVideoUrls };
