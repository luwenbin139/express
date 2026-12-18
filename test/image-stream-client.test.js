const { test } = require('node:test');
const assert = require('node:assert/strict');

function response(text, status = 200) {
  const bytes = new TextEncoder().encode(text);
  return new Response(new ReadableStream({
    start(controller) {
      // 同时覆盖跨块 UTF-8、CRLF、多个事件及最后没有空行的情况。
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  }), { status, headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
}

test('one shared stream reader distinguishes previews, heartbeats and final images', async () => {
  const { readImageStream } = await import('../frontend/src/image-stream.mjs');
  const messages = [];
  const stream = response([
    ': heartbeat',
    'event: status\r\ndata: {"message":\r\ndata: "处理中"}',
    'event: heartbeat\r\ndata: {"message":"等待"}',
    'event: partial_image\r\ndata: {"image":"abc"}',
    'event: final_image\r\ndata: {"image":"https://example.com/image.png"}',
    'event: done\r\ndata: {}',
  ].join('\r\n\r\n'));
  const result = await readImageStream(stream, {
    onStatus: text => messages.push(text), onHeartbeat: () => messages.push('heartbeat'),
    onPartial: image => messages.push(image),
  });
  assert.deepEqual(messages, ['处理中', 'heartbeat', 'data:image/png;base64,abc']);
  assert.equal(result, 'https://example.com/image.png');
  assert.equal(stream.body.locked, false);
});

test('SSE errors retain diagnostics even on HTTP errors and terminate the stream', async () => {
  const { readImageStream } = await import('../frontend/src/image-stream.mjs');
  const stream = response('event: error\ndata: {"message":"限流","detail":"请稍等","requestId":"r1","retryable":true}\n\nevent: done\ndata: {"image":"wrong"}', 429);
  await assert.rejects(readImageStream(stream), { message: '限流', detail: '请稍等', requestId: 'r1', retryable: true });
  assert.equal(stream.body.locked, false);
});

test('a preview, a non-streaming response or a cancelled request never means success', async () => {
  const { readImageStream } = await import('../frontend/src/image-stream.mjs');
  await assert.rejects(readImageStream(response('event: partial_image\ndata: {"image":"abc"}')), /最终/);
  await assert.rejects(readImageStream(new Response('not an image')), /图片流/);
  await assert.rejects(readImageStream(Response.json({ message: '无效蒙版' }, {status: 400})), /无效蒙版/);
  const signal = AbortSignal.abort();
  await assert.rejects(readImageStream(response('event: done\ndata: {"image":"abc"}'), { signal }), { name: 'AbortError' });
});
