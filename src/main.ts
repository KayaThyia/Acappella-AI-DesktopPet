import './style.css'
import shell from './ui/shell.html?raw'
import { PetStage } from './stage/PetStage'
import { VmdPlayer } from './stage/VmdPlayer'
import { LipSync } from './stage/LipSync'
import { LifeController } from './stage/LifeController'
import type { WalkStyle } from './stage/VrmCharacter'
import { AgentBridge, desktop, type CharacterPack, type DshTelemetry, type IdlePose, type ReactionClip, type PetEvent, type MenuAction } from './bridge/AgentBridge'
import { AffectMapper } from './bridge/AffectMapper'
import { localUsage } from './providers/usage'
import { library, motionData } from './bridge/library'
import { CompatibleLLM } from './providers/llm'
import { SpeechInput } from './providers/asr'
import { SpeechOutput, isTtsConfigured } from './providers/tts'
import { readSettings, type Settings, type State, type Turn, type View } from './providers/types'
import { QuickInput } from './ui/QuickInput'
import { SettingsModal } from './ui/SettingsModal'
import { Bubble } from './ui/Bubble'

async function start(){
  document.querySelector<HTMLElement>('#app')!.innerHTML=shell
  const canvas=document.querySelector<HTMLCanvasElement>('#stage')!
  const root=document.querySelector<HTMLElement>('#pet')!
  const loading=document.querySelector<HTMLElement>('#loading')!
  const bubbleEl=document.querySelector<HTMLElement>('#bubble')!
  const toolsEl=document.querySelector<HTMLElement>('#tools')!
  const dshHudEl=document.querySelector<HTMLButtonElement>('#dsh-hud')!
  const dshHudBalEl=document.querySelector<HTMLElement>('#dsh-hud-bal')!
  const dshHudExtraEl=document.querySelector<HTMLElement>('#dsh-hud-extra')!
  const stage=new PetStage(canvas), lip=new LipSync()
  const bubble=new Bubble(bubbleEl)
  let anchorCenterX = 800
  stage.onAnchor = anchor => {
    anchorCenterX = anchor.centerX
    const bw = Math.min(350, anchor.canvasW * 0.42)
    const bx = Math.max(bw * 0.5 + 14, Math.min(anchor.canvasW - bw * 0.5 - 14, anchor.centerX))
    const by = Math.max(115, Math.min(anchor.canvasH - 80, anchor.topY - 12))
    bubbleEl.style.left = `${Math.round(bx)}px`
    bubbleEl.style.top = `${Math.round(by)}px`
    // Place floating tools capsule comfortably outside her hair/arm silhouette at ANY monitor DPI & scale!
    const sideOffset = Math.max(76, Math.round(anchor.charHeightPx * 0.42))
    const txRaw = anchor.onRightHalf ? anchor.centerX - sideOffset : anchor.centerX + sideOffset
    const tx = Math.max(54, Math.min(anchor.canvasW - 54, txRaw))
    const ty = Math.max(82, Math.min(anchor.canvasH - 115, anchor.headY + Math.round(anchor.charHeightPx * 0.18)))
    toolsEl.style.left = `${Math.round(tx)}px`
    toolsEl.style.top = `${Math.round(ty)}px`
  }
  const fail=(error:unknown)=>{
    if(error instanceof DOMException && error.name==='AbortError')return
    bubble.show(error instanceof Error?error.message:String(error),7000)
  }
  const saved=desktop?await desktop.loadSettings():JSON.parse(localStorage.getItem('deepseek-pet')||'{}')
  let prefs=readSettings(saved)
  let packs:CharacterPack[]=[], files:string[]=[], selected:CharacterPack|undefined
  let state:State='idle', currentView:View='full', player:VmdPlayer|undefined, loadingId=0, motionId=0
  let speech:AbortController|undefined, conversation:AbortController|undefined, voice:AbortController|undefined
  let asr:SpeechInput|undefined
  let isDragging = false
  let isSpeaking = false
  let quickMuted = Boolean(prefs.placement?.muted)
  let quickUseDsh = prefs.placement?.quickUseDsh !== false
  let currentIdlePose: IdlePose = (prefs.placement?.idlePose as IdlePose) || 'idle-maid'
  const history:Turn[]=[]
  const report=()=>desktop?.reportStatus({state,character:selected?.id??'',ready:!!stage.character&&!loading.textContent,speaking:isSpeaking})
  let lastTtsErrAt = 0
  const persist=async(s:Settings)=>{
    const ttsChanged = JSON.stringify(s.tts) !== JSON.stringify(prefs.tts)
    if(desktop) await desktop.saveSettings(s)
    else localStorage.setItem('deepseek-pet',JSON.stringify(s))
    prefs=s
    stage.setQualityMode(prefs.performance ?? 'balanced')
    if (ttsChanged) lastTtsErrAt = 0
  }
  let savePlacementTimer: ReturnType<typeof setTimeout>|undefined
  function scheduleSavePlacement(){
    if(cinemaActive) return
    clearTimeout(savePlacementTimer)
    savePlacementTimer = setTimeout(()=>{
      const b = stage.getStageBounds()
      const next: Settings = {
        ...prefs,
        placement: {
          scale: b.scale,
          xRatio: b.width > 0 ? Number((b.x / b.width).toFixed(4)) : null,
          yRatio: b.height > 0 ? Number((b.y / b.height).toFixed(4)) : null,
          idlePose: currentIdlePose,
          roamEnabled: life.enabled,
          muted: quickMuted,
          quickUseDsh,
        },
      }
      void persist(next).catch(()=>{})
    }, 500)
  }
  let stateTimer: ReturnType<typeof setTimeout>|undefined
  function setState(next:State){
    clearTimeout(stateTimer)
    state=next;stage.setState(next);report()
    if(next==='error' && prefs.fisheye.onError)lens()
    // Auto-recover transient states back to idle so expressions never get stuck permanently.
    if(next==='error' || next==='success'){
      stateTimer=setTimeout(()=>{if(state===next)setState('idle')},next==='error'?4200:3600)
    }
  }
  function lens(ms=prefs.fisheye.durationMs,side:'left'|'right'='left',strength=prefs.fisheye.strength){
    stage.fisheye(ms,side,strength)
  }
  const emotion=(name:string)=>stage.expression(selected?.manifest.emotionMap?.[name]??({pout:'expr_05_pout',thinking:'expr_09_thinking'} as Record<string,string>)[name]??name,1,2800)
  function stopSpeakingNow(hideBubbleNow = false){
    speech?.abort()
    isSpeaking = false
    stage.setSpeaking(false)
    if(hideBubbleNow) bubble.hide()
    report()
  }
  bubbleEl.title = '点击可立刻停止当前朗读'
  bubbleEl.onclick = () => {
    if (isSpeaking) stopSpeakingNow(true)
    else bubble.hide()
  }
  async function say(text:string,mood?:string,speak=true,fromDsh=false,hideBubbleOverride?:boolean,fast=false){
    speech?.abort()
    if(mood)emotion(mood)
    const ttsReady = isTtsConfigured(prefs.tts)
    const audible = speak && !quickMuted && ttsReady
    const suppressBubble = Boolean(hideBubbleOverride || (audible && prefs.tts.hideBubble))
    if(!suppressBubble)bubble.show(text,Math.max(4500,Math.min(20000,text.length*160)))
    else bubble.hide()
    if(!audible)return
    const request=speech=new AbortController()
    isSpeaking = true
    stage.setSpeaking(true)
    report()
    try{
      if(prefs.tts.mode!=='system') await lip.unlock().catch(()=>{})
      await new SpeechOutput(prefs.tts,lip,fromDsh,mood,fast).speak(text,request.signal)
    }
    catch(e){
      if(!request.signal.aborted){
        const now = Date.now()
        if (now - lastTtsErrAt > 60_000) {
          lastTtsErrAt = now
          bubble.show(text+'\n（'+(e instanceof Error?e.message:'语音输出失败')+'）',8000)
        } else {
          if (suppressBubble) bubble.show(text, Math.max(4500, Math.min(20000, text.length * 160)))
          console.warn('[TTS] suppressed repeated error:', e)
        }
      }
    }
    finally{
      if(speech===request){
        isSpeaking = false
        stage.setSpeaking(false)
        report()
      }
    }
  }
  const affect = new AffectMapper()
  function applyAffect(text: string, source: 'user'|'reasoning'|'assistant' = 'reasoning') {
    const decision = affect.analyze(text, source)
    if (!decision) return
    stage.expression(decision.expression, decision.weight, decision.durationMs)
    if (decision.fisheye && stage.lens.transitionPhase <= 0.02) {
      lens(2400, Math.random() < 0.5 ? 'left' : 'right', prefs.fisheye.strength)
    } else if (decision.reaction && !isDragging && !stage.character?.motionActive && stage.lens.transitionPhase <= 0.02) {
      life.stopWalking()
      stage.playReaction(decision.reaction)
    }
  }
  async function chat(text:string,screen=false){
    conversation?.abort();speech?.abort()
    applyAffect(text, 'user')
    if (dshState.connected && quickUseDsh && desktop?.sendBridgeCommand) {
      setState('thinking')
      bubble.show(screen ? '正在通过 DSH 看屏思考…' : '正在通过 DSH 思考…', 0)
      await desktop.sendBridgeCommand({ action: 'quick-chat', text, screen })
      return
    }
    const request=conversation=new AbortController()
    const character=selected
    setState('thinking');bubble.show(screen?'正在查看主屏…':'在想了…',0)
    try{
      if(screen&&!desktop)throw Error('看屏需要从 Electron 桌面窗口触发')
      const image=screen?await desktop!.captureScreen():undefined
      request.signal.throwIfAborted()
      const answer=await new CompatibleLLM(prefs.llm,character?.name??'桌面伙伴').reply(text,history,image,request.signal)
      request.signal.throwIfAborted()
      history.push({role:'user',content:text},{role:'assistant',content:answer.text})
      if(history.length>12)history.splice(0,history.length-12)
      setState('idle')
      await say(answer.text,answer.emotion)
    }catch(e){
      if(!request.signal.aborted){
        setState('error')
        fail(e)
      } else if(state==='thinking'){
        setState('idle')
      }
    }
  }
  function stopVoice(){voice?.abort();voice=undefined;asr=undefined;quick.recording(false)}
  async function record(){
    if(asr){asr.finish();return}
    const request=voice=new AbortController()
    asr=new SpeechInput(prefs.asr);quick.recording(true)
    try{
      const text=await asr.listen(request.signal)
      if(text&&!request.signal.aborted){quick.show();quick.field.value=text;quick.field.focus()}
    }catch(e){if(!request.signal.aborted)fail(e)}
    finally{if(request===voice){voice=undefined;asr=undefined;quick.recording(false)}}
  }
  let syncHitNow = () => {}
  const quick=new QuickInput(
    text=>void chat(text),
    ()=>void chat(quick.field.value.trim()||'看看我的主屏，简短描述你看到的内容。',true),
    ()=>void record(),
    stopVoice,
    visible => {
      if (visible) { desktop?.setIgnoreMouseEvents(false); lastIgnore = false }
      else syncHitNow()
    },
  )
  const life = new LifeController({
    canRoam: () => (
      !!stage.character
      && state === 'idle'
      && currentView === 'full'
      && !isDragging
      && !stage.character.motionActive
      && stage.lens.transitionPhase <= 0.01
      && !settings.el.open
      && (document.querySelector<HTMLElement>('#quick')?.hidden ?? true)
    ),
    getBounds: () => stage.getStageBounds(),
    movePet: (x, bottomY) => stage.setPetPosition(x, bottomY),
    onWalk: (dir, style, speedRatio) => {
      stage.setWalk(dir, style, speedRatio)
      if (dir !== 0 && (style === 'happy' || style === 'childish')) stage.expression('happy', 0.55, 2200)
      else if (dir !== 0 && style === 'behind-back') stage.expression('relaxed', 0.75, 2400)
      else if (dir !== 0 && style === 'shy') stage.expression('expr_06_teary', 0.35, 2200)
    },
    consumeWalkDxPx: () => stage.consumeWalkDxPx(),
    onIdleMoment: (kind, text, mood, clip) => {
      if (kind === 'peek') {
        lens(2200, Math.random() < 0.5 ? 'left' : 'right', prefs.fisheye.strength)
        if (text) bubble.show(text, 3200)
      } else if (kind === 'reaction' && clip) {
        stage.playReaction(clip)
        if (mood && mood !== 'neutral') stage.expression(mood, 0.85, 3200)
      } else {
        if (mood) stage.expression(mood, 0.85, 2600)
      }
    },
  })
  stage.onTick = dt => {
    life.update(dt)
    if (stage.lens.transitionPhase > 0.02 && toolsShown) hideToolsNow(true)
  }
  async function switchCharacter(id:string){
    const pack=packs.find(p=>p.id===id)
    if(!pack)throw Error('找不到角色包 '+id)
    const token=++loadingId
    ++motionId
    loading.hidden=false;loading.textContent='正在加载 '+pack.name+'…';report()
    try{
      const character=await stage.load(pack.url,pack.manifest)
      player=new VmdPlayer(character.vrm,pack.manifest.mmdMorphMap)
      selected=pack
      history.length=0;conversation?.abort();speech?.abort();stopVoice()
      setState('idle')
    }finally{if(token===loadingId){loading.textContent='';loading.hidden=true;report()}}
  }
  async function play(file:string|File){
    if(!stage.character||!player)throw Error('请等待角色加载完成')
    const token=++motionId
    const name=typeof file==='string'?file:file.name
    const data=await motionData(file)
    if(token!==motionId)throw new DOMException('操作已更新','AbortError')
    const summary=player.load(data,name)
    stage.character.motionActive=true
    return summary
  }
  function stopMotion(){
    ++motionId;player?.stop()
    if(stage.character)stage.character.motionActive=false
  }
  stage.beforeVrmUpdate=dt=>{player?.update(dt);lip.update(dt,stage.character?.vrm.expressionManager)}
  const settings=new SettingsModal({save:persist,view:mode=>{currentView=mode;stage.setView(mode);if(mode==='half')life.stopWalking()},character:switchCharacter,
    fisheye:(ms,strength)=>lens(ms,'left',strength),motion:async f=>{await play(f)},stopMotion,
    testVoice:async s=>{
      speech?.abort()
      const request=speech=new AbortController()
      if(s.tts.mode==='mute') return
      if(!isTtsConfigured(s.tts)) throw Error('请先填写语音 API Key（或切换为「系统自带语音 / 静音」）')
      if(s.tts.mode!=='system') await lip.unlock()
      await new SpeechOutput(s.tts,lip,false).speak('你好呀，语音已经配置好啦！',request.signal)
    },
    sendBridgeCommand:async cmd=>{ await desktop?.sendBridgeCommand?.(cmd) },
    onClose:()=>syncHitNow()})
  async function refresh(){
    const lib=await library();packs=lib.packs;files=lib.files
    settings.library(packs,files)
  }
  function openSettings(tab?: string){hideToolsNow(true);settings.open(prefs,packs,files,tab);syncHitNow()}
  let dshState: DshTelemetry = { connected: false }
  function formatCompact(n: number) {
    if (n >= 1000) return (n / 1000).toFixed(1) + 'k'
    return String(Math.round(n))
  }
  const companionBtnEl = document.querySelector<HTMLButtonElement>('#companion-open')!
  const companionLabelEl = document.querySelector<HTMLElement>('#companion-label')!
  const muteBtnEl = document.querySelector<HTMLButtonElement>('#mute-open')!
  const muteIcoEl = document.querySelector<HTMLElement>('#mute-ico')!
  const muteLabelEl = document.querySelector<HTMLElement>('#mute-label')!
  const quickDshBtnEl = document.querySelector<HTMLButtonElement>('#quick-dsh')!
  function renderMuteAndQuickDsh() {
    muteIcoEl.textContent = quickMuted ? '🔇' : '🔊'
    muteLabelEl.textContent = quickMuted ? '已静音' : '声音'
    muteBtnEl.classList.toggle('active-live', quickMuted)
    quickDshBtnEl.hidden = !dshState.connected
    quickDshBtnEl.classList.toggle('active', dshState.connected && quickUseDsh)
    quickDshBtnEl.textContent = quickUseDsh ? 'DSH 直连' : '独立 API'
  }
  muteBtnEl.onclick = e => {
    (e.currentTarget as HTMLButtonElement).blur()
    hideToolsNow(true)
    if (isSpeaking && !quickMuted) {
      stopSpeakingNow(false)
      quickMuted = true
    } else {
      quickMuted = !quickMuted
      if (quickMuted) stopSpeakingNow(false)
    }
    renderMuteAndQuickDsh()
    scheduleSavePlacement()
    syncHitNow()
  }
  quickDshBtnEl.onclick = () => {
    quickUseDsh = !quickUseDsh
    renderMuteAndQuickDsh()
    scheduleSavePlacement()
  }
  renderMuteAndQuickDsh()
  function renderDshHud() {
    dshHudEl.hidden = !dshState.connected
    companionBtnEl.hidden = !dshState.connected
    renderMuteAndQuickDsh()
    if (!dshState.connected) return
    const bal = dshState.balance
    const threshold = dshState.config?.lowBalanceThreshold ?? 5
    if (bal && bal.status === 'ready' && typeof bal.total === 'number') {
      const sym = bal.currency === 'USD' ? '$' : '¥'
      dshHudBalEl.textContent = `余 ${sym}${bal.total.toFixed(2)}`
      dshHudEl.classList.toggle('low', bal.total < threshold)
    } else {
      dshHudBalEl.textContent = 'DSH 已连'
      dshHudEl.classList.remove('low')
    }
    const u = dshState.usage
    const extraTok = u ? (u.petTools.input + u.petTools.output + u.chitchat.input + u.chitchat.output) : 0
    const ttsChars = localUsage.snapshot().ttsChars
    const isCompanion = dshState.config?.chitchatMode === 'companion'
    dshHudExtraEl.textContent = isCompanion
      ? `陪看中 · 额外 ${formatCompact(extraTok)}`
      : `额外 ${formatCompact(extraTok)} · ${ttsChars}字`
    companionBtnEl.classList.toggle('active-live', isCompanion)
    companionLabelEl.textContent = isCompanion ? '陪看中' : '陪看'
  }
  localUsage.subscribe(() => renderDshHud())
  dshHudEl.onclick = e => {
    (e.currentTarget as HTMLButtonElement).blur()
    openSettings('dev')
  }
  companionBtnEl.onclick = e => {
    (e.currentTarget as HTMLButtonElement).blur()
    hideToolsNow(true)
    const isOn = dshState.config?.chitchatMode === 'companion'
    void desktop?.sendBridgeCommand?.({
      action: 'plugin-config',
      patch: { chitchatMode: isOn ? 'off' : 'companion' },
    })
    syncHitNow()
  }
  document.querySelector<HTMLButtonElement>('#settings-open')!.onclick=e=>{
    (e.currentTarget as HTMLButtonElement).blur()
    openSettings()
  }
  document.querySelector<HTMLButtonElement>('#quick-open')!.addEventListener('click',e=>{
    (e.currentTarget as HTMLButtonElement).blur()
    hideToolsNow(true)
  })
  document.querySelector<HTMLButtonElement>('#lens-open')!.onclick=e=>{
    (e.currentTarget as HTMLButtonElement).blur()
    hideToolsNow(true)
    life.stopWalking()
    lens()
    syncHitNow()
  }
  const quickDances: ReactionClip[] = ['mv-spin-dance','bandai-dance','bandai-dance-idol','bandai-dance-stage','bandai-dance-gentle']
  document.querySelector<HTMLButtonElement>('#dance-open')!.onclick=e=>{
    (e.currentTarget as HTMLButtonElement).blur()
    hideToolsNow(true)
    stopMotion()
    life.stopWalking()
    const pick = quickDances[Math.floor(Math.random()*quickDances.length)]
    stage.playReaction(pick)
    syncHitNow()
  }
  let cinemaActive = false
  let preCinemaSnap: { scale: number; x: number; y: number; idlePose: IdlePose; view: View } | null = null
  function syncCompanionCinemaMode() {
    const isCompanion = Boolean(dshState.connected && dshState.config?.chitchatMode === 'companion')
    desktop?.setCompanionWatcher?.({
      enabled: isCompanion,
      burstIntervalSec: dshState.config?.companionIntervalSec ?? 18,
      steadyIntervalSec: dshState.config?.companionSteadySec ?? 45,
    })
    if (isCompanion && !cinemaActive) {
      cinemaActive = true
      const b = stage.getStageBounds()
      preCinemaSnap = { scale: b.scale, x: b.x, y: b.y, idlePose: currentIdlePose, view: currentView }
      stopMotion()
      life.setCinemaLock(true)
      // Adaptive moderate half-body peek locked cleanly at the bottom-right taskbar edge!
      currentView = 'half'
      stage.setView('half')
      stage.setIdlePose('idle-maid')
      stage.setScale(0.72)
      const nb = stage.getStageBounds()
      const cornerInset = Math.max(96, Math.min(165, Math.round(nb.height * 0.16)))
      stage.setPetPosition(Math.max(cornerInset, nb.width - cornerInset), nb.floorY)
      stage.setCinemaGaze(true)
      life.syncBounds()
    } else if (!isCompanion && cinemaActive) {
      cinemaActive = false
      life.setCinemaLock(false)
      stage.setCinemaGaze(false)
      if (preCinemaSnap) {
        currentView = preCinemaSnap.view
        stage.setView(preCinemaSnap.view)
        stage.setScale(preCinemaSnap.scale)
        stage.setPetPosition(preCinemaSnap.x, preCinemaSnap.y)
        stage.setIdlePose(preCinemaSnap.idlePose)
        preCinemaSnap = null
      } else {
        stage.setIdlePose(currentIdlePose)
      }
      life.syncBounds()
    }
  }

  async function composeStoryboardCanvas(frames: string[], layout: '1x1' | '1x2' | '2x2'): Promise<string | null> {
    if (!frames.length) return null
    const loadImg = (src: string) => new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = reject
      img.src = src
    })
    try {
      const imgs = await Promise.all(frames.slice(0, 4).map(loadImg))
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d')
      if (!ctx) return frames[frames.length - 1]
      const drawBadge = (x: number, y: number, num: number) => {
        ctx.save()
        ctx.fillStyle = 'rgba(10, 26, 40, 0.78)'
        ctx.beginPath()
        ctx.roundRect(x + 8, y + 8, 28, 24, 6)
        ctx.fill()
        ctx.fillStyle = '#ffffff'
        ctx.font = 'bold 15px system-ui, sans-serif'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(String(num), x + 22, y + 20)
        ctx.restore()
      }
      if (layout === '1x2' && imgs.length >= 2) {
        // Crisp 2-frame vertical stack (960x1080 -> 960x540 per tile, super sharp subtitles!)
        canvas.width = 960
        canvas.height = 1080
        ctx.fillStyle = '#081018'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        ctx.drawImage(imgs[0], 0, 0, 960, 538)
        drawBadge(0, 0, 1)
        ctx.drawImage(imgs[1], 0, 542, 960, 538)
        drawBadge(0, 542, 2)
      } else {
        // Golden 16:9 2x2 quad storyboard (1280x720 -> 638x358 per tile, zero black bars!)
        canvas.width = 1280
        canvas.height = 720
        ctx.fillStyle = '#081018'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        const slots = [
          [0, 0],
          [642, 0],
          [0, 362],
          [642, 362],
        ]
        for (let i = 0; i < Math.min(4, imgs.length); i++) {
          const [sx, sy] = slots[i]
          ctx.drawImage(imgs[i], sx, sy, 638, 358)
          drawBadge(sx, sy, i + 1)
        }
      }
      return canvas.toDataURL('image/jpeg', 0.80)
    } catch {
      return frames[frames.length - 1]
    }
  }

  async function handle(event:PetEvent){
    switch(event.type){
      case 'state':setState(event.state);break
      case 'say':await say(event.text,event.emotion,event.speak??true,true,event.hideBubble,event.fast);break
      case 'expression':stage.expression(event.name,event.weight,event.durationMs);break
      case 'fisheye':life.stopWalking();lens(event.durationMs,event.side);break
      case 'motion':life.stopWalking();await play(event.file);break
      case 'reaction':stopMotion();life.stopWalking();stage.playReaction(event.clip);break
      case 'affect':applyAffect(event.text,event.source ?? 'reasoning');break
      case 'telemetry':
        dshState = {
          connected: event.connected,
          balance: event.balance !== undefined ? event.balance : dshState.balance,
          usage: event.usage ?? dshState.usage,
          config: event.config ?? dshState.config,
          knowledge: event.knowledge ?? dshState.knowledge,
        }
        renderDshHud()
        syncCompanionCinemaMode()
        settings.updateDshTelemetry(dshState)
        break
    }
  }
  const agent=new AgentBridge(handle,fail)
  async function action(event:MenuAction){
    switch(event.type){
      case 'view':currentView=event.mode;stage.setView(event.mode);if(event.mode==='half')life.stopWalking();await persist({...prefs,view:event.mode});break
      case 'character':await switchCharacter(event.id);await persist({...prefs,character:event.id});break
      case 'motion':life.stopWalking();await play(event.file);break
      case 'stop-motion':stopMotion();bubble.show('已停止动作，恢复自然待机。',2400);break
      case 'stop-speech':stopSpeakingNow(true);break
      case 'pose':
        stopMotion()
        currentIdlePose = event.pose
        stage.setIdlePose(event.pose)
        scheduleSavePlacement()
        break
      case 'reaction':
        stopMotion()
        life.stopWalking()
        stage.playReaction(event.clip)
        break
      case 'expression':
        stage.expression(event.name, 1, event.name === 'neutral' ? 100 : 4500)
        break
      case 'walk-now':
        if(currentView==='half'){currentView='full';stage.setView('full')}
        stopMotion()
        life.walkAcrossNow(event.style)
        break
      case 'toggle-roam':
        life.setEnabled(!life.enabled)
        scheduleSavePlacement()
        bubble.show(life.enabled ? '自由漫步已开启，我偶尔会在屏幕里溜达一下。' : '自由漫步已暂停，我会乖乖站在这里。', 3200)
        break
      case 'scale':
        stage.scaleBy(event.delta)
        life.syncBounds()
        scheduleSavePlacement()
        break
      case 'reset-position':
        life.stopWalking()
        stage.resetPosition()
        life.syncBounds()
        scheduleSavePlacement()
        break
      case 'toggle-pause': {
        const nextPaused = typeof event.paused === 'boolean' ? event.paused : !stage.isPaused
        stage.setPaused(nextPaused)
        if (nextPaused) {
          hideToolsNow(true)
          desktop?.setIgnoreMouseEvents(true)
          lastIgnore = true
        } else {
          syncHitNow()
        }
        break
      }
      case 'fisheye':life.stopWalking();lens();break
      case 'screen':
        life.stopWalking()
        lens(2200,'left',prefs.fisheye.strength)
        await chat('看看我的主屏，简短描述你看到的内容。',true)
        break
      case 'settings':life.stopWalking();openSettings();break
      case 'quick-input':life.stopWalking();quick.toggle();break
      case 'library-changed':await refresh();break
      case 'notice':bubble.show(event.text,6500);break
    }
  }
  const offEvent=agent.connect(),offAction=desktop?.onAction(e=>void action(e).catch(fail))
  const offCursor=desktop?.onCursor?.(pt=>{
    if (pt.screen) {
      stage.setScreenPointer(pt.x,pt.y)
      // Keep hit-testing responsive even when cursor moves in/out of floating Settings over other windows!
      if (settings.el.open) {
        mouseX = pt.x; mouseY = pt.y
        if (!hitFrame) hitFrame = requestAnimationFrame(hit)
      }
    } else {
      stage.setNormalizedPointer(pt.x,pt.y)
    }
  })
  const offStoryboard=desktop?.onComposeStoryboard?.(req=>{
    void composeStoryboardCanvas(req.frames, req.layout).then(url => desktop?.replyStoryboard?.(req.id, url))
  })
  document.body.classList.toggle('preview',!desktop)
  let press:{id:number;x:number;y:number;lastX:number;lastY:number;lastT:number;dragged:boolean}|undefined
  let lastIgnore:boolean|undefined,mouseX=-1,mouseY=-1,hitFrame=0
  let toolsHideTimer: ReturnType<typeof setTimeout>|undefined
  let toolsShown = false
  let toolsDismissed = false
  function showTools(){
    clearTimeout(toolsHideTimer)
    toolsHideTimer = undefined
    if(!toolsShown){ toolsShown = true; root.classList.add('hover') }
  }
  function hideToolsSoon(delayMs = 460){
    if(toolsHideTimer) return
    toolsHideTimer = setTimeout(()=>{
      toolsHideTimer = undefined
      toolsShown = false
      root.classList.remove('hover')
      hit()
    }, delayMs)
  }
  function hideToolsNow(waitReenter = false){
    clearTimeout(toolsHideTimer)
    toolsHideTimer = undefined
    toolsShown = false
    if(waitReenter) toolsDismissed = true
    root.classList.remove('hover')
  }
  function inToolsCorridor(x: number, y: number){
    if(!toolsShown || settings.el.open || stage.lens.transitionPhase > 0.02) return false
    const tr = toolsEl.getBoundingClientRect()
    if(tr.width <= 0 || tr.height <= 0) return false
    const minX = Math.min(tr.left - 16, anchorCenterX - 42)
    const maxX = Math.max(tr.right + 16, anchorCenterX + 42)
    return x >= minX && x <= maxX && y >= tr.top - 16 && y <= tr.bottom + 16
  }
  function hit(){
    hitFrame=0
    const fisheyeUp = stage.lens.transitionPhase > 0.02
    const el=mouseX>=0&&mouseY>=0 ? document.elementFromPoint(mouseX,mouseY) : null
    // Note: #settings itself has [data-hit], so areas OUTSIDE the settings dialog remain 100% click-through!
    const ui=!!el?.closest('[data-hit]') && (toolsShown || !el?.closest('#tools'))
    const onBody = mouseX>=0&&mouseY>=0 && stage.hitTest(mouseX,mouseY)
    const onToolsOrBridge = inToolsCorridor(mouseX, mouseY)
    if (fisheyeUp || settings.el.open || press?.dragged) {
      if (toolsShown) hideToolsNow(false)
    } else if (toolsDismissed) {
      // Stay hidden after clicking Dance/Fisheye/etc. until cursor moves back onto the character cleanly!
      if (!onBody && !el?.closest('#tools')) toolsDismissed = false
    } else if (onBody || onToolsOrBridge) {
      showTools()
    } else if (toolsShown) {
      hideToolsSoon(460)
    }
    const solid = ui || !!press || onBody || onToolsOrBridge || settings.isDragging
    if(lastIgnore!==!solid){desktop?.setIgnoreMouseEvents(!solid);lastIgnore=!solid}
  }
  syncHitNow = hit
  function move(e:MouseEvent){
    mouseX=e.clientX;mouseY=e.clientY;stage.pointer(mouseX,mouseY)
    if(!hitFrame)hitFrame=requestAnimationFrame(hit)
  }
  // Listen only to pointermove (covers mouse/pen/touch once per event instead of double-firing with mousemove!)
  window.addEventListener('pointermove',e=>{
    move(e)
    if(press?.id!==e.pointerId)return
    if(Math.hypot(e.clientX-press.x,e.clientY-press.y)>3){
      if(!press.dragged){ hideToolsNow(); stage.setGrabbed(true) }
      press.dragged=true
    }
    if(press.dragged){
      const now = performance.now()
      const dtS = Math.max(0.008, (now - press.lastT) / 1000)
      const dx = e.clientX - press.lastX
      const dy = e.clientY - press.lastY
      const vx = dx / (dtS * 340)
      const vy = dy / (dtS * 340)
      press.lastX = e.clientX; press.lastY = e.clientY; press.lastT = now
      stage.movePetBy(dx, dy)
      stage.setDragVelocity(vx, vy)
    }
  })
  canvas.addEventListener('pointerdown',e=>{
    if(e.button!==0 || !stage.hitTest(e.clientX,e.clientY))return
    isDragging = true
    life.stopWalking()
    press={id:e.pointerId,x:e.clientX,y:e.clientY,lastX:e.clientX,lastY:e.clientY,lastT:performance.now(),dragged:false}
    canvas.setPointerCapture(e.pointerId)
    desktop?.dragStart()
  })
  function release(e:PointerEvent,cancel=false){
    if(press?.id!==e.pointerId)return
    const dragged=press.dragged
    press=undefined
    isDragging = false
    desktop?.dragEnd()
    if(canvas.hasPointerCapture(e.pointerId))canvas.releasePointerCapture(e.pointerId)
    if(dragged){stage.snapToFloorIfNear(72);stage.releaseDrag();life.syncBounds();scheduleSavePlacement()}
    else if(!cancel){const text=stage.interact(e.clientX,e.clientY);if(text)bubble.show(text)}
    move(e);hit()
  }
  canvas.addEventListener('dblclick',e=>{
    if(!stage.hitTest(e.clientX,e.clientY))return
    const next:View = currentView==='full' ? 'half' : 'full'
    currentView = next
    stage.setView(next)
    if(next==='half')life.stopWalking()
    void persist({...prefs,view:next}).catch(fail)
  })
  let wheelLock = 0
  canvas.addEventListener('wheel',e=>{
    if(!stage.hitTest(e.clientX,e.clientY))return
    e.preventDefault()
    const now = performance.now()
    if(now - wheelLock < 45)return
    wheelLock = now
    const step = e.deltaY < 0 ? 0.08 : -0.08
    stage.scaleBy(step)
    life.syncBounds()
    scheduleSavePlacement()
  },{passive:false})
  canvas.onpointerup=e=>release(e)
  canvas.onpointercancel=e=>release(e,true)
  root.oncontextmenu=e=>{
    const hitUi = e.target instanceof Element && !!e.target.closest('[data-hit]')
    if (!hitUi && !stage.hitTest(e.clientX, e.clientY)) return
    hideToolsNow()
    e.preventDefault();desktop?desktop.openMenu():openSettings()
  }
  window.addEventListener('keydown',e=>{
    if(!desktop && e.altKey && e.code==='Space'){e.preventDefault();quick.toggle()}
    if(e.key==='Escape'&&!settings.el.open)quick.hide()
  })
  window.addEventListener('dragover',e=>e.preventDefault())
  window.addEventListener('drop',e=>{e.preventDefault();const f=e.dataTransfer?.files[0];if(f)void play(f).catch(fail)})
  await refresh()
  if(!packs.length)throw Error('没有可用角色包，请检查 characters/ 下的清单及 VRM')
  currentView=prefs.view
  stage.setQualityMode(prefs.performance ?? 'balanced')
  stage.setView(prefs.view)
  const id=packs.find(p=>p.id===prefs.character)?.id??packs[0].id
  await switchCharacter(id)
  // Restore user's saved scale, corner position, pose & roam preference across restarts!
  if (prefs.placement) {
    if (Number.isFinite(prefs.placement.scale)) stage.setScale(prefs.placement.scale)
    const b0 = stage.getStageBounds()
    if (typeof prefs.placement.xRatio === 'number' && typeof prefs.placement.yRatio === 'number') {
      stage.setPetPosition(prefs.placement.xRatio * b0.width, prefs.placement.yRatio * b0.height)
    }
    if (prefs.placement.idlePose) {
      currentIdlePose = prefs.placement.idlePose as IdlePose
      stage.setIdlePose(currentIdlePose)
    }
    life.setEnabled(prefs.placement.roamEnabled !== false)
  }
  life.syncBounds()
  if(!saved.llm || id!==prefs.character)await persist({...prefs,character:id}).catch(fail)
  hit();report()
  if(import.meta.env.DEV && new URLSearchParams(location.search).has('audit')){
    life.setEnabled(false)
    Object.assign(window,{petAudit:{stage,play,stopMotion,handle,view:(value:View)=>{currentView=value;stage.setView(value)},
      setPose:(pose:IdlePose)=>stage.setIdlePose(pose),
      playReaction:(clip:ReactionClip)=>stage.playReaction(clip),
      setGrabbed:(v:boolean)=>stage.setGrabbed(v),
      setWalk:(dir:-1|0|1,style:WalkStyle='feminine',speed=1)=>stage.setWalk(dir,style,speed),
      setPetPosition:(x:number,y:number)=>stage.setPetPosition(x,y),
      scaleBy:(d:number|'reset')=>stage.scaleBy(d),
      resetPosition:()=>stage.resetPosition(),
      sayBubble:(text:string)=>bubble.show(text,0),
      showTools:()=>{document.querySelector<HTMLElement>('#tools')!.hidden=false;showTools()},
      openSettings:()=>{openSettings()},
      showQuick:()=>{quick.show()},
      seek:(frame:number)=>{if(player){player.paused=true;player.seek(frame)}},get frame(){return player?.frame},
      get state(){return state},clearBubble:()=>bubble.hide(),get character(){return selected?.id}}})
    document.querySelector<HTMLElement>('#tools')!.hidden=true
  }
  window.addEventListener('pagehide',()=>{offEvent?.();offAction?.();offCursor?.();offStoryboard?.();conversation?.abort();speech?.abort();voice?.abort();stage.dispose()},{once:true})
}
start().catch(e=>{const el=document.querySelector<HTMLElement>('#loading')!;el.hidden=false;el.textContent='启动失败 · '+(e instanceof Error?e.message:String(e));console.error(e)})

