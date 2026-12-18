const { after } = require('node:test');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// 不加载本机 .env，也不读取或恢复用户的视频任务。上游由各用例模拟。
process.env.OPENAI_PROVIDER = 'primary';
process.env.OPENAI_BASE_URL = 'https://upstream.invalid';
process.env.OPENAI_API_KEY = 'test-only';
const { startLocalServer } = require('../index');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-test-'));
const server = startLocalServer({
  port: 0,
  videoOptions: { storageDir: directory, videoDir: path.join(directory, 'videos'), workerIntervalMs: 0 },
});
const ready = once(server, 'listening');
async function base() {
  await ready;
  return `http://127.0.0.1:${server.address().port}`;
}
after(async () => {
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(directory, { recursive: true, force: true });
});
module.exports = { base, server };
