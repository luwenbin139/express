const { fork, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createModelStore } = require('./editor-models');

const archive = 'sherpa-onnx-zipvoice-distill-int8-zh-en-emilia';
const root = path.join(__dirname, '.cache/voice-models');
const directory = path.join(root, archive);
const releases = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/';
const models = {
  [archive + '.tar.bz2']: {
    url: releases + 'tts-models/' + archive + '.tar.bz2',
    size: 109162785,
    algorithm: 'sha256',
    hash: '77219c8b40f4ee8d73a7f902305ff6c1128ef9b54461c41b4ca6ed890b6c2803',
  },
  'vocos_24khz.onnx': {
    url: releases + 'vocoder-models/vocos_24khz.onnx',
    size: 54157409,
    algorithm: 'sha256',
    hash: 'bcb3b970e384161c4d634f0bb9e999ff1c471b34c9bc0b1049a5014065ed3cc0',
  },
};
const store = createModelStore({ directory: root, models });
let preparing;
async function installed() {
  try {
    await Promise.all(
      [
        'encoder.int8.onnx',
        'decoder.int8.onnx',
        'tokens.txt',
        'lexicon.txt',
        'espeak-ng-data/phondata',
        '../vocos_24khz.onnx',
      ].map((file) => fs.access(path.join(directory, file))),
    );
    return true;
  } catch {
    return false;
  }
}
async function prepare() {
  const [file] = await Promise.all(Object.keys(models).map((name) => store.get(name)));
  if (await installed()) return;
  const temp = await fs.mkdtemp(path.join(root, 'extract-'));
  try {
    await promisify(execFile)('tar', ['-xjf', file, '-C', temp, '--exclude=*/test_wavs*'], {
      timeout: 90000,
    });
    await fs.rm(directory, { recursive: true, force: true });
    await fs.rename(path.join(temp, archive), directory);
    if (!(await installed())) throw new Error('模型文件不完整');
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}

function prepareVoiceModel() {
  return (preparing ??= prepare().catch(() => {
    preparing = undefined;
    throw new Error(
      '本机克隆模型准备失败，请检查 GitHub 下载连接和 tar 解压工具，再运行 npm run voice:prepare。',
    );
  }));
}

// Isolate the native engine so cancellation, errors and long synthesis cannot block the server.
let running = false;
async function synthesize({ pcm, transcript }, text, signal) {
  if (running) throw new Error('本机正在合成另一段语音，请稍后再试。');
  running = true;
  try {
    await prepareVoiceModel();
    signal.throwIfAborted();
    return await new Promise((resolve, reject) => {
      const worker = fork(require.resolve('./voice-worker'), [], {
        serialization: 'advanced',
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
        execArgv: [],
        signal,
        timeout: 300000,
      });
      const fail = () => reject(new Error('本机合成失败，请检查录音和原文，或缩短要朗读的文字。'));
      worker.once('error', fail);
      worker.once('exit', fail);
      worker.once('message', (audio) => {
        if (!Buffer.isBuffer(audio) || !audio.length) return fail();
        resolve(audio);
      });
      worker.send({ directory, pcm, transcript, text });
    });
  } finally {
    running = false;
  }
}

module.exports = { installed, prepareVoiceModel, synthesize };
if (require.main === module) {
  prepareVoiceModel()
    .then(() => console.log('ZipVoice 已就绪。'))
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
