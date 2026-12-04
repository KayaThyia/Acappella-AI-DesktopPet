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
const profile = await fs.mkdtemp(path.join(temp, 'audit-fs-'))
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
  await raf(20)

  // 1. Default full-screen bottom-right dock with speech bubble anchored cleanly above head
  await js('petAudit.sayBubble("全屏透明画布已经展开啦！现在怎么跳舞都不会裁切出框。")')
  await raf(10)
  await cap('44_fs_dock_stand.png')
  await js('petAudit.clearBubble()')

  // 2. Test all 3 new Bandai mocap dances + original bandai-dance at full-screen bottom-right
  const dances = [
    ['bandai-dance-idol', '45_fs_dance_idol.png'],
    ['bandai-dance-stage', '46_fs_dance_stage.png'],
    ['bandai-dance-gentle', '47_fs_dance_gentle.png'],
  ]
  for (const [clip, file] of dances) {
    await js(`petAudit.playReaction(${JSON.stringify(clip)})`)
    await delay(1200)
    await raf(18)
    await cap(file)
  }

  // 3. Full-screen Fisheye circular peephole centered right over her at bottom-right!
  await js('petAudit.setPose("idle-maid")')
  await raf(12)
  await js('petAudit.stage.fisheye(6000, "left", 1)')
  await delay(1500)
  await raf(12)
  await cap('48_fs_fisheye_dock.png')

  // 4. Move character to far-left side of full-screen desktop + verify bubble & hitTest
  await js('petAudit.stage.lens.reset()')
  await raf(8)
  await js('petAudit.setPetPosition(280, 900); petAudit.sayBubble("我散步到屏幕左边来啦！")')
  await raf(12)
  const hitRes = await js(`(() => {
    const emptyHit = petAudit.stage.hitTest(1350, 450)
    const bodyHit = petAudit.stage.hitTest(280, 680)
    return { emptyHit, bodyHit }
  })()`)
  console.log('HIT_TEST_CHECK:', JSON.stringify(hitRes.result?.value))
  await cap('49_fs_left_moved.png')
} finally {
  try { ws?.close() } catch {}
  try { browser?.kill() } catch {}
  await dev.close()
  await fs.rm(profile, { recursive: true, force: true }).catch(() => {})
}
