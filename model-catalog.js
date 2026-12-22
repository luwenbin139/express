const { videoProfile, defaultVideoModel } = require('./video-models.mjs');

const { h3Images, videoTools, audioProfiles } = require('./media-models.mjs');

const DEFAULT_BASE_URL = 'https://wasai.soyoung.com';
const DEFAULT_IMAGE_MODEL = process.env.OPENAI_IMAGE_MODEL || 'gpt-image-2.6-flare';
const IMAGE_MODEL = /^(gpt-image-\d|dall-e-|qwen-image|wan\d[\d.]*-image|flux|stable-diffusion|sd-|imagen|seedream|kolors|hidream|midjourney)/i;

function normalizeBaseUrl(baseUrl) {
  return baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '');
}

function resolveModelProvider() {
  const backup = process.env.OPENAI_PROVIDER?.trim().toLowerCase() === 'backup';
  const prefix = backup ? 'OPENAI_BACKUP' : 'OPENAI';
  const baseUrl = process.env[`${prefix}_BASE_URL`] || DEFAULT_BASE_URL;
  const missingKeyEnv = `${prefix}_API_KEY`;
  return {
    id: backup ? 'backup' : 'primary',
    baseUrl: normalizeBaseUrl(baseUrl),
    apiKey: process.env[missingKeyEnv] || '',
    missingKeyEnv,
  };
}

function videoProviderSnapshot(resolveProvider = resolveModelProvider) {
  const provider = resolveProvider();
  if (!provider.apiKey) throw Object.assign(new Error('服务端尚未配置视频服务 API Key'), { status: 503 });
  return { ...provider, baseUrl: normalizeBaseUrl(provider.baseUrl) };
}

async function fetchModelList(provider, fetchUpstream) {
  let response;
  try {
    response = await fetchUpstream(`${provider.baseUrl}/v1/models`, {
      headers: { Authorization: `Bearer ${provider.apiKey}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    throw new Error('无法连接上游模型列表，请检查服务地址或网络');
  }
  if (!response.ok) throw new Error(`获取上游模型列表失败：HTTP ${response.status}`);
  let payload;
  try { payload = await response.json(); } catch { throw new Error('上游模型列表不是有效的 JSON'); }
  if (!Array.isArray(payload?.data)) throw new Error('上游模型列表格式不正确');
  return payload.data.filter(item => typeof item?.id === 'string' && item.id.trim());
}

function selectVideoModels(items) {
  // Wasai labels some video, image and audio models alike as "openai".
  // Other providers may explicitly advertise their Videos API instead.
  return items.filter(({ id, supported_endpoint_types: endpoints }) =>
    !videoTools.includes(id) && (videoProfile(id) || (Array.isArray(endpoints) &&
      endpoints.some(type => type === 'video-generation' || type === '/v1/videos')))
  ).map(item => item.id);
}

function selectImageModels(items) {
  // 只有网关完全不提供能力声明时，才允许通过模型名称识别图片模型。
  const declaresCapability = items.some(item => Array.isArray(item.supported_endpoint_types));
  const matches = declaresCapability
    ? item => Array.isArray(item.supported_endpoint_types) && item.supported_endpoint_types.includes('image-generation')
    : item => IMAGE_MODEL.test(item.id.trim());
  const models = items.filter(item => h3Images.includes(item.id) || matches(item)).map(item => item.id.trim());
  if (!models.length) throw new Error(declaresCapability
    ? '上游未返回声明支持图像生成的图片模型'
    : '上游模型列表中未找到可识别的图片模型');
  return models;
}

async function getModelCatalog(type, { provider, resolveProvider, fetchUpstream = fetch } = {}) {
  if (!['image','video','video-tools','audio'].includes(type)) {
    throw Object.assign(new Error('请指定一个模型类型 type，支持 image、video、video-tools 或 audio'), { status: 400 });
  }
  // 提交时复用生成请求的配置，避免校验和生成使用不同的网关。
  provider ??= type.startsWith('video') ? videoProviderSnapshot(resolveProvider) : resolveModelProvider();
  if (!provider.apiKey) throw new Error(`服务端缺少 ${provider.missingKeyEnv} 环境变量`);

  const items = await fetchModelList(provider, fetchUpstream);
  const visible = new Set(items.map(item => item.id));
  const ids = type === 'audio' ? audioProfiles.map(p => p.id).filter(id => visible.has(id))
    : type === 'video-tools' ? videoTools.filter(id => visible.has(id))
    : type === 'video' ? selectVideoModels(items) : selectImageModels(items);
  const models = [...new Set(ids)];
  const preferred = type === 'video' ? defaultVideoModel : DEFAULT_IMAGE_MODEL;
  const defaultModel = models.includes(preferred) ? preferred : models[0] || '';
  return { models, defaultModel, source: 'upstream' };
}

module.exports = { getModelCatalog, resolveModelProvider, videoProviderSnapshot, DEFAULT_IMAGE_MODEL };
