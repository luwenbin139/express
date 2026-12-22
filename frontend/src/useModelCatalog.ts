import { useEffect, useState } from 'react';

import { h3Images } from '../../media-models.mjs';

export function useModelCatalog(type: 'image' | 'video' | 'video-tools' | 'audio', mask = false) {
  const [catalog, setCatalog] = useState<string[] | null>(null);
  const models = catalog || [];
  const [model, setModel] = useState('');
  const [maxReferenceImages, setMaxReferenceImages] = useState(4);
  const [modelError, setModelError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setCatalog(null);
    setModelError('');
    async function load() {
      const response = await fetch(`/api/models?type=${type}`, { signal: controller.signal, cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || `获取可用模型失败：HTTP ${response.status}`);
      if (!Array.isArray(data?.models) || (!data.models.length && type !== 'video-tools') ||
          !data.models.every((id: unknown) => typeof id === 'string' && id.trim())) {
        throw new Error(data?.message || '服务端未返回可用模型');
      }
      if (controller.signal.aborted) return;
      const list: string[] = mask ? data.models.filter((id: string) => !h3Images.includes(id)) : data.models;
      if (mask && !list.length) throw new Error('当前模型不支持局部蒙版，请在图片生成页使用参考图编辑');
      setCatalog(list);
      setModel(current => list.includes(current) ? current : list.includes(data.defaultModel) ? data.defaultModel : list[0] || '');
      if (Number.isInteger(data.maxReferenceImages)) setMaxReferenceImages(data.maxReferenceImages);
    }
    load().catch(error => {
      if (!controller.signal.aborted) setModelError(error instanceof Error ? error.message : '无法获取模型列表');
    });
    return () => controller.abort();
  }, [type, attempt, mask]);

  const status = modelError ? 'error' : catalog ? 'ready' : 'loading';
  return { models, model, setModel, maxReferenceImages, modelError, status, reloadModels: () => setAttempt(n => n + 1) };
}
