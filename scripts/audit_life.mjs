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
const profile = await fs.mkdtemp(path.join(temp, 'audit-life-'))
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
    '--ignore-gpu-blocklist', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--window-size=860,620',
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
  await call('Emulation.setDeviceMetricsOverride', { width: 860, height: 620, deviceScaleFactor: 1.5, mobile: false })
  for (let i = 0; i < 120; i++) {
    const r = await js('Boolean(window.petAudit && petAudit.character)')
    if (r.result?.value) break
    await delay(150)
  }
  await raf(25)
  // 1. Grab directly out of idle-sitting (verify full body height, clean dangling legs, AND downward-drooping whale tail!)
  await js('petAudit.setPose("idle-sitting")')
  await raf(22)
  await js('petAudit.setGrabbed(true)')
  await raf(24)
  await cap('41_grab_from_sitting.png')
  // 2. Drag RIGHT fast -> verify drooping whale tail visibly swings!
  for (let k = 0; k < 14; k++) {
    await js('petAudit.stage.setDragVelocity(4.2, 0)')
    await raf(2)
  }
  await cap('42_grab_drag_swing_right.png')
  // 3. Drag LEFT fast -> verify drooping whale tail swings the opposite way!
  for (let k = 0; k < 14; k++) {
    await js('petAudit.stage.setDragVelocity(-4.2, 0)')
    await raf(2)
  }
  await cap('43_grab_drag_swing_left.png')
  // 4. Verify trimmed idle-sway loops ONLY hands-behind-back swaying!
  await js('petAudit.setGrabbed(false); petAudit.setPose("idle-sway")')
  await raf(45)
  await cap('44_idle_sway_hands_behind.png')
} finally {
  ws?.close()
  browser?.kill()
  await dev.close()
  await fs.rm(profile, { recursive: true, force: true }).catch(() => {})
}
