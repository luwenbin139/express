const path = require('node:path');
const { OfflineTts, GenerationConfig } = require('sherpa-onnx-node');

process.once('message', ({ directory, pcm, transcript, text }) => {
  const file = (name) => path.join(directory, name);
  const tts = new OfflineTts({
    model: {
      zipvoice: {
        encoder: file('encoder.int8.onnx'),
        decoder: file('decoder.int8.onnx'),
        tokens: file('tokens.txt'),
        lexicon: file('lexicon.txt'),
        dataDir: file('espeak-ng-data'),
        vocoder: file('../vocos_24khz.onnx'),
      },
      numThreads: 4,
      provider: 'cpu',
    },
    maxNumSentences: 1,
  });
  const samples = new Float32Array(pcm.length / 2);
  for (let i = 0; i < samples.length; i++) samples[i] = pcm.readInt16LE(i * 2) / 32768;
  const generationConfig = new GenerationConfig({
    referenceAudio: samples,
    referenceSampleRate: 24000,
    referenceText: transcript,
    numSteps: 4,
    speed: 1,
    extra: { min_char_in_sentence: 10 },
  });
  const chunks = [];
  // Keep long unpunctuated scripts within the model's inference window.
  for (const part of text.match(/.{1,80}(?:[。！？.!?]\s*|\s+|$)|.{1,80}/gu) || []) {
    if (!/[\p{L}\p{N}]/u.test(part)) continue;
    const audio = tts.generate({ text: part.trim(), generationConfig });
    if (audio.sampleRate !== 24000 || audio.samples.length < 2400) throw new Error('Empty speech');
    const bytes = Buffer.alloc(audio.samples.length * 2);
    for (let i = 0; i < audio.samples.length; i++)
      bytes.writeInt16LE(Math.round(Math.min(1, Math.max(-1, audio.samples[i])) * 32767), i * 2);
    chunks.push(bytes);
  }
  process.send(Buffer.concat(chunks), () => process.disconnect());
});
