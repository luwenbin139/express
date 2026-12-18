// @ts-check
// 所有图片页面只消费本地服务统一后的 SSE，不各自猜测上游接口格式。
export class ImageStreamError extends Error {
  /** @param {{ message?: string, detail?: string, requestId?: string, retryable?: boolean }} data */
  constructor(data) {
    super(data.message || '图片生成失败');
    this.detail = data.detail;
    this.requestId = data.requestId;
    this.retryable = data.retryable === true;
  }
}

/** @param {unknown} error @param {string} fallback */
export function imageErrorMessage(error, fallback) {
  if (!(error instanceof ImageStreamError)) return error instanceof Error ? error.message : fallback;
  return [error.message, error.detail, error.requestId && `请求 ID：${error.requestId}`].filter(Boolean).join(' ');
}

/** @param {string} block */
function parseEvent(block) {
  const lines = block.split(/\r?\n/);
  const event = lines.find(line => line.startsWith('event:'))?.slice(6).trim();
  const raw = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
  if (!event || !raw) return;
  try {
    const data = JSON.parse(raw);
    if (data && typeof data === 'object') return { event, data };
  } catch {
    if (event === 'error') throw new ImageStreamError({ message: raw });
  }
}

/**
 * @param {Response} response
 * @param {{signal?: AbortSignal, onStatus?: (text: string) => void, onHeartbeat?: () => void,
 *          onPartial?: (image: string) => void}} options
 * @returns {Promise<string>}
 */
export async function readImageStream(response, { signal, onStatus, onHeartbeat, onPartial } = {}) {
  signal?.throwIfAborted();
  if (!response.headers.get('content-type')?.includes('text/event-stream')) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.message || `未收到图片流（HTTP ${response.status}）`);
  }
  if (!response.body) throw new Error('服务未返回图片流');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let result = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      buffer += decoder.decode(value, { stream: !done });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = done ? '' : blocks.pop() ?? '';
      for (const block of blocks) {
        const message = parseEvent(block);
        if (!message) continue;
        const { event, data } = message;
        if (event === 'error') throw new ImageStreamError(data);
        if (event === 'heartbeat' && onHeartbeat) onHeartbeat();
        else if ((event === 'status' || event === 'heartbeat') && data.message) onStatus?.(data.message);
        if (typeof data.image !== 'string' || !data.image) continue;
        const image = /^(data:image\/|https?:|blob:)/.test(data.image) ? data.image : `data:image/png;base64,${data.image}`;
        if (event === 'partial_image') onPartial?.(image);
        if (event === 'final_image' || event === 'done') result = image;
      }
      if (done) break;
    }
  } finally {
    reader.releaseLock();
  }
  if (!response.ok || !result) throw new Error('图片服务未返回最终图片');
  return result;
}
