'use strict';

const fs = require('node:fs/promises');
const { createReadStream, constants } = require('node:fs');
const { Readable } = require('node:stream');
const path = require('node:path');
const { fileNameOK } = require('./bridge.cjs');
const root = path.resolve(__dirname, '..');
const characters = path.join(root, 'characters');
const motions = path.join(root, 'motions');
const dist = path.join(root, 'dist');
const validPart = part => part.length > 0 && part !== '.' && part !== '..' && !/[\\:*?"<>|\x00-\x1f]/u.test(part) && !/[. ]$/u.test(part);

async function existingFile(base, relative) {
  const parts = relative.split('/');
  if (!parts.every(validPart)) throw Error('无效文件名');
  const [baseReal, fileReal] = await Promise.all([fs.realpath(base), fs.realpath(path.join(base, ...parts))]);
  const local = path.relative(baseReal, fileReal);
  if (path.isAbsolute(local) || local === '..' || local.startsWith('..' + path.sep)) throw Error('文件须位于库目录内');
  const stat = await fs.stat(fileReal);
  if (!stat.isFile()) throw Error('需要普通文件');
  return { fileReal, stat };
}

async function listCharacters() {
  const entries = await fs.readdir(characters, { withFileTypes: true });
  const result = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !validPart(entry.name)) continue;
    try {
      const id = entry.name;
      const json = await existingFile(characters, id + '/character.json');
      if (json.stat.size > 1024 * 1024) continue;
      const manifest = JSON.parse((await fs.readFile(json.fileReal, 'utf8')).replace(/^\uFEFF/u, ''));
      const model = manifest.model;
      if (typeof model !== 'string' || !/\.vrm$/iu.test(model)) continue;
      await existingFile(characters, id + '/' + model);
      const url = 'pet://app/characters/' + [id, ...model.split('/')].map(encodeURIComponent).join('/');
      result.push({ id, name: typeof manifest.name === 'string' ? manifest.name : id, model, manifest, url });
    } catch (error) {
      console.warn('角色包读取失败', entry.name, error.message);
    }
  }
  return result.sort((a, b) => a.id.localeCompare(b.id));
}

async function listMotions() {
  const entries = await fs.readdir(motions, { withFileTypes: true });
  return entries.filter(entry => entry.isFile() && fileNameOK(entry.name)).map(entry => entry.name).sort((a, b) => a.localeCompare(b));
}

async function readMotion(file) {
  if (!fileNameOK(file)) throw Error('需要动作库文件名');
  const { fileReal, stat } = await existingFile(motions, file);
  if (stat.size > 96 * 1024 * 1024) throw Error('单个动作文件超过 96 MiB');
  const data = await fs.readFile(fileReal);
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
}

async function importMotion(file) {
  const name = path.basename(file);
  if (!fileNameOK(name) || !(await fs.stat(file)).isFile()) throw Error('请选择 VMD 或 VPD 动作');
  const source = await fs.realpath(file);
  const directory = await fs.realpath(motions);
  if (path.relative(directory, path.dirname(source)) === '') return path.basename(source);
  const ext = path.extname(name);
  const stem = name.slice(0, -ext.length);
  for (let n = 1; n <= 1000; n++) {
    const dest = n === 1 ? name : stem + ' (' + n + ')' + ext;
    try {
      await fs.copyFile(source, path.join(directory, dest), constants.COPYFILE_EXCL);
      return dest;
    } catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  throw Error('动作库中存在过多同名文件');
}

const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
  '.vrm': 'model/gltf-binary', '.vrma': 'model/gltf-binary', '.wasm': 'application/wasm',
};

async function serveApp(req, devOrigin) {
  const u = new URL(req.url);
  if (u.host !== 'app' || !['GET', 'HEAD'].includes(req.method)) return new Response(null, { status: 403 });
  const origin = req.headers.get('origin');
  if (origin && origin !== 'pet://app' && origin !== devOrigin) return new Response(null, { status: 403 });
  try {
    const relative = decodeURIComponent(u.pathname).slice(1) || 'index.html';
    const fromLibrary = relative.startsWith('characters/');
    const { fileReal, stat } = await existingFile(fromLibrary ? characters : dist, fromLibrary ? relative.slice('characters/'.length) : relative);
    const headers = {
      'Content-Type': mime[path.extname(fileReal).toLowerCase()] || 'application/octet-stream',
      'Content-Length': String(stat.size), 'X-Content-Type-Options': 'nosniff',
    };
    if (origin) headers['Access-Control-Allow-Origin'] = origin;
    // Only the bundled renderer can provide executable resources.
    if (!fromLibrary && path.extname(fileReal) === '.html') {
      headers['Content-Security-Policy'] = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self' data: blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
    }
    if (fromLibrary) headers['Content-Security-Policy'] = "default-src 'none'; sandbox";
    return new Response(req.method === 'HEAD' ? null : Readable.toWeb(createReadStream(fileReal)), { headers });
  } catch { return new Response(null, { status: 404 }); }
}

module.exports = { characters, motions, listCharacters, listMotions, readMotion, importMotion, serveApp, existingFile };
