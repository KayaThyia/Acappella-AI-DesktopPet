'use strict';

const { app, BrowserWindow, Tray, Menu, nativeImage, screen, globalShortcut, ipcMain, protocol, desktopCapturer, dialog, session, safeStorage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { createBridge, STATES, fileNameOK } = require('./bridge.cjs');
const { createSceneWatcher } = require('./scene-watcher.cjs');
const { createActiveWindowReader } = require('./active-window.cjs');
const library = require('./library.cjs');
const { providerRequest } = require('./provider-transport.cjs');

if (process.env.PET_USER_DATA) {
  const data = path.resolve(process.env.PET_USER_DATA);
  fs.mkdirSync(data, { recursive: true });
  app.setPath('userData', data);
}
protocol.registerSchemesAsPrivileged([{ scheme: 'pet', privileges: { secure: true, standard: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);
const devAddress = process.env.PET_DEV_URL || process.env.VITE_DEV_SERVER_URL;
const dev = devAddress ? new URL(devAddress) : null;
if (dev && (dev.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(dev.hostname))) throw Error('开发服务必须位于本机回环地址');
const pageURL = dev?.href || 'pet://app/index.html';

let win, tray, menu, bridge, activePort, drag = false, settings = {}, settingsWrite = Promise.resolve();
let ignoreMouse = false;
let renderPaused = false;
let cachedWinBounds = { x: 0, y: 0, width: 1280, height: 720 };
let status = { state: 'idle', character: null, ready: false, speaking: false };
let storyboardSeq = 0;
const pendingStoryboards = new Map();
const notices = new Set();
const watchers = [];
const timers = new Map();
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

function liveWindow() { return win && !win.isDestroyed() && !win.webContents.isDestroyed(); }
function trustedPage(url) {
  try {
    const u = new URL(url);
    if (dev) return u.origin === dev.origin && [dev.pathname, '/index.html'].includes(u.pathname);
    return u.protocol === 'pet:' && u.host === 'app' && ['/', '/index.html'].includes(u.pathname);
  } catch { return false; }
}
function trustedIPC(event) {
  return liveWindow() && event.sender === win.webContents &&
    event.senderFrame === win.webContents.mainFrame && trustedPage(event.senderFrame.url);
}
function send(channel, data) {
  if (liveWindow() && trustedPage(win.webContents.getURL())) win.webContents.send(channel, data);
}
function action(type, fields) { send('pet:action', { type, ...fields }); }
function notice(text) {
  console.warn(text);
  if (status.ready) action('notice', { text });
  else notices.add(text);
}

function nativeIgnore(ignore) {
  if (!liveWindow() || ignore === ignoreMouse) return;
  win.setIgnoreMouseEvents(ignore, ignore ? { forward: true } : undefined);
  ignoreMouse = ignore;
}
function showInput(type) {
  nativeIgnore(false);
  if (liveWindow()) {
    win.show();
    win.focus();
    ensureTopMost();
    action(type);
  }
}
function activeWorkArea() {
  return screen.getPrimaryDisplay().workArea;
}
function overlayBounds() {
  const display = screen.getPrimaryDisplay();
  const area = display.workArea;
  // Leave a 1px inset on top/left/right so Windows 10/11 DWM never misclassifies the frameless
  // transparent overlay as a maximized or borderless-fullscreen app and demotes HWND_TOPMOST,
  // while keeping the bottom edge flush on top of the taskbar!
  return {
    x: area.x + 1,
    y: area.y + 1,
    width: Math.max(320, area.width - 2),
    height: Math.max(200, area.height - 1),
  };
}
function ensureTopMost(raise = false) {
  if (!liveWindow()) return;
  win.setAlwaysOnTop(true, 'screen-saver');
  if (process.platform !== 'win32') {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  }
  if (raise) win.moveTop();
}
function fitOverlayWindow() {
  if (!liveWindow()) return;
  const b = overlayBounds();
  win.setBounds(b);
  cachedWinBounds = b;
  ensureTopMost();
}
function getRoamingBounds() {
  const area = activeWorkArea();
  return {
    minX: 0,
    maxX: area.width,
    minY: 0,
    floorY: area.height,
    x: area.x,
    y: area.y,
    width: area.width,
    height: area.height,
    scale: 1,
  };
}

function appIconFile() {
  const candidates = [
    path.join(__dirname, '..', 'public', 'app-icon.png'),
    path.join(__dirname, '..', 'dist', 'app-icon.png'),
  ];
  return candidates.find(p => fs.existsSync(p)) || null;
}

function trayImage() {
  const iconFile = appIconFile();
  if (iconFile) {
    const img = nativeImage.createFromPath(iconFile);
    if (!img.isEmpty()) return img.resize({ width: 32, height: 32, quality: 'best' });
  }
  const size = 32, pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const dx = Math.max(6 - x, x - 25, 0), dy = Math.max(6 - y, y - 25, 0);
    if (dx * dx + dy * dy > 36) continue;
    const body = ((x - 15) / 10) ** 2 + ((y - 18) / 6) ** 2 < 1;
    const tail = (x >= 22 && x <= 28 && y >= 11 && y <= 18 && y >= 35 - x && y <= 40 - x);
    const eye = (x - 10) ** 2 + (y - 17) ** 2 <= 2;
    const light = (body || tail) && !eye;
    const i = (y * size + x) * 4;
    pixels.set(light ? [245, 244, 224, 255] : [136 + x, 63 + y, 15, 255], i);
  }
  return nativeImage.createFromBitmap(pixels, { width: size, height: size, scaleFactor: 1 });
}
async function chooseMotions() {
  const picked = await dialog.showOpenDialog(win, { title: '导入动作到 motions', properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'MMD 动作 / 姿势', extensions: ['vmd', 'vpd'] }] });
  if (picked.canceled) return [];
  const files = [];
  for (const source of picked.filePaths) files.push(await library.importMotion(source));
  return files;
}
async function refreshMenu() {
  const [chars, motions] = await Promise.all([library.listCharacters(), library.listMotions()]);
  const command = (label, type, fields = {}) => ({ label, click: () => action(type, fields) });
  const expressions = [
    ['默认微笑（恢复）', 'neutral'],
    ['虎牙大笑', 'expr_02_fang_laugh'],
    ['猫嘴得意', 'expr_03_cat_smug'],
    ['星星眼期待', 'expr_04_star_eyes'],
    ['鼓嘴生气', 'expr_05_pout'],
    ['委屈巴巴', 'expr_06_teary'],
    ['调皮吐舌', 'expr_07_tongue'],
    ['破防尖叫', 'expr_08_scream'],
    ['思考发呆', 'expr_09_thinking'],
    ['无语半眼', 'expr_10_jidome'],
    ['嫌弃波浪', 'expr_11_disgust'],
    ['尴尬裂开', 'expr_12_awkward'],
  ];
  menu = Menu.buildFromTemplate([
    { label: '视距', submenu: [command('全身站立', 'view', { mode: 'full' }), command('半身盯屏', 'view', { mode: 'half' })] },
    { label: '自由走动', submenu: [
      command('立刻散步去另一边（随机女性动捕）', 'walk-now'),
      { type: 'separator' },
      command('优雅女性漫步（万代动捕）', 'walk-now', { style: 'feminine' }),
      command('开心轻快漫步（万代动捕）', 'walk-now', { style: 'happy' }),
      command('元气俏皮步态（万代动捕）', 'walk-now', { style: 'childish' }),
      command('害羞怯生生走（万代动捕）', 'walk-now', { style: 'shy' }),
      command('背手踢腿悠闲溜达', 'walk-now', { style: 'behind-back' }),
      { type: 'separator' },
      command('切换自主漫步（开 / 关）', 'toggle-roam'),
    ] },
    { label: '站姿与待机', submenu: [
      command('女仆自然待机（默认）', 'pose', { pose: 'idle-maid' }),
      command('二次元少女呼吸待机', 'pose', { pose: 'idle-loop' }),
      command('少女优雅叉腰站姿', 'pose', { pose: 'mv-idle-akimbo' }),
      command('轻柔摇曳少女站姿', 'pose', { pose: 'idle-sway' }),
      command('坐任务栏摸鱼', 'pose', { pose: 'idle-sitting' }),
    ] },
    { label: '动捕舞蹈', submenu: [
      command('优雅旋转舞（MV 同款 · 全身）', 'reaction', { clip: 'mv-spin-dance' }),
      command('轻快动捕舞蹈（万代 · 活力节拍）', 'reaction', { clip: 'bandai-dance' }),
      command('甜美律动舞（万代 · 灵动转身）', 'reaction', { clip: 'bandai-dance-idol' }),
      command('元气舞台舞（万代 · 舒展律动）', 'reaction', { clip: 'bandai-dance-stage' }),
      command('轻盈摇曳舞（万代 · 温柔节拍）', 'reaction', { clip: 'bandai-dance-gentle' }),
    ] },
    { label: '互动与随机动作', submenu: [
      command('轻松伸懒腰', 'reaction', { clip: 'relax' }),
      command('女仆优雅鞠躬（万代动捕）', 'reaction', { clip: 'bandai-bow-feminine' }),
      command('少女温柔挥手（万代动捕）', 'reaction', { clip: 'bandai-bye-feminine' }),
      command('少女双手招手（万代动捕）', 'reaction', { clip: 'bandai-wave-both' }),
      command('女仆优雅指引（万代动捕）', 'reaction', { clip: 'bandai-guide-feminine' }),
      command('少女开心举手（万代动捕）', 'reaction', { clip: 'bandai-raise-hands' }),
      { type: 'separator' },
      command('害羞脸红', 'reaction', { clip: 'blush' }),
      command('犯困打哈欠', 'reaction', { clip: 'sleepy' }),
      command('元气加油欢呼', 'reaction', { clip: 'cheer' }),
      command('左顾右盼', 'reaction', { clip: 'look-around' }),
      command('托腮思考', 'reaction', { clip: 'thinking' }),
      command('拍手庆祝', 'reaction', { clip: 'clapping' }),
      command('开心跳跃', 'reaction', { clip: 'jump' }),
    ] },
    { label: '快捷颜艺', submenu: expressions.map(([label, name]) => command(label, 'expression', { name })) },
    command('贴脸鱼眼特写', 'fisheye'), command('看一眼我的屏幕', 'screen'),
    { label: '角色尺寸', submenu: [
      command('放大（或滚轮向上）', 'scale', { delta: 0.12 }),
      command('缩小（或滚轮向下）', 'scale', { delta: -0.12 }),
      command('恢复默认尺寸 (100%)', 'scale', { delta: 'reset' }),
    ] },
    { label: '动作库', submenu: [...motions.map(file => command(file, 'motion', { file })),
      ...(motions.length ? [{ type: 'separator' }] : []),
      command('停止当前动作', 'stop-motion'),
      { label: '导入 VMD / VPD…', click: () => chooseMotions().catch(error => notice(error.message)) }] },
    { label: '切换角色', submenu: chars.length ? chars.map(c => command(c.name, 'character', { id: c.id })) : [{ label: '未找到角色包', enabled: false }] },
    { type: 'separator' }, { label: '对话输入   Alt+Space', click: () => showInput('quick-input') },
    command('立刻停止当前朗读', 'stop-speech'),
    { label: '打开设置', click: () => showInput('settings') },
    {
      label: '开机自动启动桌宠',
      type: 'checkbox',
      checked: app.getLoginItemSettings().openAtLogin,
      click: item => {
        try {
          app.setLoginItemSettings({
            openAtLogin: item.checked,
            path: process.execPath,
            args: [path.resolve(__dirname, '..')],
          });
        } catch (err) {
          notice('设置开机自启失败：' + (err instanceof Error ? err.message : String(err)));
        }
      },
    },
    command('重置角色位置', 'reset-position'),
    {
      label: '暂停 3D 渲染（游戏 / 极省电模式）',
      type: 'checkbox',
      checked: renderPaused,
      click: item => {
        renderPaused = Boolean(item.checked);
        action('toggle-pause', { paused: renderPaused });
      },
    },
    { type: 'separator' }, { label: '退出', click: () => app.quit() },
  ]);
  if (tray && !tray.isDestroyed()) tray.setContextMenu(menu);
}

function updateLibrary(dir, file) {
  const name = file?.toString() || '';
  const key = dir + '/' + name;
  clearTimeout(timers.get(key));
  timers.set(key, setTimeout(async () => {
    timers.delete(key);
    try {
      await refreshMenu();
      action('library-changed');
      if (status.ready && dir === library.motions && fileNameOK(name) && (await library.listMotions()).includes(name)) {
        action('motion', { file: name });
      }
    } catch (error) { notice('动作或角色库刷新失败：' + error.message); }
  }, 500));
}

async function capturePrimaryScreen(maxWidth = 1280) {
  const display = screen.getPrimaryDisplay();
  const width = Math.min(maxWidth, Math.round(display.size.width * display.scaleFactor));
  const height = Math.round(width * display.size.height / display.size.width);
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height }, fetchWindowIcons: false });
  const primary = sources.find(s => s.display_id === String(display.id)) || (sources.length === 1 && sources[0]);
  if (!primary || primary.thumbnail.isEmpty()) throw Error('无法获取主屏幕，请检查系统录屏权限');
  return 'data:image/jpeg;base64,' + primary.thumbnail.toJPEG(78).toString('base64');
}

async function capturePrimaryThumb() {
  const display = screen.getPrimaryDisplay();
  const width = Math.min(640, Math.round(display.size.width * display.scaleFactor));
  const height = Math.round(width * display.size.height / display.size.width);
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height }, fetchWindowIcons: false });
  const primary = sources.find(s => s.display_id === String(display.id)) || (sources.length === 1 && sources[0]);
  if (!primary || primary.thumbnail.isEmpty()) throw Error('无法获取主屏幕');
  const thumb = primary.thumbnail;
  const grid = thumb.resize({ width: 32, height: 18, quality: 'good' }).toBitmap();
  // Encode JPEG lazily only when scene-watcher actually keeps this frame in its ring buffer!
  let cachedUrl = null;
  const encodeJpeg = () => {
    if (!cachedUrl) cachedUrl = 'data:image/jpeg;base64,' + thumb.toJPEG(74).toString('base64');
    return cachedUrl;
  };
  return { grid, encodeJpeg };
}

function composeStoryboardInRenderer(frames, layout) {
  if (!liveWindow() || !Array.isArray(frames) || frames.length <= 1) {
    return Promise.resolve(frames?.[0] || null);
  }
  return new Promise((resolve, reject) => {
    const id = ++storyboardSeq;
    const timer = setTimeout(() => {
      pendingStoryboards.delete(id);
      resolve(frames[frames.length - 1]);
    }, 3500);
    pendingStoryboards.set(id, {
      resolve: url => { clearTimeout(timer); resolve(url); },
      reject: err => { clearTimeout(timer); reject(err); },
    });
    send('pet:compose-storyboard', { id, frames, layout });
  });
}

const activeWindow = createActiveWindowReader();

const sceneWatcher = createSceneWatcher({
  captureThumb: capturePrimaryThumb,
  onWakeup: info => {
    if (!bridge) return;
    bridge.sendCommand({ action: 'scene-trigger', ...info });
  },
});

async function captureStoryboardPayload() {
  const [sel, windowTitle] = await Promise.all([
    Promise.resolve(sceneWatcher.selectStoryboardFrames()),
    activeWindow.getTitle().catch(() => ''),
  ]);
  if (!sel.frames.length) {
    const single = await capturePrimaryScreen(960);
    return { dataUrl: single, layout: '1x1', frameCount: 1, phase: sel.phase, windowTitle };
  }
  if (sel.frames.length === 1) {
    const single = await capturePrimaryScreen(960).catch(() => sel.frames[0]);
    return { dataUrl: single, layout: '1x1', frameCount: 1, phase: sel.phase, windowTitle };
  }
  const composed = await composeStoryboardInRenderer(sel.frames, sel.layout);
  return { dataUrl: composed || sel.frames[sel.frames.length - 1], layout: sel.layout, frameCount: sel.frames.length, phase: sel.phase, windowTitle };
}

async function captureScreenWithWindowTitle() {
  const [dataUrl, windowTitle] = await Promise.all([
    capturePrimaryScreen(960),
    activeWindow.getTitle().catch(() => ''),
  ]);
  return { dataUrl, windowTitle };
}

async function applyBridge(candidate) {
  const port = candidate?.bridge?.port ?? 19820;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Bridge 端口必须是 1–65535 的整数');
  if (candidate?.bridge?.enabled === false) {
    if (bridge) await bridge.close();
    bridge = undefined; activePort = undefined; return;
  }
  if (bridge && activePort === port) return;
  const next = createBridge({
    port, getStatus: () => ({ ...status, ready: status.ready && !!liveWindow() }),
    dispatch: event => {
      if (!liveWindow()) throw Error('渲染器尚未就绪');
      if (!status.ready && event.type !== 'telemetry') throw Error('渲染器尚未就绪');
      send('pet:event', event);
    },
    hasMotion: async file => (await library.listMotions()).includes(file),
    captureScreen: captureScreenWithWindowTitle,
    captureStoryboard: captureStoryboardPayload,
    onCompanionDone: () => sceneWatcher.markAiFinished(),
    onDisconnect: () => {
      sceneWatcher.configure({ enabled: false });
      if (liveWindow()) {
        try { win.setContentProtection(false); } catch {}
        send('pet:event', { type: 'telemetry', connected: false });
      }
    },
  });
  await next.start();
  const previous = bridge;
  bridge = next; activePort = port;
  if (previous) await previous.close();
}

const ENC_PREFIX = 'enc:v1:';
function canEncrypt() {
  try { return Boolean(safeStorage && safeStorage.isEncryptionAvailable()); } catch { return false; }
}
function encryptSecret(plain) {
  if (typeof plain !== 'string' || !plain || plain.startsWith(ENC_PREFIX)) return plain;
  if (!canEncrypt()) return plain;
  try { return ENC_PREFIX + safeStorage.encryptString(plain).toString('base64'); } catch { return plain; }
}
function decryptSecret(value) {
  if (typeof value !== 'string' || !value.startsWith(ENC_PREFIX)) return value;
  if (!canEncrypt()) return '';
  try { return safeStorage.decryptString(Buffer.from(value.slice(ENC_PREFIX.length), 'base64')); } catch { return ''; }
}
function hasPlaintextSecrets(obj) {
  if (!obj || typeof obj !== 'object') return false;
  const isPlain = v => typeof v === 'string' && v.trim().length > 0 && !v.startsWith(ENC_PREFIX);
  if (isPlain(obj.llm?.key) || isPlain(obj.tts?.key) || isPlain(obj.asr?.key)) return true;
  if (Array.isArray(obj.llmProfiles) && obj.llmProfiles.some(p => isPlain(p?.key))) return true;
  if (Array.isArray(obj.ttsProfiles) && obj.ttsProfiles.some(p => isPlain(p?.key))) return true;
  return false;
}
function transformSettingsSecrets(obj, fn) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  const copy = structuredClone(obj);
  if (copy.llm && typeof copy.llm.key === 'string') copy.llm.key = fn(copy.llm.key);
  if (copy.tts && typeof copy.tts.key === 'string') copy.tts.key = fn(copy.tts.key);
  if (copy.asr && typeof copy.asr.key === 'string') copy.asr.key = fn(copy.asr.key);
  if (Array.isArray(copy.llmProfiles)) {
    copy.llmProfiles = copy.llmProfiles.map(p => (p && typeof p === 'object' && typeof p.key === 'string' ? { ...p, key: fn(p.key) } : p));
  }
  if (Array.isArray(copy.ttsProfiles)) {
    copy.ttsProfiles = copy.ttsProfiles.map(p => (p && typeof p === 'object' && typeof p.key === 'string' ? { ...p, key: fn(p.key) } : p));
  }
  return copy;
}

async function saveSettings(candidate) {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) throw Error('配置必须是 JSON 对象');
  const cleanInMem = transformSettingsSecrets(candidate, decryptSecret);
  const onDisk = transformSettingsSecrets(cleanInMem, encryptSecret);
  const encoded = JSON.stringify(onDisk, null, 2);
  if (Buffer.byteLength(encoded) > 256 * 1024) throw Error('配置文件过大');
  const previous = settings;
  const file = settingsFile(), temp = file + '.' + process.pid + '.tmp';
  await fsp.writeFile(temp, encoded + '\n', { mode: 0o600 });
  try {
    await applyBridge(cleanInMem);
    await fsp.rename(temp, file);
    settings = cleanInMem;
  } catch (error) {
    await fsp.unlink(temp).catch(() => {});
    await applyBridge(previous).catch(() => {});
    throw error;
  }
}

function registerIPC() {
  const handle = (name, fn) => ipcMain.handle('pet:' + name, (evt, ...args) => {
    if (!trustedIPC(evt)) throw Error('不受信任的页面');
    return fn(...args);
  });
  const listen = (name, fn) => ipcMain.on('pet:' + name, (evt, ...args) => { if (trustedIPC(evt)) fn(...args); });
  handle('characters', library.listCharacters);
  handle('motions', library.listMotions);
  handle('read-motion', library.readMotion);
  handle('import-motions', chooseMotions);
  handle('load-settings', () => settings);
  handle('save-settings', value => {
    const write = settingsWrite.then(() => saveSettings(value));
    settingsWrite = write.catch(() => {});
    return write;
  });
  handle('provider', value => providerRequest(value, settings));
  handle('bridge-command', command => {
    if (!bridge || !command || typeof command !== 'object') return { ok: false, sent: 0 };
    const sent = bridge.sendCommand(command);
    return { ok: sent > 0, sent };
  });
  listen('companion-watcher', cfg => {
    if (!cfg || typeof cfg !== 'object') return;
    const enabled = Boolean(cfg.enabled);
    // Exclude pet window & bubble from desktopCapturer while watching a movie so pet never self-triggers cuts!
    if (liveWindow()) {
      try { win.setContentProtection(enabled); } catch {}
    }
    sceneWatcher.configure({
      enabled,
      burstIntervalSec: Number(cfg.burstIntervalSec),
      steadyIntervalSec: Number(cfg.steadyIntervalSec),
    });
  });
  listen('storyboard-reply', payload => {
    if (!payload || typeof payload !== 'object') return;
    const pending = pendingStoryboards.get(payload.id);
    if (!pending) return;
    pendingStoryboards.delete(payload.id);
    pending.resolve(typeof payload.dataUrl === 'string' ? payload.dataUrl : null);
  });
  handle('capture-screen', () => capturePrimaryScreen(1280));
  listen('ignore', value => { if (!drag && typeof value === 'boolean') nativeIgnore(value); });
  listen('drag-start', () => {
    drag = true;
    nativeIgnore(false);
  });
  listen('drag-move', () => {});
  listen('drag-end', () => {
    drag = false;
  });
  handle('get-bounds', () => getRoamingBounds());
  handle('scale-window', () => getRoamingBounds());
  listen('move-window', () => {});
  listen('menu', () => { if (menu) menu.popup({ window: win }); });
  listen('status', value => {
    if (!value || typeof value !== 'object') return;
    if (STATES.includes(value.state)) status.state = value.state;
    if (value.character === null || (typeof value.character === 'string' && value.character.length <= 256)) status.character = value.character;
    if (typeof value.ready === 'boolean') status.ready = value.ready;
    if (typeof value.speaking === 'boolean') {
      status.speaking = value.speaking;
      sceneWatcher.setSpeaking(value.speaking);
    }
    if (status.ready && notices.size) {
      for (const text of notices) action('notice', { text });
      notices.clear();
    }
  });
}

async function start() {
  await Promise.all([fsp.mkdir(library.characters, { recursive: true }), fsp.mkdir(library.motions, { recursive: true })]);
  // Seamless legacy userData migration from deepseek-desktop-pet -> acappella-ai-desktop-pet (zero key/config loss!)
  try {
    const curFile = settingsFile();
    const legacyFile = path.join(app.getPath('appData'), 'deepseek-desktop-pet', 'settings.json');
    if (!fs.existsSync(curFile) && fs.existsSync(legacyFile)) {
      await fsp.mkdir(path.dirname(curFile), { recursive: true });
      await fsp.copyFile(legacyFile, curFile);
    }
  } catch {}
  try {
    const rawSettings = JSON.parse(await fsp.readFile(settingsFile(), 'utf8'));
    if (!rawSettings || typeof rawSettings !== 'object' || Array.isArray(rawSettings)) throw Error('配置格式无效');
    settings = transformSettingsSecrets(rawSettings, decryptSecret);
    // Transparently migrate legacy plaintext API keys on disk to OS-encrypted safeStorage format
    if (hasPlaintextSecrets(rawSettings) && canEncrypt()) {
      const migrated = transformSettingsSecrets(settings, encryptSecret);
      const file = settingsFile(), temp = file + '.' + process.pid + '.mig';
      await fsp.writeFile(temp, JSON.stringify(migrated, null, 2) + '\n', { mode: 0o600 }).catch(() => {});
      await fsp.rename(temp, file).catch(() => {});
    }
  } catch (error) {
    settings = {};
    if (error.code !== 'ENOENT') notice('设置读取失败，本次使用默认设置：' + error.message);
  }
  protocol.handle('pet', req => library.serveApp(req, dev?.origin));
  registerIPC();

  const iconPath = appIconFile();
  win = new BrowserWindow({ ...overlayBounds(), title: '阿卡贝拉 · Acappella', ...(iconPath ? { icon: iconPath } : {}), transparent: true, frame: false,
    backgroundColor: '#00000000', alwaysOnTop: true, resizable: false, movable: false, hasShadow: false, skipTaskbar: true, show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false,
      backgroundThrottling: false, webviewTag: false, webSecurity: true },
  });
  ensureTopMost();
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => { if (!trustedPage(url)) event.preventDefault(); });
  win.webContents.on('will-attach-webview', event => event.preventDefault());
  win.webContents.on('did-start-navigation', (_e, _url, inPlace, mainFrame) => { if (mainFrame && !inPlace) status.ready = false; });
  win.webContents.on('render-process-gone', (_evt, details) => {
    status.ready = false;
    if (details.reason !== 'clean-exit') console.error('渲染进程已退出', details.reason, details.exitCode);
  });
  win.on('blur', () => {
    drag = false;
    // Re-assert HWND_TOPMOST after another desktop window takes focus (does not steal focus).
    ensureTopMost();
  });
  win.once('ready-to-show', () => {
    if (!liveWindow()) return;
    fitOverlayWindow();
    win.showInactive();
    nativeIgnore(true);
    ensureTopMost(true);
  });
  const onDisplayChange = () => fitOverlayWindow();
  screen.on('display-metrics-changed', onDisplayChange);
  screen.on('display-added', onDisplayChange);
  screen.on('display-removed', onDisplayChange);
  // Relaxed 10s non-intrusive topmost guard (blur event already handles immediate re-assertion;
  // avoids triggering Windows DWM z-order flushes every 1.5s!).
  const topMostTimer = setInterval(() => {
    if (!liveWindow() || !win.isVisible() || drag || win.isFocused()) return;
    win.setAlwaysOnTop(true, 'screen-saver');
  }, 10_000);
  // Lightweight 20Hz global cursor feed using cached overlay bounds (0 win.getBounds() calls per tick!).
  let lastCursorX = -99999, lastCursorY = -99999;
  const cursorTimer = setInterval(() => {
    if (!liveWindow() || !status.ready || renderPaused) return;
    const pt = screen.getCursorScreenPoint();
    if (Math.abs(pt.x - lastCursorX) < 4 && Math.abs(pt.y - lastCursorY) < 4) return;
    lastCursorX = pt.x; lastCursorY = pt.y;
    send('pet:cursor', { x: pt.x - cachedWinBounds.x, y: pt.y - cachedWinBounds.y, screen: true });
  }, 50);
  win.on('closed', () => {
    clearInterval(cursorTimer);
    clearInterval(topMostTimer);
    screen.removeListener('display-metrics-changed', onDisplayChange);
    screen.removeListener('display-added', onDisplayChange);
    screen.removeListener('display-removed', onDisplayChange);
    status.ready = false; win = undefined; app.quit();
  });

  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const allowedAudio = permission === 'media' && details.mediaTypes?.includes('audio') && !details.mediaTypes.includes('video');
    callback(!!(liveWindow() && contents === win.webContents && trustedPage(contents.getURL()) && details.isMainFrame && allowedAudio));
  });
  session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) =>
    !!(liveWindow() && contents === win.webContents && trustedPage(contents.getURL()) && permission === 'media' && details.mediaType !== 'video'));

  tray = new Tray(trayImage());
  tray.setToolTip('阿卡贝拉 (Acappella) · 右键菜单');
  tray.on('double-click', () => showInput('quick-input'));
  await refreshMenu();
  for (const dir of [library.characters, library.motions]) {
    try {
      const watcher = fs.watch(dir, { persistent: false }, (_event, file) => updateLibrary(dir, file));
      watcher.on('error', error => notice('文件监视失败：' + error.message));
      watchers.push(watcher);
    } catch (error) { notice('无法监视动作或角色库：' + error.message); }
  }
  try { await applyBridge(settings); } catch (error) { notice('本地 Bridge 启动失败：' + error.message); }
  if (!globalShortcut.register('Alt+Space', () => showInput('quick-input'))) {
    win.webContents.on('before-input-event', (event, key) => {
      if (key.type === 'keyDown' && key.code === 'Space' && key.alt && !key.control && !key.shift && !key.meta && !key.isAutoRepeat) {
        event.preventDefault();
        showInput('quick-input');
      }
    });
    notice('系统已占用 Alt+Space。聚焦桌宠后可使用 Alt+Space，也可从托盘打开输入条');
  }
  await win.loadURL(pageURL);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showInput('quick-input'));
  app.whenReady().then(start).catch(error => { console.error('桌宠启动失败', error); app.exit(1); });
  app.on('will-quit', () => {
    sceneWatcher.dispose();
    activeWindow.dispose();
    globalShortcut.unregisterAll();
    for (const watcher of watchers) watcher.close();
    for (const timer of timers.values()) clearTimeout(timer);
    if (bridge) void bridge.close();
    if (tray && !tray.isDestroyed()) tray.destroy();
  });
}
