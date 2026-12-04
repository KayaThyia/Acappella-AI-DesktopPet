import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { VrmCharacter, type CharacterManifest, type PetState, type WalkStyle } from './VrmCharacter'
import type { IdlePose, ReactionClip, RoamBounds } from '../bridge/AgentBridge'
import { FisheyeLens, type LensViewport } from './FisheyeLens'

export type PetView = 'full'|'half'
export type QualityMode = 'eco'|'balanced'|'high'

export interface UiAnchor {
  centerX: number
  topY: number
  bottomY: number
  headY: number
  charHeightPx: number
  scale: number
  canvasW: number
  canvasH: number
  onRightHalf: boolean
}

const BASE_REF_MAX_H = 760
const BASE_REF_MIN_H = 260
const BASE_SCREEN_RATIO = 0.48

function distToSegmentSq(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const vx = bx - ax, vy = by - ay
  const lenSq = vx * vx + vy * vy
  if (lenSq < 1e-4) return (px - ax) * (px - ax) + (py - ay) * (py - ay)
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / lenSq))
  const dx = px - (ax + vx * t)
  const dy = py - (ay + vy * t)
  return dx * dx + dy * dy
}

export class PetStage {
  readonly scene = new THREE.Scene()
  readonly renderer: THREE.WebGLRenderer
  readonly ortho = new THREE.OrthographicCamera()
  readonly lens = new FisheyeLens()
  camera: THREE.OrthographicCamera|THREE.PerspectiveCamera = this.ortho
  character: VrmCharacter|null = null
  beforeVrmUpdate: ((dt:number)=>void)|null = null
  onTick: ((dt:number)=>void)|null = null
  onAnchor: ((anchor: UiAnchor)=>void)|null = null
  private readonly target = new THREE.Vector3()
  private readonly peepBaseCenter = new THREE.Vector3()
  private readonly cursor = new THREE.Vector2()
  private readonly uv = new THREE.Vector3()
  private readonly scratchHit = new THREE.Vector3()
  private readonly resize: ResizeObserver
  private readonly environment: THREE.WebGLRenderTarget
  private view: PetView = 'full'
  private state: PetState = 'idle'
  private viewBlend = 0
  private qualityMode: QualityMode = 'balanced'
  private paused = false
  private speaking = false
  private readonly hipsRest = new THREE.Vector3()
  private readonly lensCenter = new THREE.Vector3()
  private readonly lensRing: HTMLElement|null
  private maskApplied = false
  private lastRenderTime = 0
  private pending = 0
  private raf = 0
  private disposed = false
  // Full-screen overlay character placement in CSS pixels (feet anchor + scale)
  private canvasLeft = 0
  private canvasTop = 0
  private cssW = 860
  private cssH = 620
  private petX = 430
  private petBottomY = 620
  private petScale = 1.0
  private posInitialized = false
  private headScreenX = 430
  private headScreenY = 220
  private charScreenH = 420
  private rawPointerX = 430
  private rawPointerY = 220
  private hasRawPointer = false
  private peepCxPx = 430
  private peepCyPx = 310
  private peepRadiusPx = 285
  private lastAnchorKey = ''
  // Projected 2D skeleton hit-capsules (0 GPU calls, replaces synchronous gl.readPixels!)
  private readonly hitJoints: Record<string, { x: number; y: number; ok: boolean }> = {
    head: { x: 0, y: 0, ok: false },
    chest: { x: 0, y: 0, ok: false },
    hips: { x: 0, y: 0, ok: false },
    lArm: { x: 0, y: 0, ok: false },
    lHand: { x: 0, y: 0, ok: false },
    rArm: { x: 0, y: 0, ok: false },
    rHand: { x: 0, y: 0, ok: false },
    lKnee: { x: 0, y: 0, ok: false },
    lFoot: { x: 0, y: 0, ok: false },
    rKnee: { x: 0, y: 0, ok: false },
    rFoot: { x: 0, y: 0, ok: false },
    tailA: { x: 0, y: 0, ok: false },
    tailB: { x: 0, y: 0, ok: false },
  }

  constructor(readonly canvas: HTMLCanvasElement) {
    this.lensRing = canvas.parentElement?.querySelector<HTMLElement>('#lens-ring') ?? null
    // Zero preserveDrawingBuffer copy + stencil:false + default powerPreference cuts GPU/DWM load dramatically!
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha:true, antialias:true, premultipliedAlpha:true,
      stencil:false, preserveDrawingBuffer:false, powerPreference:'default' })
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.toneMapping = THREE.NeutralToneMapping
    this.renderer.toneMappingExposure = 1.18
    this.renderer.setClearColor(0,0)
    const room = new RoomEnvironment()
    const pmrem = new THREE.PMREMGenerator(this.renderer)
    try {
      this.environment = pmrem.fromScene(room, 0.04)
    } finally {
      room.dispose()
      pmrem.dispose()
    }
    this.scene.environment = this.environment.texture
    this.scene.environmentIntensity = 0.64
    this.scene.add(new THREE.HemisphereLight(0xfffaf6,0xc1d3ec,1.42))
    const key = new THREE.DirectionalLight(0xfff4eb,1.62)
    key.position.set(-2,3.5,4)
    const rim = new THREE.DirectionalLight(0xb8dfff,0.75)
    rim.position.set(2,2,-3)
    this.scene.add(key,rim)
    this.resize = new ResizeObserver(() => this.fitCanvas())
    this.resize.observe(canvas)
    this.fitCanvas()
    this.raf = requestAnimationFrame(this.frame)
  }

  private fitCanvas() {
    const rect = this.canvas.getBoundingClientRect()
    this.canvasLeft = rect.left
    this.canvasTop = rect.top
    const w = Math.max(1, rect.width)
    const h = Math.max(1, rect.height)
    const prevW = this.cssW, prevH = this.cssH
    this.cssW = w
    this.cssH = h
    if (!this.posInitialized && w > 10 && h > 10) {
      this.posInitialized = true
      this.petX = w >= 1020 ? w - Math.min(345, Math.max(290, w * 0.19)) : w * 0.5
      this.petBottomY = h
    } else if (this.posInitialized && prevW > 10 && prevH > 10 && (Math.abs(w - prevW) > 1 || Math.abs(h - prevH) > 1)) {
      const wasFloored = Math.abs(this.petBottomY - prevH) <= 12
      this.petX = THREE.MathUtils.clamp((this.petX / prevW) * w, 80, Math.max(80, w - 80))
      this.petBottomY = wasFloored ? h : THREE.MathUtils.clamp((this.petBottomY / prevH) * h, Math.min(h, 240 * this.petScale), h)
    }
    const dpr = window.devicePixelRatio || 1
    const isFullScreen = w > 1100 || h > 900
    let ratio: number
    if (this.qualityMode === 'eco') {
      ratio = 1.0
    } else if (this.qualityMode === 'high') {
      ratio = isFullScreen ? Math.min(1.5, Math.max(1, dpr)) : Math.min(2, Math.max(1.5, dpr))
    } else {
      // Balanced default: crisp 1.25x cap on fullscreen saves ~31% pixel fill-rate vs 1.5x!
      ratio = isFullScreen ? Math.min(1.25, Math.max(1, dpr)) : Math.min(1.5, Math.max(1, dpr))
    }
    this.renderer.setPixelRatio(ratio)
    this.renderer.setSize(w, h, false)
  }

  setQualityMode(mode: QualityMode) {
    if (this.qualityMode === mode) return
    this.qualityMode = mode
    this.fitCanvas()
  }

  setSpeaking(active: boolean) {
    this.speaking = active
  }

  get isPaused() {
    return this.paused
  }

  setPaused(paused: boolean) {
    if (this.paused === paused) return
    this.paused = paused
    if (paused) {
      cancelAnimationFrame(this.raf)
      this.raf = 0
      this.renderer.clear(true, true, false)
    } else if (!this.disposed) {
      this.lastRenderTime = 0
      this.raf = requestAnimationFrame(this.frame)
    }
  }

  private refHeightPx() {
    // Purely proportional to logical viewport height (~38.7% screen height at 100%, ~14% in D-tier cinema mode)
    // across 1080p/2K/4K monitors and 100%–200% Windows DPI scaling!
    const baseH = Math.min(BASE_REF_MAX_H, Math.max(BASE_REF_MIN_H, this.cssH * BASE_SCREEN_RATIO))
    return baseH * this.petScale
  }

  getStageBounds(): RoamBounds {
    const w = Math.max(1, this.cssW)
    const h = Math.max(1, this.cssH)
    const padX = Math.min(w * 0.36, 175 * this.petScale)
    return {
      minX: padX,
      maxX: Math.max(padX, w - padX),
      minY: Math.min(h, 240 * this.petScale),
      floorY: h,
      x: this.petX,
      y: this.petBottomY,
      width: w,
      height: h,
      scale: this.petScale,
    }
  }

  setPetPosition(x: number, bottomY: number) {
    const w = Math.max(1, this.cssW)
    const h = Math.max(1, this.cssH)
    const edgePad = Math.min(w * 0.25, 85 * this.petScale)
    this.petX = THREE.MathUtils.clamp(x, edgePad, Math.max(edgePad, w - edgePad))
    // In half-body peek mode, lock the waist flush to the bottom taskbar edge (allow free horizontal drag only)!
    this.petBottomY = this.view === 'half'
      ? h
      : THREE.MathUtils.clamp(bottomY, Math.min(h, 220 * this.petScale), h)
  }

  movePetBy(dx: number, dy: number) {
    this.setPetPosition(this.petX + dx, this.petBottomY + dy)
  }

  snapToFloorIfNear(thresholdPx = 72) {
    if (Math.abs(this.petBottomY - this.cssH) <= thresholdPx) {
      this.petBottomY = this.cssH
    }
  }

  scaleBy(delta: number | 'reset') {
    const next = delta === 'reset' ? 1.0 : this.petScale + delta
    return this.setScale(next)
  }

  setScale(value: number) {
    this.petScale = Math.max(0.32, Math.min(1.50, Math.round(value * 100) / 100))
    this.setPetPosition(this.petX, this.petBottomY)
    return this.getStageBounds()
  }

  private cinemaGaze = false
  setCinemaGaze(active: boolean) {
    this.cinemaGaze = active
  }

  resetPosition() {
    this.petScale = 1.0
    const w = Math.max(1, this.cssW)
    const h = Math.max(1, this.cssH)
    this.petX = w >= 1020 ? w - Math.min(345, Math.max(290, w * 0.19)) : w * 0.5
    this.petBottomY = h
  }

  async load(url: string, manifest: CharacterManifest = {}) {
    const token = ++this.pending
    const character = await VrmCharacter.load(url,manifest)
    if (this.disposed || token!==this.pending) {
      character.dispose()
      throw new DOMException('角色加载已被取代','AbortError')
    }
    const old = this.character
    this.lens.setAuthored(manifest.authoredPortraitLens)
    // Skip patching 82 custom GLSL shaders when the character pack uses authored morph-target portrait lens!
    if (!this.lens.isAuthored) this.lens.attach(character.vrm.scene)
    if (old) { this.scene.remove(old.vrm.scene); old.dispose() }
    this.character = character
    this.hipsRest.set(0,0,0)
    character.vrm.humanoid.getRawBoneNode('hips')?.getWorldPosition(this.hipsRest)
    character.setState(this.state)
    this.scene.add(character.vrm.scene)
    this.lens.reset()
    this.draw(performance.now(),1/60)
    return character
  }
  setView(view: PetView) {
    this.view = view
    if (view === 'half') this.petBottomY = Math.max(1, this.cssH)
  }
  setState(state: PetState) { this.state = state; this.character?.setState(state) }
  setIdlePose(pose: IdlePose) { this.character?.setIdlePose(pose) }
  playReaction(clip: ReactionClip) { this.character?.playReaction(clip) }
  setGrabbed(value: boolean) { this.character?.setGrabbed(value) }
  setDragVelocity(vxNorm: number, vyNorm: number) { this.character?.setDragVelocity(vxNorm, vyNorm) }
  setWalk(dir: -1 | 0 | 1, style: WalkStyle = 'feminine', speedRatio = 1) { this.character?.setWalk(dir, style, speedRatio) }
  consumeWalkDxPx() {
    if (!this.character) return 0
    const span = Math.max(0.1, this.ortho.top - this.ortho.bottom)
    const hPx = Math.max(1, this.cssH)
    return this.character.consumeStrideMeters() * (hPx / span)
  }
  expression(name: string, weight=1, durationMs=3000) { this.character?.expression(name,weight,durationMs) }
  fisheye(durationMs=2500,side:'left'|'right'='left',strength=1) {
    this.lens.trigger(durationMs,side,strength)
  }
  pointer(x: number,y: number) {
    this.setScreenPointer(x - this.canvasLeft, y - this.canvasTop)
  }
  setScreenPointer(localX: number, localY: number) {
    this.rawPointerX = localX
    this.rawPointerY = localY
    this.hasRawPointer = true
    this.updateCursorFromRaw()
  }
  private updateCursorFromRaw() {
    if (!this.hasRawPointer) return
    const spanX = Math.max(360, this.refHeightPx() * 0.95)
    const spanY = Math.max(280, this.refHeightPx() * 0.78)
    // Anchor horizontally to stable petX (never rotated eye bone -> zero feedback drift!)
    const stableHeadX = this.petX
    const stableHeadY = this.headScreenY
    this.cursor.set(
      THREE.MathUtils.clamp((this.rawPointerX - stableHeadX) / spanX, -1, 1),
      THREE.MathUtils.clamp((stableHeadY - this.rawPointerY) / spanY, -1, 1),
    )
  }
  setNormalizedPointer(nx: number, ny: number) {
    this.hasRawPointer = false
    this.cursor.set(THREE.MathUtils.clamp(nx, -1, 1), THREE.MathUtils.clamp(ny, -1, 1))
  }
  private updateHitJoints(char: VrmCharacter, camera: THREE.Camera, w: number, hPx: number) {
    const proj = (key: string, node: THREE.Object3D | null | undefined) => {
      const slot = this.hitJoints[key]
      if (!node) { slot.ok = false; return }
      node.getWorldPosition(this.scratchHit).project(camera)
      slot.x = (this.scratchHit.x * 0.5 + 0.5) * w
      slot.y = (0.5 - this.scratchHit.y * 0.5) * hPx
      slot.ok = true
    }
    const rig = char.vrm.humanoid
    this.hitJoints.head.x = this.headScreenX
    this.hitJoints.head.y = this.headScreenY
    this.hitJoints.head.ok = true
    proj('chest', rig.getRawBoneNode('chest') ?? rig.getRawBoneNode('spine'))
    proj('hips', rig.getRawBoneNode('hips'))
    proj('lArm', rig.getRawBoneNode('leftLowerArm') ?? rig.getRawBoneNode('leftUpperArm'))
    proj('lHand', rig.getRawBoneNode('leftHand'))
    proj('rArm', rig.getRawBoneNode('rightLowerArm') ?? rig.getRawBoneNode('rightUpperArm'))
    proj('rHand', rig.getRawBoneNode('rightHand'))
    proj('lKnee', rig.getRawBoneNode('leftLowerLeg'))
    proj('lFoot', rig.getRawBoneNode('leftFoot'))
    proj('rKnee', rig.getRawBoneNode('rightLowerLeg'))
    proj('rFoot', rig.getRawBoneNode('rightFoot'))
    const tail = char.getTailHitNodes()
    proj('tailA', tail.base)
    proj('tailB', tail.tip)
  }

  hitTest(x: number,y: number) {
    if (!this.character || this.paused) return false
    const lx = x - this.canvasLeft, ly = y - this.canvasTop
    if (lx < 0 || lx >= this.cssW || ly < 0 || ly >= this.cssH) return false
    if (this.lens.transitionPhase > 0.02) {
      const rr = this.peepRadiusPx + 6
      const dx = lx - this.peepCxPx, dy = ly - this.peepCyPx
      return dx * dx + dy * dy <= rr * rr
    }
    const h = Math.max(120, this.charScreenH)
    // Fast AABB early reject
    const padX = h * 0.58
    const topPad = h * (this.view === 'half' ? 0.62 : 1.12)
    const botPad = h * 0.12
    const effBottom = this.view === 'half' ? this.cssH : this.petBottomY
    if (lx < this.petX - padX || lx > this.petX + padX || ly < effBottom - topPad || ly > effBottom + botPad) {
      return false
    }
    const j = this.hitJoints
    const hitCircle = (p: { x: number; y: number; ok: boolean }, r: number) =>
      p.ok && (lx - p.x) * (lx - p.x) + (ly - p.y) * (ly - p.y) <= r * r
    const hitSeg = (a: { x: number; y: number; ok: boolean }, b: { x: number; y: number; ok: boolean }, r: number) =>
      a.ok && b.ok && distToSegmentSq(lx, ly, a.x, a.y, b.x, b.y) <= r * r
    // Head + ahoge + hair crown
    if (hitCircle(j.head, h * 0.135)) return true
    if (j.head.ok && Math.abs(lx - j.head.x) <= h * 0.10 && ly >= j.head.y - h * 0.185 && ly <= j.head.y) return true
    // Upper torso (head -> chest -> hips)
    if (hitSeg(j.head, j.chest, h * 0.095)) return true
    if (hitSeg(j.chest, j.hips, h * 0.12)) return true
    // Arms & hands
    if (hitSeg(j.chest, j.lArm, h * 0.062) || hitSeg(j.lArm, j.lHand, h * 0.055)) return true
    if (hitSeg(j.chest, j.rArm, h * 0.062) || hitSeg(j.rArm, j.rHand, h * 0.055)) return true
    // Skirt & legs & whale tail (full-body or partially visible waist)
    if (j.hips.ok) {
      const skirtMidY = j.hips.y + h * 0.16
      if (distToSegmentSq(lx, ly, j.hips.x, j.hips.y, j.hips.x, skirtMidY) <= (h * 0.155) ** 2) return true
    }
    if (this.view !== 'half') {
      if (hitSeg(j.hips, j.lKnee, h * 0.075) || hitSeg(j.lKnee, j.lFoot, h * 0.062)) return true
      if (hitSeg(j.hips, j.rKnee, h * 0.075) || hitSeg(j.rKnee, j.rFoot, h * 0.062)) return true
      if (hitSeg(j.tailA, j.tailB, h * 0.078)) return true
    }
    return false
  }
  interact(x:number,y:number) {
    if (!this.character || !this.hitTest(x,y)) return null
    const marks = this.character.facialMarks()
    const project = (v: THREE.Vector3) => {
      this.uv.copy(v).project(this.camera)
      return new THREE.Vector2(this.canvasLeft + (this.uv.x+1)*this.cssW*0.5, this.canvasTop + (1-this.uv.y)*this.cssH*0.5)
    }
    const left = project(marks.left), right = project(marks.right)
    const eye = left.clone().lerp(right,0.5)
    const sep = Math.max(3,left.distanceTo(right))
    const dx = Math.abs(x-eye.x)/sep, dy = (y-eye.y)/sep
    // Ahoge (top cowlick above head crown)
    if (dx<1.45 && dy<=-2.45 && dy>-5.2) return this.character.touch('ahoge')
    // Head pat zone
    if (dx<1.85 && dy<0 && dy>-2.45) return this.character.touch('head')
    // Cheek poke zone
    if (dx<1.35 && dy>=-0.15 && dy<1.35) return this.character.touch('cheek')
    // Whale tail touch zone (lower body / side tail protrusion)
    if (dy>=4.5 && dx>=1.6) return this.character.touch('tail')
    return null
  }
  releaseDrag() { this.character?.releaseDrag() }

  private getTargetFps(): number {
    if (this.qualityMode === 'high') return 60
    const viewSettling = Math.abs(this.viewBlend - (this.view === 'half' ? 1 : 0)) > 0.012
    const highMotion = this.speaking
      || this.lens.transitionPhase > 0.01
      || viewSettling
      || Boolean(this.character?.isDynamicMotion)
    if (this.qualityMode === 'eco') return highMotion ? 45 : 24
    return highMotion ? 60 : 30
  }

  private frame = (now: number) => {
    if (this.disposed || this.paused) return
    this.raf = requestAnimationFrame(this.frame)
    const targetFps = this.getTargetFps()
    const minInterval = (1000 / targetFps) * 0.92
    if (this.lastRenderTime > 0 && now - this.lastRenderTime < minInterval) return
    const dt = this.lastRenderTime === 0 ? 1 / 60 : (now - this.lastRenderTime) / 1000
    this.lastRenderTime = now
    this.draw(now, Math.max(0, dt))
  }

  private draw(now: number,elapsed: number) {
    const char = this.character
    if (!char) return
    const dt = Math.min(0.065,elapsed)
    this.onTick?.(dt)
    const w = Math.max(1, this.cssW)
    const hPx = Math.max(1, this.cssH)
    const screenCenter = this.petX >= w * 0.5 ? -0.80 : 0.80
    if (this.cinemaGaze) {
      // Gently direct head & eyes toward the center of the movie screen instead of idle mouse!
      const spanX = Math.max(360, this.refHeightPx() * 0.95)
      const spanY = Math.max(280, this.refHeightPx() * 0.78)
      this.cursor.set(
        THREE.MathUtils.clamp((w * 0.5 - this.petX) / spanX, -1, 1),
        THREE.MathUtils.clamp((this.headScreenY - hPx * 0.44) / spanY, -1, 1),
      )
    } else {
      // Recompute pointer offset every frame so dragging/walking/zooming/view changes NEVER leave stale gaze!
      this.updateCursorFromRaw()
    }
    char.fisheyeActive = this.lens.transitionPhase > 0.02
    char.fisheyeBlend = this.lens.amount
    char.fisheyeSculpt = this.lens.sculptWeight
    char.fisheyeCamPos.copy(this.lens.camera.position)
    char.prepare(elapsed,this.cursor,screenCenter)
    this.beforeVrmUpdate?.(elapsed)
    // Update rig/expressions/lookAt once, then apply smooth whale-tail cascade + single SpringBone step!
    char.vrm.humanoid.update()
    char.vrm.expressionManager?.update()
    char.vrm.lookAt?.update(dt)
    char.vrm.nodeConstraintManager?.update()
    char.vrm.scene.updateMatrixWorld(true)
    // Skip below-waist whale-tail physics when completely clipped offscreen in half-body peek view!
    if (!(this.view === 'half' && this.viewBlend > 0.98)) {
      char.updatePlushWhaleTail(dt)
    }
    // Run a single clean SpringBone step per frame (variable sub-steps change per-step dragForce
    // damping and collider resolution, causing hair/skirt jitter!).
    char.vrm.springBoneManager?.update(Math.min(0.033, dt))
    char.vrm.scene.updateMatrixWorld(true)
    char.sampleFootLock(dt)

    const aspect = w / hPx
    const h = char.height, b = char.bounds
    this.viewBlend = THREE.MathUtils.lerp(this.viewBlend,this.view==='half'?1:0,1-Math.exp(-7*elapsed))
    const p = this.viewBlend
    const marks = char.facialMarks()
    const eyesX = (marks.left.x + marks.right.x) * 0.5
    const eyesY = (marks.left.y + marks.right.y) * 0.5
    const eyesZ = (marks.left.z + marks.right.z) * 0.5
    // Compute exact orthographic scale so the character maintains her crisp ~500px*scale size
    // across any full-screen monitor resolution with ZERO canvas clipping during wide dances!
    const refH = this.refHeightPx()
    const mppFull = (h * 1.24) / Math.max(1, refH)
    const mppHalf = (h * 0.78) / Math.max(1, refH)
    const mpp = THREE.MathUtils.lerp(mppFull, mppHalf, p)
    const fullSpan = hPx * mpp
    // World anchor that maps exactly onto screen pixel (petX, petBottomY)
    const anchorWorldX = THREE.MathUtils.lerp(this.hipsRest.x, eyesX, p)
    const floorWorldY = THREE.MathUtils.lerp(b.min.y - h * 0.015, eyesY - h * 0.36, p)
    const anchorWorldZ = THREE.MathUtils.lerp(this.hipsRest.z, eyesZ, p)
    const effectiveBottomY = this.view === 'half' ? hPx : this.petBottomY
    // Symmetric orthographic camera shifted in world XY so (anchorWorldX, floorWorldY) lands
    // at exact CSS pixel (petX, effectiveBottomY) — feet or waist kiss the top of the taskbar!
    this.target.set(
      anchorWorldX + (w * 0.5 - this.petX) * mpp,
      floorWorldY + (effectiveBottomY - hPx * 0.5) * mpp,
      anchorWorldZ,
    )
    const camera = this.ortho
    camera.top = fullSpan * 0.5
    camera.bottom = -camera.top
    camera.right = camera.top * aspect
    camera.left = -camera.right
    camera.near = h * 0.6
    camera.far = h * 6.5
    camera.position.copy(this.target)
    camera.position.z += h * 2.9
    camera.lookAt(this.target)
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()

    // Track projected head & body anchors for accurate mouse-tracking, hit capsules, and UI positioning
    this.uv.set(eyesX, eyesY, eyesZ).project(camera)
    this.headScreenX = (this.uv.x * 0.5 + 0.5) * w
    this.headScreenY = (0.5 - this.uv.y * 0.5) * hPx
    const charScreenH = (h / Math.max(1e-5, mpp))
    this.charScreenH = charScreenH
    this.updateHitJoints(char, camera, w, hPx)
    const topY = Math.max(12, this.petBottomY - charScreenH * (p > 0.5 ? 0.52 : 1.03))
    const anchorKey = `${Math.round(this.petX)},${Math.round(topY)},${Math.round(this.petBottomY)},${Math.round(this.headScreenY)},${Math.round(w)},${Math.round(hPx)}`
    if (this.onAnchor && anchorKey !== this.lastAnchorKey) {
      this.lastAnchorKey = anchorKey
      this.onAnchor({
        centerX: this.petX,
        topY,
        bottomY: this.petBottomY,
        headY: this.headScreenY,
        charHeightPx: charScreenH,
        scale: this.petScale,
        canvasW: w,
        canvasH: hPx,
        onRightHalf: this.petX >= w * 0.5,
      })
    }

    // Center the circular fisheye peephole right over where the character stands on the full-screen stage!
    const peepR = Math.min(285 * this.petScale, Math.min(w, hPx) * 0.482)
    const peepCx = THREE.MathUtils.clamp(this.petX, peepR + 18, Math.max(peepR + 18, w - peepR - 18))
    const peepCy = THREE.MathUtils.clamp(
      this.petBottomY - Math.min(refH * 0.50, peepR + 14),
      peepR + 18,
      Math.max(peepR + 18, hPx - peepR - 18),
    )
    this.peepCxPx = peepCx
    this.peepCyPx = peepCy
    this.peepRadiusPx = peepR
    const lensViewport: LensViewport = {
      cxNdc: (peepCx / w) * 2 - 1,
      cyNdc: 1 - (peepCy / hPx) * 2,
      // Fit the 7:6 authored portrait cleanly inside the 1:1 circular peephole with breathing room for both eyes!
      peepHFrac: ((peepR * 2) / hPx) * 0.86,
      baseCenterWorld: this.peepBaseCenter.set(
        anchorWorldX + (peepCx - this.petX) * mpp,
        floorWorldY + (this.petBottomY - peepCy) * mpp,
        anchorWorldZ,
      ),
      baseDistance: h * 2.9,
    }
    this.camera = this.lens.update(now, camera, this.target, marks, char.headNormalizedNode, lensViewport)
    this.updateLensMask(marks)
    this.renderer.render(this.scene, this.camera)
  }

  private updateLensMask(marks: { left: THREE.Vector3; right: THREE.Vector3; mouth: THREE.Vector3; chin: THREE.Vector3 }) {
    const phase = THREE.MathUtils.clamp(this.lens.transitionPhase, 0, 1)
    // Keep the circular peephole at its steady target size and gently dissolve pixels
    // outside the circle as she approaches close-up — no jarring shrinking ring!
    const maskAlpha = THREE.MathUtils.smoothstep(phase, 0.42, 0.94)
    if (maskAlpha <= 0.004) {
      if (this.maskApplied) {
        this.canvas.style.maskImage = ''
        ;(this.canvas.style as CSSStyleDeclaration & { webkitMaskImage: string }).webkitMaskImage = ''
        if (this.lensRing) this.lensRing.style.opacity = '0'
        this.maskApplied = false
      }
      return
    }
    const w = Math.max(1, this.cssW)
    const h = Math.max(1, this.cssH)
    this.lensCenter.copy(marks.left).lerp(marks.right, 0.5).lerp(marks.chin, 0.34).project(this.camera)
    const cxPx = this.peepCxPx
    const cyProj = (0.5 - this.lensCenter.y * 0.5) * h
    const cyPx = THREE.MathUtils.clamp(cyProj, this.peepCyPx - 18, this.peepCyPx + 18)
    const r = this.peepRadiusPx
    const outsideAlpha = Math.max(0, 1 - maskAlpha)
    const grad = `radial-gradient(circle at ${cxPx.toFixed(1)}px ${cyPx.toFixed(1)}px, #000 ${(r - 1.8).toFixed(1)}px, rgba(0,0,0,${outsideAlpha.toFixed(3)}) ${r.toFixed(1)}px)`
    this.canvas.style.maskImage = grad
    ;(this.canvas.style as CSSStyleDeclaration & { webkitMaskImage: string }).webkitMaskImage = grad
    if (this.lensRing) {
      const d = r * 2
      this.lensRing.style.left = `${cxPx.toFixed(1)}px`
      this.lensRing.style.top = `${cyPx.toFixed(1)}px`
      this.lensRing.style.width = `${d.toFixed(1)}px`
      this.lensRing.style.height = `${d.toFixed(1)}px`
      this.lensRing.style.opacity = `${maskAlpha.toFixed(3)}`
    }
    this.maskApplied = true
    void w
  }

  dispose() {
    this.disposed = true
    ++this.pending
    cancelAnimationFrame(this.raf)
    this.resize.disconnect()
    this.character?.dispose()
    this.environment.dispose()
    this.renderer.dispose()
  }
}
