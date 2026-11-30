const path = require('node:path');
const fs = require('node:fs/promises');
const { createHash, randomUUID } = require('node:crypto');
const express = require('express');

// Fixed, redistributable model artifacts. No user images are uploaded to these hosts.
const MODELS = Object.freeze({
  'u2netp.onnx': {
    url: 'https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx',
    size: 4574861, algorithm: 'sha256', hash: '309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8',
  },
  'lama.onnx': {
    url: 'https://huggingface.co/othytenk/lama-int4-int8/resolve/b52ebb642126086fe3da1524a3b1d7629ae4c6a9/lama_int4_int8_r4.onnx',
    size: 36931151, algorithm: 'sha256', hash: '4e3b78a253eb4abf21896811c928ffa91214b916e5d6ced24cecdd7999b4aaa1',
  },
});

function createModelStore({ directory = process.env.EDITOR_MODEL_CACHE_DIR || path.join(__dirname, '.cache/editor-models'), models = MODELS, fetch: fetchModel = global.fetch } = {}) {
  directory = path.resolve(directory);
  const pending = new Map();
  const verified = new Set();
  async function valid(file, model) {
    try {
      if ((await fs.stat(file)).size !== model.size) return false;
      return createHash(model.algorithm).update(await fs.readFile(file)).digest('hex') === model.hash;
    } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  }
  async function prepare(name) {
    const model = models[name], file = path.join(directory, name);
    await fs.mkdir(directory, { recursive: true });
    if (verified.has(name) || await valid(file, model)) { verified.add(name); return file; }
    const temporary = `${file}.${randomUUID()}.tmp`;
    let handle;
    try {
      const response = await fetchModel(model.url, { signal: AbortSignal.timeout(180_000), redirect: 'follow' });
      if (!response.ok || !response.body) throw new Error('模型下载失败，请检查网络后重试');
      handle = await fs.open(temporary, 'wx');
      const digest = createHash(model.algorithm); let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > model.size) throw new Error('模型文件大小校验失败');
        digest.update(chunk); await handle.writeFile(chunk);
      }
      if (size !== model.size || digest.digest('hex') !== model.hash) throw new Error('模型文件校验失败');
      await handle.close(); handle = null;
      await fs.rename(temporary, file); verified.add(name); return file;
    } finally { await handle?.close(); await fs.rm(temporary, { force: true }); }
  }
  return {
    async get(name) {
      if (!Object.hasOwn(models, name)) throw new Error('未知的图片编辑模型');
      if (!pending.has(name)) pending.set(name, prepare(name).finally(() => pending.delete(name)));
      return pending.get(name);
    },
  };
}

function createEditorModelRouter(options) {
  const router = express.Router(), store = createModelStore(options);
  router.get('/:name', async (req, res) => {
    if (!Object.hasOwn(MODELS, req.params.name)) return res.status(404).json({ message: '未知的图片编辑模型' });
    res.setTimeout(240_000);
    try {
      const file = await store.get(req.params.name);
      if (res.destroyed) return;
      res.set('Cache-Control', 'public, max-age=31536000, immutable');
      res.type('application/octet-stream');
      res.sendFile(file);
    } catch (error) {
      if (!res.destroyed) res.status(502).json({ message: '本地编辑模型准备失败，请检查服务器网络后重试。' });
      console.error('[editor-model]', req.params.name, error.message);
    }
  });
  return router;
}
module.exports = { MODELS, createModelStore, createEditorModelRouter };
