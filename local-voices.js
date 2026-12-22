const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const engine = require('./voice-engine');
const { localSpeech } = require('./media-models.mjs');

const idPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const bytesPerSecond = localSpeech.sampleRate * 2;
function check(condition, message) {
  if (!condition) throw Object.assign(new Error(message), { status: 400 });
}
function wave(pcm) {
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(localSpeech.sampleRate, 24);
  header.writeUInt32LE(bytesPerSecond, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

// Store one private record per clone. Only metadata can be read back through HTTP.
function createLocalVoices({ directory = path.join(__dirname, 'output/voices'), backend = engine } = {}) {
  function location(id) {
    check(typeof id === 'string' && idPattern.test(id), '请选择有效的本机音色');
    return path.join(directory, id + '.json');
  }
  async function read(id, metadataOnly = false) {
    const record = JSON.parse(await fs.readFile(location(id), 'utf8'));
    if (
      typeof record?.name !== 'string' ||
      typeof record.transcript !== 'string' ||
      typeof record.audio !== 'string' ||
      !Number.isFinite(record.duration) ||
      record.duration < 3 ||
      record.duration > 15
    )
      throw new SyntaxError('音色文件无效');
    const info = { id, name: record.name, duration: record.duration };
    if (metadataOnly) return info;
    return { ...info, transcript: record.transcript, pcm: Buffer.from(record.audio, 'base64') };
  }
  async function list() {
    let files;
    try {
      files = await fs.readdir(directory);
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
    const voices = [];
    for (const file of files) {
      if (!file.endsWith('.json') || !idPattern.test(file.slice(0, -5))) continue;
      try {
        voices.push(await read(file.slice(0, -5), true));
      } catch (error) {
        // A damaged or concurrently deleted voice cannot invalidate the rest of the library.
        if (!(error instanceof SyntaxError) && error.code !== 'ENOENT') throw error;
      }
    }
    return voices.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  }
  async function save(fields = {}, file) {
    const name = typeof fields.name === 'string' ? fields.name.trim() : '';
    const transcript = typeof fields.transcript === 'string' ? fields.transcript.trim() : '';
    check(fields.consent === 'yes', '请确认已获得声音使用授权');
    check(name && name.length <= 32, '请填写不超过 32 字的音色名称');
    check(/[\p{L}]/u.test(transcript) && transcript.length <= 300, '请填写录音对应的原文，最多 300 字');
    // Browser decodes the sample into a fixed mono s16le stream, never a user-supplied path.
    const pcm = file?.buffer;
    check(
      file?.mimetype === 'application/octet-stream' &&
        pcm &&
        pcm.length % 2 === 0 &&
        pcm.length >= 3 * bytesPerSecond &&
        pcm.length <= 15 * bytesPerSecond,
      '请选择 3～15 秒的单人清晰录音',
    );
    // A constant DC offset in a silent recording is not speech.
    let sum = 0,
      active = 0;
    for (let i = 0; i < pcm.length; i += 2) sum += pcm.readInt16LE(i);
    const mean = sum / (pcm.length / 2);
    for (let i = 0; i < pcm.length; i += 2) if (Math.abs(pcm.readInt16LE(i) - mean) > 160) active++;
    check(active > 1200, '录音过轻或没有声音，请重新录制');
    const id = randomUUID();
    const duration = pcm.length / bytesPerSecond;
    await backend.prepareVoiceModel();
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const temp = location(id) + '.tmp';
    try {
      await fs.writeFile(
        temp,
        JSON.stringify({ name, transcript, duration, audio: pcm.toString('base64') }),
        { flag: 'wx', mode: 0o600 },
      );
      await fs.rename(temp, location(id));
    } finally {
      await fs.rm(temp, { force: true });
    }
    return { id, name, duration };
  }
  async function prepare(id) {
    const voice = await read(id);
    await backend.prepareVoiceModel();
    return voice;
  }
  async function render(voice, input, signal) {
    check(
      typeof input === 'string' && /[\p{L}\p{N}]/u.test(input) && input.length <= 1000,
      '请填写 1～1000 字的配音文字',
    );
    return backend.synthesize(voice, input.trim(), signal);
  }
  return {
    list,
    save,
    prepare,
    render,
    installed: backend.installed,
    async remove(id) {
      await fs.unlink(location(id));
    },
  };
}
function localVoiceError(error) {
  if (error.code === 'ENOENT') return { status: 404, message: '找不到本机音色，请重新选择。' };
  if (error.status === 400 || error.message?.startsWith('本机'))
    return { status: error.status || 503, message: error.message };
  return { status: 500, message: '本机音色处理失败，请检查音色文件和可用磁盘空间。' };
}
module.exports = { createLocalVoices, localVoiceError, wave };
