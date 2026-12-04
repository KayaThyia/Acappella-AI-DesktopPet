import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import path from 'node:path'
import fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import WebSocket from 'ws'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const audit = path.join(root, 'audit')
const temp = path.join(root, '.local')
const chrome = process.env.PET_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
await fs.mkdir(audit, { recursive: true })
const profile = await fs.mkdtemp(path.join(temp, 'audit-ui-'))
const dev = await createServer({ root, server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, logLevel: 'error' })
let browser, ws, id = 0
const pending = new Map()
const call = (method, params = {}) => new Promise((resolve, reject) => {
  const key = ++id
  pending.set(key, { resolve, reject })
  ws.send(JSON.stringify({ id: key, method, params }))
})
const js = expr => call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
const raf = n => js(`new Promise(r=>{let k=${n};function f(){if(--k<=0)r(true);else requestAnimationFrame(f)}requestAnimationFrame(f)})`)
const cap = async name => {
  const { data } = await call('Page.captureScreenshot', { format: 'png', fromSurface: true })
  await fs.writeFile(path.join(audit, name), Buffer.from(data, 'base64'))
  console.log('CAPTURED', name)
}

try {
  await dev.listen()
  const port = dev.httpServer.address().port
  browser = spawn(chrome, [
    '--headless=new', '--disable-gpu-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--window-size=1600,900',
    `http://127.0.0.1:${port}/?audit=1`
  ], { stdio: ['ignore', 'ignore', 'pipe'] })
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = ''
    const timer = setTimeout(() => reject(Error('timeout')), 30000)
    browser.stderr.on('data', chunk => {
      buf += chunk.toString()
      const m = buf.match(/ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[^\s]+/)
      if (m) { clearTimeout(timer); resolve(m[0]) }
    })
  })
  const pages = await (await fetch(wsUrl.replace('ws://', 'http://').replace(/\/devtools\/.*/, '/json'))).json()
  const target = pages.find(p => p.type === 'page')
  ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise(r => ws.once('open', r))
  ws.on('message', raw => {
    const m = JSON.parse(raw.toString())
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id)
      if (m.error) p.reject(Error(m.error.message)); else p.resolve(m.result)
    }
  })
  await call('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false })
  for (let i = 0; i < 120; i++) {
    const r = await js('Boolean(window.petAudit && petAudit.character)')
    if (r.result?.value) break
    await delay(150)
  }
  await raf(18)

  // 1. Floating tools capsule (with live DSH HUD badge!) + Quick chat dock + Speech bubble
  await js(`petAudit.handle({
    type: 'telemetry',
    connected: true,
    balance: { status: 'ready', currency: 'CNY', total: 18.42, normal: 15.00, bonus: 3.42 },
    usage: {
      date: '2026-12-03',
      normal: { input: 24800, output: 3600, cache: 16200, steps: 9 },
      petTools: { input: 680, output: 140, cache: 200, calls: 4, byTool: { pet_say: 3, pet_react: 1 } },
      chitchat: { input: 420, output: 95, count: 2, todayCount: 2 }
    },
    config: {
      allowSay: true, allowEmote: true, allowReact: true, allowFisheye: true,
      enableAffect: true, enableAutoState: true, forcePetVoiceReply: true,
      greetWithTts: true, lowBalanceThreshold: 5, chitchatMode: 'text',
      chitchatIntervalMin: 30, chitchatDailyLimit: 10
    }
  }); petAudit.showTools(); petAudit.showQuick(); petAudit.sayBubble("连上 DSH 后，余额和分账消耗直接就能在旁边看到啦！")`)
  await raf(12)
  await cap('50_ui_tools_and_quick.png')

  // 2. Settings Modal - Tab 4: DSH 联动 (verify full KPI + switches + 3-tier chitchat!)
  await js('petAudit.openSettings(); document.querySelector(".tab[data-tab=dev]").click()')
  await raf(10)
  await cap('54_ui_settings_dsh.png')
} finally {
  try { ws?.close() } catch {}
  try { browser?.kill() } catch {}
  await dev.close()
  await fs.rm(profile, { recursive: true, force: true }).catch(() => {})
}
