'use strict';

const PROVIDERS = ['llm', 'tts', 'asr'];
const MAX_REQUEST = 24 * 1024 * 1024;
const MAX_RESPONSE = 48 * 1024 * 1024;

// This transport exists for provider servers that don't enable browser CORS.
// Renderer IPC is checked in main.cjs. The destination is checked again here.
async function providerRequest(request, settings) {
  if (!request || !PROVIDERS.includes(request.provider)) throw Error('Provider 无效');
  const configured = settings[request.provider]?.endpoint;
  if (!configured || new URL(configured).href !== new URL(request.url).href) throw Error('请先保存此 Provider 的完整接口地址');
  const target = new URL(configured);
  if (!['https:', 'http:'].includes(target.protocol) || target.username || target.password || target.hash) throw Error('仅支持 HTTP(S) Provider 地址');
  const headers = new Headers();
  for (const [key, value] of Object.entries(request.headers || {})) {
    if (!['authorization', 'content-type', 'accept', 'model'].includes(key.toLowerCase()) || typeof value !== 'string' || value.length > 16_384) throw Error('Provider 请求头无效');
    headers.set(key, value);
  }

  let body;
  if (request.form && request.provider === 'asr' && request.body === undefined) {
    const { file, fields = {} } = request.form;
    if (!(file?.data instanceof ArrayBuffer) || file.data.byteLength > MAX_REQUEST) throw Error('录音大小超出限制');
    if (![file.field, file.name, file.type].every(value => typeof value === 'string' && value.length > 0 && value.length <= 200)) throw Error('录音信息无效');
    body = new FormData();
    for (const [key, value] of Object.entries(fields)) {
      if (typeof value !== 'string' || value.length > 16_384 || key.length > 200) throw Error('录音表单无效');
      body.append(key, value);
    }
    body.append(file.field, new Blob([file.data], { type: file.type }), file.name);
    headers.delete('content-type'); // fetch creates a multipart boundary
  } else {
    if (typeof request.body !== 'string' || Buffer.byteLength(request.body) > MAX_REQUEST) throw Error('Provider 请求正文无效');
    body = request.body;
  }

  const res = await fetch(target, { method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(120_000) });
  const chunks = [];
  let bytes = 0;
  if (res.body) {
    for await (const chunk of res.body) {
      bytes += chunk.byteLength;
      if (bytes > MAX_RESPONSE) throw Error('Provider 响应过大');
      chunks.push(chunk);
    }
  }
  const result = Buffer.concat(chunks, bytes);
  return { status: res.status, contentType: res.headers.get('content-type') || '', data: result.buffer.slice(result.byteOffset, result.byteOffset + result.byteLength) };
}
module.exports = { providerRequest };
