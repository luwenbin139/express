import { miniVoices, stepVoices, qwenVoices } from './voice-catalog.mjs';

// These gateway entries share a generic endpoint label. Always intersect with /v1/models.
export const h3Images = ['MiniMax-H3-Image', 'MiniMax-H3-Image-Highspeed'];
export const promptModel = 'MiniMax-H3-Context-IR';
export const upscaleModel = 'MiniMax-H3-Regeneration';
export const videoTools = [promptModel, upscaleModel];
// The local engine works without gateway credentials and never goes in /v1/models.
export const localSpeech = { id: 'zipvoice-local', mode: 'speech', voices: [], sampleRate: 24000 };
const qwenRealtimeVoices = [
  ['longanqian', '龙安浅'],
  ['longanlingxin', '龙安灵心'],
  ['longanlingxi', '龙安灵希'],
  ['longanxiaoxin', '龙安小昕'],
  ['longanlufeng', '龙安鲁风'],
];
export const audioProfiles = [
  { id: 'speech-2.8-turbo', mode: 'speech', voices: miniVoices },
  { id: 'speech-2.8-hd', mode: 'speech', voices: miniVoices },
  { id: 'stepaudio-2.5-tts', mode: 'speech', voices: stepVoices },
  { id: 'qwen-audio-3.0-tts-plus', mode: 'speech', voices: qwenVoices },
  { id: 'stepaudio-2.5-asr', mode: 'transcribe' },
  { id: 'qwen-audio-3.0-asr-flash', mode: 'transcribe' },
  { id: 'stepaudio-2.5-chat', mode: 'chat' },
  { id: 'stepaudio-2.5-realtime', mode: 'realtime', sampleRate: 24000, voices: stepVoices },
  { id: 'qwen-audio-3.0-realtime-plus', mode: 'realtime', sampleRate: 16000, voices: qwenRealtimeVoices },
];
export function audioProfile(id) {
  return audioProfiles.find((item) => item.id === id);
}

export function canRegenerate(task, now = Date.now()) {
  return (
    task?.model === 'MiniMax-H3' &&
    task.status === 'succeeded' &&
    task.resolution === '768P' &&
    Boolean(task.upstreamTaskId) &&
    Number.isFinite(task.createdAt) &&
    task.createdAt <= now &&
    now - task.createdAt < 7 * 86400000
  );
}
