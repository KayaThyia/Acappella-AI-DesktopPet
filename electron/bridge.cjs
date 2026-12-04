'use strict';

const http = require('node:http');
const { WebSocketServer, WebSocket } = require('ws');

const STATES = ['idle', 'thinking', 'coding', 'success', 'error'];
const AFFECT_SOURCES = ['user', 'reasoning', 'assistant'];
const REACTIONS = [
  'mv-spin-dance', 'bandai-dance', 'bandai-dance-idol', 'bandai-dance-stage', 'bandai-dance-gentle',
  'relax', 'bandai-bow-feminine', 'bandai-bye-feminine', 'bandai-guide-feminine',
  'bandai-wave-both', 'bandai-raise-hands', 'blush', 'sleepy', 'cheer',
  'look-around', 'thinking', 'clapping', 'jump', 'goodbye',
];
const MAX_BYTES = 512 * 1024;
const own = (value, key) => Object.hasOwn(value, key);
const plainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validText = (value, limit) => typeof value === 'string' && value.length <= limit && value.trim().length > 0;
const fileNameOK = name => validText(name, 200) && !/[\\/:*?"<>|\x00-\x1f]/u.test(name) && /\.(vmd|vpd)$/iu.test(name);
const validDuration = value => Number.isInteger(value) && value >= 0 && value <= 600_000;

function validateEvent(value) {
  if (!plainObject(value)) throw Error('需要 JSON 对象');
  const required = (condition, message) => { if (!condition) throw Error(message); };
  const optional = (key, predicate) => !own(value, key) || predicate(value[key]);
  let keys;
  switch (value.type) {
    case 'state':
      required(STATES.includes(value.state), 'state 必须为 idle/thinking/coding/success/error');
      keys = ['state']; break;
    case 'expression':
      required(validText(value.name, 128), '缺少表情名称');
      required(optional('weight', w => Number.isFinite(w) && w >= 0 && w <= 1), 'weight 范围 0–1');
      required(optional('durationMs', validDuration), 'durationMs 超出范围');
      keys = ['name', 'weight', 'durationMs']; break;
    case 'say':
      required(validText(value.text, 4096), 'text 需要 1–4096 个字符');
      required(
        optional('emotion', e => validText(e, 128))
        && optional('speak', e => typeof e === 'boolean')
        && optional('hideBubble', e => typeof e === 'boolean')
        && optional('fast', e => typeof e === 'boolean'),
        'emotion、speak、hideBubble 或 fast 无效',
      );
      keys = ['text', 'emotion', 'speak', 'hideBubble', 'fast']; break;
    case 'fisheye':
      required(optional('durationMs', validDuration), 'durationMs 超出范围');
      required(optional('side', s => s === 'left' || s === 'right'), 'side 需要 left 或 right');
      keys = ['durationMs', 'side']; break;
    case 'motion':
      required(fileNameOK(value.file), 'file 必须是动作库内 .vmd 或 .vpd 文件名');
      keys = ['file']; break;
    case 'reaction':
      required(REACTIONS.includes(value.clip), 'clip 必须是有效的内置动作或舞蹈名称');
      keys = ['clip']; break;
    case 'affect':
      required(validText(value.text, 4096), 'text 需要 1–4096 个字符');
      required(optional('source', s => AFFECT_SOURCES.includes(s)), 'source 需要 user/reasoning/assistant');
      keys = ['text', 'source']; break;
    case 'telemetry':
      required(optional('connected', v => typeof v === 'boolean'), 'connected 需要布尔值');
      required(optional('balance', v => v === null || plainObject(v)), 'balance 需要对象或 null');
      required(optional('usage', v => plainObject(v)), 'usage 需要对象');
      required(optional('config', v => plainObject(v)), 'config 需要对象');
      required(optional('knowledge', v => Array.isArray(v)), 'knowledge 需要数组');
      keys = ['connected', 'balance', 'usage', 'config', 'knowledge']; break;
    default: throw Error('未知事件类型');
  }
  return Object.fromEntries(['type', ...keys].filter(key => own(value, key)).map(key => [key, value[key]]));
}

function createBridge({ port = 19820, getStatus, dispatch, hasMotion, captureScreen, captureStoryboard, onCompanionDone, onDisconnect }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_BYTES, perMessageDeflate: false });
  const hostAllowed = req => ['127.0.0.1:' + port, 'localhost:' + port].includes(req.headers.host);
  const allowed = req => hostAllowed(req) && req.headers.origin === undefined;
  const reply = (res, code, body) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(JSON.stringify(body));
  };
  async function handleEvent(data) {
    let event;
    try {
      event = validateEvent(JSON.parse(data));
    } catch (error) {
      return { code: 400, body: { ok: false, error: error.message } };
    }
    if (!getStatus().ready && event.type !== 'telemetry') return { code: 503, body: { ok: false, error: '角色尚未就绪' } };
    if (event.type === 'motion' && hasMotion && !await hasMotion(event.file)) {
      return { code: 404, body: { ok: false, error: '动作库中没有此文件' } };
    }
    await dispatch(event);
    return { code: 200, body: { ok: true, type: event.type } };
  }

  const server = http.createServer({ headersTimeout: 5000, requestTimeout: 10000, keepAliveTimeout: 2000 }, async (req, res) => {
    if (!allowed(req)) return reply(res, 403, { ok: false, error: '只接受本机插件客户端' });
    if (req.method === 'GET' && req.url === '/api/health') return reply(res, 200, { ok: true, protocolVersion: 1, ...getStatus() });
    if (req.method === 'GET' && req.url === '/api/capture') {
      if (!captureScreen) return reply(res, 501, { ok: false, error: '截屏不可用' });
      try {
        const resCap = await captureScreen();
        if (typeof resCap === 'string') return reply(res, 200, { ok: true, dataUrl: resCap });
        return reply(res, 200, { ok: true, ...resCap });
      } catch (error) {
        return reply(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (req.method === 'GET' && req.url === '/api/storyboard') {
      if (!captureStoryboard) return reply(res, 501, { ok: false, error: '连环画截屏不可用' });
      try {
        const result = await captureStoryboard();
        return reply(res, 200, { ok: true, ...result });
      } catch (error) {
        return reply(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (req.method === 'POST' && req.url === '/api/companion-done') {
      if (onCompanionDone) onCompanionDone();
      return reply(res, 200, { ok: true });
    }
    if (req.method !== 'POST' || req.url !== '/api/event') return reply(res, 404, { ok: false, error: '未知接口' });
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return reply(res, 415, { ok: false, error: '需要 application/json' });
    }
    try {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > MAX_BYTES) return reply(res, 413, { ok: false, error: '事件超过 32 KiB' });
        chunks.push(chunk);
      }
      const { code, body } = await handleEvent(Buffer.concat(chunks).toString('utf8'));
      reply(res, code, body);
    } catch {
      if (!res.destroyed && !res.headersSent) reply(res, 503, { ok: false, error: '事件未能递交' });
    }
  });
  server.on('upgrade', (req, socket, head) => {
    if (!allowed(req) || !['/', '/api/event'].includes(req.url)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws));
  });
  wss.on('connection', ws => {
    // Preserve message order even when validating a motion requires disk I/O.
    let queue = Promise.resolve();
    ws.on('error', () => {});
    ws.on('close', () => {
      if (wss.clients.size === 0 && onDisconnect) onDisconnect();
    });
    ws.on('message', (raw, binary) => {
      queue = queue.then(async () => {
        if (ws.readyState !== WebSocket.OPEN) return;
        const result = binary ? { code: 400, body: { ok: false, error: '需要 UTF-8 JSON 文本帧' } } : await handleEvent(raw.toString('utf8'));
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ ...result.body, status: result.code }));
      }).catch(() => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ ok: false, status: 503 })); });
    });
  });
  return {
    sendCommand(command) {
      const payload = JSON.stringify({ __bridgeCommand: true, ...command });
      let sent = 0;
      for (const ws of wss.clients) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(payload);
          sent += 1;
        }
      }
      return sent;
    },
    clientCount() {
      let n = 0;
      for (const ws of wss.clients) if (ws.readyState === WebSocket.OPEN) n += 1;
      return n;
    },
    async start() {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); });
      });
    },
    async close() {
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      if (server.listening) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    },
  };
}

module.exports = { createBridge, fileNameOK, STATES };
