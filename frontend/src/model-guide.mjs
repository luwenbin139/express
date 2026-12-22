import { localSpeech, audioProfile, h3Images, promptModel, upscaleModel } from '../../media-models.mjs';
import { videoProfile } from '../../video-models.mjs';

// These are usage suggestions for this workspace. Availability still comes from the gateway.
const guides = new Map([
  [
    'gpt-image-2.6-flare',
    ['GPT Image 2.6 Flare', '侧重出图速度，适合试构图、光线和配色，再逐步调整局部细节。'],
  ],
  [
    'gpt-image-2.6-sunburst',
    ['GPT Image 2.6 Sunburst', '侧重细节和编辑精度，适合复杂排版、材质表现和需要保留原图细节的修改。'],
  ],
  ['wan2.7-image', ['万相 2.7', '适合快速试做场景图和宣传图。提供参考图，指定要保留的角色特征和文字。']],
  [
    'wan2.7-image-pro',
    ['万相 2.7 Pro', '适合对品牌色、文字和主体一致性有要求的商品图，可结合多张参考图调整细节。'],
  ],
  [
    'qwen-image-3.0-pro',
    ['千问 Image 3.0 Pro', '擅长复杂版面、小字和多语言文字，适合海报和信息图。生成后请逐字校对。'],
  ],
  ['MiniMax-H3-Image', ['MiniMax H3 Image', '标准版可从文字或参考图生成完整画面，适合制作分镜和视频首帧。']],
  [
    'MiniMax-H3-Image-Highspeed',
    ['MiniMax H3 Image Highspeed', '高速版可用来试构图、配色和参考图改动，确定方向后再细化画面。'],
  ],

  ['MiniMax-H3', ['MiniMax H3 标准版', '适合直接制作高分辨率短片。可选 2K 出片，或先生成 768P 预览。']],
  ['MiniMax-H3-Highspeed', ['MiniMax H3 高速版', '用于快速试拍短镜头。可先用 480P 检查运动方向和镜头节奏。']],
  ['MiniMax-H3-Lite', ['MiniMax H3 轻量版', '适合把分镜草图做成动态预览。可上传首帧，集中描述一个动作。']],
  [
    'MiniMax-H3-Max',
    ['MiniMax H3 Max', '可用来设计多段动作或镜头变化。按时间顺序描述主体运动、运镜和声音，最短 5 秒。'],
  ],
  ['happywan', ['HappyWan', '适合较长的连续镜头，可安排多段动作。上传首帧时，画幅跟随图片。']],
  ['wan3.0-video', ['Wan 3.0', '适合短片和产品演示。工作台关闭自动扩写，建议明确写出动作、镜头和声音。']],
  [promptModel, ['H3 提示词优化', '根据画面描述和可选首帧补充镜头、动作与声音提示词。预览后可手动应用。']],
  [upscaleModel, ['H3 视频再生成', '用近 7 天内的标准版 H3 768P 成片生成 2K 视频。需原账号开通权限。']],

  [
    localSpeech.id,
    ['ZipVoice · 本机声音克隆', '用你提供的录音和对应原文朗读中英文台词。录音和文字均在本机处理。'],
  ],
  [
    'speech-2.8-turbo',
    ['MiniMax Speech 2.8 Turbo', '适合快速试听文案和节奏。用逗号和句号安排停顿，再调整音色。'],
  ],
  ['speech-2.8-hd', ['MiniMax Speech 2.8 HD', '高清配音版，适合旁白和解说成稿。可对照画面检查语气和停顿。']],
  [
    'stepaudio-2.5-tts',
    ['StepAudio 2.5 文字配音', '把台词读成配音。可选温柔男声、清隽女声或播音风格，适合口播和对话台词。'],
  ],
  [
    'qwen-audio-3.0-tts-plus',
    ['千问 Audio 3.0 文字配音', '适合中英文口播。龙安灵心偏温暖，龙安鲁风偏明快，可按台词语气选择。'],
  ],
  [
    'stepaudio-2.5-asr',
    ['StepAudio 2.5 语音识别', '把中英文访谈或口述录音转成文字底稿，适合整理笔记和制作字幕。'],
  ],
  [
    'qwen-audio-3.0-asr-flash',
    [
      '千问 Audio 3.0 Flash 语音识别',
      '可转写多种语言和中文方言，适合带口音的短录音。建议使用 5 分钟以内的音频。',
    ],
  ],
  [
    'stepaudio-2.5-chat',
    ['StepAudio 2.5 音频问答', '根据上传的录音回答具体问题，可让模型概括内容、提取要点或整理待办。'],
  ],
  [
    'stepaudio-2.5-realtime',
    ['StepAudio 2.5 实时对话', '适合语音问答和连续追问。每轮结束后播放回答，同时显示回复文字。'],
  ],
  [
    'qwen-audio-3.0-realtime-plus',
    ['千问 Audio 3.0 实时对话', '适合口头交流和对话练习。可在同一会话中接着上轮回答继续提问。'],
  ],
]);

export function modelGuide(id, context = 'image') {
  if (!id) return null;
  const video = videoProfile(id);
  const audio = audioProfile(id);
  const [name, summary] = guides.get(id) || [
    id,
    context === 'video'
      ? '使用网关默认参数文生视频。请在提示词中写明主体、动作和镜头变化。'
      : '网关提供的图片生成模型。参考图和局部修改能力取决于当前渠道。',
  ];
  let specs = '';
  if (id === localSpeech.id) specs = '本机合成 · 24 kHz WAV · 不消耗网关额度';
  else if (video)
    specs = [
      video.minDuration + '–' + video.maxDuration + ' 秒',
      video.resolutions.join(' / '),
      '可选声音',
    ].join(' · ');
  else if (id === promptModel) specs = '4–15 秒 · 仅返回文字 · 单独计费';
  else if (id === upscaleModel) specs = '保留原片 · 单独计费';
  else if (audio?.mode === 'speech') specs = '最多 1000 字 · 可试听和下载';
  else if (audio?.mode === 'transcribe') specs = 'WAV / MP3 · 可导出 TXT 和 SRT';
  else if (audio?.mode === 'chat') specs = '单段录音 · 文字回复';
  else if (audio?.mode === 'realtime')
    specs = '输入 ' + audio.sampleRate / 1000 + ' kHz · 播放 24 kHz · 支持多轮';
  else if (context === 'editor') specs = '仅覆盖选区 · 需网关支持蒙版';
  else if (h3Images.includes(id)) specs = '自动尺寸 1K · 一次返回整图';
  else if (context === 'image' && guides.has(id)) specs = '文生图 · 参考图编辑需渠道支持';
  if (context === 'portrait') specs = '沿用图片生成页的选择 · 模型换底后在本地导出 PNG';
  return { name, summary, specs };
}
