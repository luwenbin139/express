function safeDiagnostic(value, apiKey) {
  return (apiKey ? String(value || '').replaceAll(apiKey, '[已隐藏]') : String(value || ''))
    .replace(/Bearer\s+[^\s,"'<>]+/gi, 'Bearer [已隐藏]')
    .replace(/data:image\/[^\s,"'<>]+/gi, '[参考图已隐藏]')
    .replace(/<[^>]*>/g, ' ').replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, 1000);
}

async function readErrorBody(response) {
  // Error pages can be large or leave the connection open. Keep diagnostics bounded.
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks = [];
  let bytes = 0;
  const timeout = setTimeout(() => { void reader.cancel().catch(() => {}); }, 3000);
  try {
    while (bytes < 16384) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value.subarray(0, 16384 - bytes);
      chunks.push(chunk);
      bytes += chunk.length;
    }
  } catch { /* Keep any diagnostics received before the error response disconnected. */ }
  finally {
    clearTimeout(timeout);
    try { await reader.cancel(); } catch { /* The stream may have already failed. */ }
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

module.exports = { readErrorBody, safeDiagnostic };
