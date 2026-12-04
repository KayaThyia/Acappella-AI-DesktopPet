// Run the real renderer in an isolated local Chrome profile and take compositor screenshots.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import path from 'node:path'
import fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import WebSocket from 'ws'
import assert from 'node:assert/strict'

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')
const audit=path.join(root,'audit')
const temp=path.join(root,'.local')
const model=path.join(root,'characters/deepseek-maid/DeepSeek_Maid_v1.0.vrm')
const motion=process.env.PET_VMD || path.join(root,'../DeepSeek_VRM_精修工程/mmd_facial_test/wavefile_v2.vmd')
const chrome=process.env.PET_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
await fs.mkdir(audit,{recursive:true})
await fs.mkdir(temp,{recursive:true})
const profile=await fs.mkdtemp(path.join(temp,'audit-chrome-'))
const dev=await createServer({root,server:{host:'127.0.0.1',port:0,hmr:false,watch:null},logLevel:'error'})
let browser,ws,id=0
const fatal=[], pending=new Map()
async function until(fn,label,timeout=90000){
  const deadline=Date.now()+timeout
  let last
  while(Date.now()<deadline){
    try{const value=await fn();if(value)return value}catch(e){last=e}
    await delay(150)
  }
  throw Error('等待超时：'+label+(last?' · '+last.message:''))
}
function call(method,params={}){
  const key=++id
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{pending.delete(key);reject(Error('CDP 超时 '+method))},30000)
    pending.set(key,{resolve:r=>{clearTimeout(timer);resolve(r)},reject:e=>{clearTimeout(timer);reject(e)}})
    ws.send(JSON.stringify({id:key,method,params}))
  })
}
async function js(expression){
  const result=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true})
  if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text)
  return result.result.value
}
const raf=n=>js('new Promise(resolve=>{let left='+n+';function next(){if(--left<=0)resolve(true);else requestAnimationFrame(next)}requestAnimationFrame(next)})')
async function measure(){
  return js(`(()=>{
    const stage=petAudit.stage, renderer=stage.renderer, gl=renderer.getContext()
    const w=gl.drawingBufferWidth,h=gl.drawingBufferHeight,bytes=new Uint8Array(w*h*4)
    gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,bytes)
    let solid=0,white=0;const histogram=new Uint32Array(256)
    let x0=w,x1=0,y0=h,y1=0
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const i=4*(y*w+x)
      if(bytes[i+3]<240)continue
      solid++; x0=Math.min(x,x0);x1=Math.max(x,x1);y0=Math.min(h-y-1,y0);y1=Math.max(h-y-1,y1)
      if(Math.min(bytes[i],bytes[i+1],bytes[i+2])>=250)white++
      histogram[Math.round(.2126*bytes[i]+.7152*bytes[i+1]+.0722*bytes[i+2])]++
    }
    let percentile99=0,count=0
    while(percentile99<255 && count+histogram[percentile99]<solid*.99)count+=histogram[percentile99++]
    const debug=gl.getExtension('WEBGL_debug_renderer_info'),char=stage.character, exp=char.vrm.expressionManager
    return {camera:stage.camera.type,strength:stage.lens.amount,character:petAudit.character,frame:petAudit.frame,
      viewport:[w,h],renderer:debug?gl.getParameter(debug.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER),
      solid,white,percentile99,bounds:[x0,y0,x1,y1],calls:renderer.info.render.calls,triangles:renderer.info.render.triangles,
      toneMapping:renderer.toneMapping,exposure:renderer.toneMappingExposure,colorSpace:renderer.outputColorSpace,
      happy:exp.getValue('happy'),blinkLeft:exp.getValue('blinkLeft'),ih:exp.getValue('ih'),
      leftUpperArm:char.vrm.humanoid.getNormalizedBoneNode('leftUpperArm').quaternion.toArray(),
      bubble:document.querySelector('#bubble').hidden?null:document.querySelector('#bubble').textContent}
  })()`)
}
const evidence={created:new Date().toISOString(),screens:{},sources:{}}
async function capture(name){
  const measurement=await measure()
  assert.equal(measurement.character,'deepseek-maid')
  assert.ok(measurement.solid>10000 && measurement.triangles>10000 && measurement.calls>0,'WebGL 空画布')
  const {data}=await call('Page.captureScreenshot',{format:'png',fromSurface:true,captureBeyondViewport:false})
  await fs.writeFile(path.join(audit,name),Buffer.from(data,'base64'))
  evidence.screens[name]=measurement
  console.log(name,measurement.camera,measurement.solid,'opaque pixels')
  return measurement
}
try{
  const vmd=await fs.readFile(motion)
  evidence.sources={vrmSha256:createHash('sha256').update(await fs.readFile(model)).digest('hex'),
    vmdSha256:createHash('sha256').update(vmd).digest('hex'),vmd:path.basename(motion)}
  await dev.listen()
  const port=dev.httpServer.address().port
  const args=['--headless=new','--disable-gpu-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader',
    '--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-background-networking','--no-first-run','--no-default-browser-check',
    '--no-proxy-server','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank']
  // Some restricted Windows process hosts also require an explicitly isolated unsandboxed audit process.
  if(process.env.PET_AUDIT_NO_SANDBOX==='1')args.unshift('--no-sandbox')
  browser=spawn(chrome,args,{cwd:root,windowsHide:true,stdio:['ignore','ignore','pipe']})
  let logs=''
  browser.stderr.on('data',d=>logs=(logs+d).slice(-1800))
  browser.on('error',e=>fatal.push(e.message))
  const debug=await until(async()=>Number((await fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]),'Chrome DevTools',25000)
  const tab=await until(async()=>(await (await fetch('http://127.0.0.1:'+debug+'/json/list')).json()).find(t=>t.type==='page'),'Chrome 页面')
  ws=new WebSocket(tab.webSocketDebuggerUrl)
  await new Promise((res,rej)=>{ws.once('open',res);ws.once('error',rej)})
  ws.on('message',raw=>{
    const msg=JSON.parse(raw)
    const job=pending.get(msg.id)
    if(job){pending.delete(msg.id);msg.error?job.reject(Error(msg.error.message)):job.resolve(msg.result);return}
    if(msg.method==='Runtime.exceptionThrown')fatal.push(msg.params.exceptionDetails.exception?.description||msg.params.exceptionDetails.text)
    if(msg.method==='Runtime.consoleAPICalled'&&msg.params.type==='error')fatal.push(msg.params.args.map(a=>a.value||a.description).join(' '))
  })
  await call('Page.enable');await call('Runtime.enable')
  evidence.browser=await call('Browser.getVersion')
  await call('Emulation.setDeviceMetricsOverride',{width:540,height:720,deviceScaleFactor:1.5,mobile:false})
  await call('Page.navigate',{url:'http://127.0.0.1:'+port+'/?audit=1'})
  await until(async()=>{
    if(browser.exitCode!==null)throw Error(logs)
    return await js('!!window.petAudit?.stage.character')
  },'真实 VRM 或 WebGL 启动；见控制台')
  await raf(4)
  const stand=await capture('01_stand_ortho.png')
  assert.equal(stand.camera,'OrthographicCamera')
  assert.ok(stand.bounds[1]>0 && stand.bounds[3]<stand.viewport[1]-1,'全身被裁切')
  await js("petAudit.view('half')")
  await raf(5)
  await js("petAudit.handle({type:'say',text:'你回来啦。海底的信，给你留着呢。',emotion:'happy',speak:false})")
  await until(()=>js("petAudit.stage.character.vrm.expressionManager.getValue('happy')>.75"),'开心表情权重')
  const happy=await capture('02_halfbody_happy.png')
  assert.ok(happy.happy>.5 && happy.bubble && happy.camera==='OrthographicCamera','半身表情或气泡未显示 '+JSON.stringify(happy))
  await js("petAudit.clearBubble();petAudit.stage.expression('neutral',1,20000);petAudit.handle({type:'fisheye',side:'left',durationMs:12000})")
  await until(()=>js('petAudit.stage.lens.amount>=.999'),'鱼眼终帧')
  const closeup=await capture('03_fisheye_closeup.png')
  assert.equal(closeup.camera,'PerspectiveCamera')
  await until(()=>js("petAudit.stage.camera.type==='OrthographicCamera'"),'退回正交',25000)
  await js("petAudit.view('full')")
  const payload=JSON.stringify(vmd.toString('base64'))
  evidence.motion=await js("petAudit.play(new File([Uint8Array.fromBase64("+payload+")], 'wavefile_v2.vmd'))")
  await js('petAudit.seek(840)')
  await raf(7)
  const posed=await capture('04_vmd_test.png')
  assert.ok(posed.blinkLeft>.98 && Math.abs(posed.ih-.6)<.02 && posed.frame===840,'重定向权重或帧不符')
  assert.ok(posed.bounds[0]>0 && posed.bounds[2]<posed.viewport[0]-1,'动作横向裁切')
  assert.ok(Math.abs(posed.leftUpperArm[1]-stand.leftUpperArm[1])>.02)
  const vpd='Vocaloid Pose Data file\n\nfixture.osm;\n1;\nBone0{頭\n0,0,0;\n0.130526,0,0,0.991445;\n}\n'
  await js("petAudit.stopMotion(); {const data=new DataTransfer();data.items.add(new File(["+JSON.stringify(vpd)+"],'head.vpd'));document.querySelector('#stage').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:data}))}")
  await until(()=>js("petAudit.stage.character.motionActive && Math.abs(petAudit.stage.character.vrm.humanoid.getNormalizedBoneNode('head').quaternion.x)>.12"),'窗口接收 VPD 姿势')
  await js("petAudit.stopMotion(); document.querySelector('#stage').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))")
  assert.ok(await js("document.querySelector('#settings').open"),'设置面板未打开')
  await js("document.querySelector('#hold').value='2750';document.querySelector('#prefs').requestSubmit()")
  await until(()=>js("!document.querySelector('#settings').open && JSON.parse(localStorage.getItem('deepseek-pet')).fisheye.durationMs===2750"),'设置写入')
  await call('Input.dispatchKeyEvent',{type:'keyDown',code:'Space',key:' ',modifiers:1,windowsVirtualKeyCode:32})
  assert.ok(await js("document.activeElement===document.querySelector('#prompt') && !document.querySelector('#quick').hidden"))
  await call('Input.dispatchKeyEvent',{type:'keyUp',code:'Space',key:' ',modifiers:1,windowsVirtualKeyCode:32})
  await call('Input.dispatchKeyEvent',{type:'keyDown',code:'Escape',key:'Escape',windowsVirtualKeyCode:27})
  assert.ok(await js("document.querySelector('#quick').hidden"))
  evidence.interactions={dropVpd:true,settingsPersisted:true,quickInputOpenedAndClosed:true}
  assert.deepEqual(fatal,[])
  await fs.writeFile(path.join(audit,'render-evidence.json'),JSON.stringify(evidence,null,2)+'\n')
  console.log('四张截图、正交回程、活跃帧骨骼及日文表情通过。')
}catch(error){
  console.error('页面错误',fatal)
  throw error
}finally{
  if(ws?.readyState===WebSocket.OPEN){await call('Browser.close').catch(()=>{});ws.terminate()}
  if(browser && browser.exitCode===null)browser.kill()
  await dev.close()
  // Only the unique profile created by this run is removed.
  if(path.dirname(profile)===temp && path.basename(profile).startsWith('audit-chrome-')){
    await fs.rm(profile,{recursive:true,force:true,maxRetries:6,retryDelay:250}).catch(()=>{})
  }
}

