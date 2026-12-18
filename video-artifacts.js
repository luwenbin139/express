const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

// Stream into a temporary file so incomplete or error responses never become playable.
async function saveVideoArtifact({ url, filename, fetchMedia, refreshUrl }) {
  await fsp.mkdir(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${crypto.randomUUID()}.part`;
  const signal = AbortSignal.timeout(10 * 60 * 1000);
  let response;
  try {
    response = await fetchMedia(url, { method: 'GET', signal });
    if ([401, 403, 404].includes(response.status) && refreshUrl) {
      await response.body?.cancel();
      url = await refreshUrl();
      response = await fetchMedia(url, { method: 'GET', signal });
    }
    if (response.status !== 200 || !response.body) throw new Error(`视频下载失败（HTTP ${response.status}）`);
    const type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (type && !['video/mp4', 'application/mp4', 'application/octet-stream'].includes(type)) throw new Error('下载结果不是 MP4 视频');
    const length = response.headers.get('content-length');
    const expected = length === null ? null : Number(length);
    const maximum = 1024 * 1024 * 1024;
    if (expected !== null && (!Number.isSafeInteger(expected) || expected < 24 || expected > maximum)) throw new Error('视频文件大小无效或超过 1GB');
    let bytes = 0; let header = Buffer.alloc(0);
    const validate = new Transform({ transform(chunk, encoding, callback) {
      bytes += chunk.length;
      if (bytes > maximum) return callback(new Error('视频文件超过 1GB'));
      if (header.length < 12) header = Buffer.concat([header, chunk.subarray(0, 12 - header.length)]);
      callback(null, chunk);
    } });
    await pipeline(Readable.fromWeb(response.body), validate, fs.createWriteStream(temporary, { flags: 'wx', mode: 0o600 }), { signal });
    if (bytes < 24 || header.toString('ascii', 4, 8) !== 'ftyp') throw new Error('下载结果缺少有效的 MP4 文件头');
    if (expected !== null && bytes !== expected) throw new Error('视频下载不完整，请重试保存');
    await fsp.rename(temporary, filename);
    return { bytes, sourceUrl: url };
  } finally {
    try { await response?.body?.cancel(); } catch { /* pipeline already consumed or cancelled it */ }
    await fsp.rm(temporary, { force: true });
  }
}
module.exports = { saveVideoArtifact };
