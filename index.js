const { existsSync } = require('node:fs');
const path = require('node:path');
const express = require('express');

if (require.main === module) {
  const envFile = path.join(__dirname, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
}

const { createImageRouter } = require('./image-api');
const { MAX_UPLOAD_IMAGES } = require('./image-uploads');
const { getModelCatalog } = require('./model-catalog');
const { createEditorModelRouter } = require('./editor-models');
const { createVideoRouter } = require('./video-api');
const workspaces = require('./workspaces.json');

const frontend = path.join(__dirname, 'frontend/dist');

// 仅绑定回环地址还不足以阻止其他网页向本机提交付费请求。
function requireLocalOrigin(req, res, next) {
  const host = req.headers.host?.toLowerCase();
  const port = req.socket.localPort === 80 ? '' : `:${req.socket.localPort}`;
  const local = host === `localhost${port}` || host === `127.0.0.1${port}`;
  const origin = req.headers.origin;
  const site = req.headers['sec-fetch-site'];
  const externalApiRequest = req.path.startsWith('/api/') && (site === 'cross-site' || site === 'same-site');
  if (!local || externalApiRequest || (origin !== undefined && origin !== `http://${host}`)) {
    return res.status(403).json({ message: '仅允许本机同源访问' });
  }
  next();
}

function startLocalServer({ port = Number(process.env.PORT || 3001), videoOptions } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(requireLocalOrigin);
  app.get('/api/models', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const { type } = req.query;
    try {
      const catalog = await getModelCatalog(type, type === 'video' ? videoOptions : undefined);
      if (type === 'image') catalog.maxReferenceImages = MAX_UPLOAD_IMAGES;
      if (type === 'video') catalog.message = catalog.models.length ? '' : '当前 API Key 没有工作台支持的视频模型';
      res.json(catalog);
    } catch (error) {
      res.status(error.status || 502).json({ message: error.message });
    }
  });
  const video = createVideoRouter(videoOptions);
  app.use('/api/video', video);
  app.use('/api/editor/models', createEditorModelRouter());
  app.use('/api', createImageRouter());
  app.use(express.static(frontend));
  app.get(Object.keys(workspaces), (req, res) => {
    res.sendFile(path.join(frontend, 'index.html'));
  });

  const server = app.listen(port, '127.0.0.1', () => video.start());
  server.once('close', () => { void video.close(); });
  return server;
}

if (require.main === module) {
  const server = startLocalServer();
  server.once('listening', () => console.log(`AI Image Studio: http://localhost:${server.address().port}`));
}

module.exports = { startLocalServer };
