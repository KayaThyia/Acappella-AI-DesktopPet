import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { VRM } from '@pixiv/three-vrm'
import { VRMAnimationLoaderPlugin, createVRMAnimationClip, type VRMAnimation } from '@pixiv/three-vrm-animation'

export type BuiltinClipId =
  | 'idle-maid'
  | 'idle-loop'
  | 'mv-idle-akimbo'
  | 'idle-sway'
  | 'idle-sitting'
  | 'relax'
  | 'walk'
  | 'bandai-walk-feminine'
  | 'bandai-walk-happy'
  | 'bandai-walk-childish'
  | 'bandai-walk-shy'
  | 'bandai-bow-feminine'
  | 'bandai-bye-feminine'
  | 'bandai-guide-feminine'
  | 'bandai-wave-both'
  | 'bandai-raise-hands'
  | 'bandai-dance'
  | 'bandai-dance-idol'
  | 'bandai-dance-stage'
  | 'bandai-dance-gentle'
  | 'mv-spin-dance'
  | 'blush'
  | 'sleepy'
  | 'cheer'
  | 'grabbed'
  | 'look-around'
  | 'thinking'
  | 'clapping'
  | 'jump'
  | 'goodbye'

export type IdleClipId = 'idle-maid' | 'idle-loop' | 'mv-idle-akimbo' | 'idle-sway' | 'idle-sitting'

const CLIP_FILES: Record<BuiltinClipId, string> = {
  'idle-maid': 'vrma/idle-maid.vrma',
  'idle-loop': 'vrma/idle-loop.vrma',
  'mv-idle-akimbo': 'vrma/mv-idle-akimbo.vrma',
  'idle-sway': 'vrma/idle-sway.vrma',
  'idle-sitting': 'vrma/idle-sitting.vrma',
  'relax': 'vrma/relax.vrma',
  'walk': 'vrma/walk.vrma',
  'bandai-walk-feminine': 'vrma/bandai-walk-feminine.vrma',
  'bandai-walk-happy': 'vrma/bandai-walk-happy.vrma',
  'bandai-walk-childish': 'vrma/bandai-walk-childish.vrma',
  'bandai-walk-shy': 'vrma/bandai-walk-shy.vrma',
  'bandai-bow-feminine': 'vrma/bandai-bow-feminine.vrma',
  'bandai-bye-feminine': 'vrma/bandai-bye-feminine.vrma',
  'bandai-guide-feminine': 'vrma/bandai-guide-feminine.vrma',
  'bandai-wave-both': 'vrma/bandai-wave-both.vrma',
  'bandai-raise-hands': 'vrma/bandai-raise-hands.vrma',
  'bandai-dance': 'vrma/bandai-dance.vrma',
  'bandai-dance-idol': 'vrma/bandai-dance-idol.vrma',
  'bandai-dance-stage': 'vrma/bandai-dance-stage.vrma',
  'bandai-dance-gentle': 'vrma/bandai-dance-gentle.vrma',
  'mv-spin-dance': 'vrma/mv-spin-dance.vrma',
  'blush': 'vrma/blush.vrma',
  'sleepy': 'vrma/sleepy.vrma',
  'cheer': 'vrma/cheer.vrma',
  'grabbed': 'vrma/grabbed.vrma',
  'look-around': 'vrma/look-around.vrma',
  'thinking': 'vrma/thinking.vrma',
  'clapping': 'vrma/clapping.vrma',
  'jump': 'vrma/jump.vrma',
  'goodbye': 'vrma/goodbye.vrma',
}

// Keep horizontal root translation locked inside the floating window while preserving vertical bob.
function stabilizeClip(clip: THREE.AnimationClip, lockHorizontal: boolean) {
  if (!lockHorizontal) return clip
  for (const track of clip.tracks) {
    if (!track.name.endsWith('.position') || !/hips/i.test(track.name)) continue
    const vals = track.values
    if (vals.length < 3) continue
    const x0 = vals[0], z0 = vals[2]
    for (let i = 0; i < vals.length; i += 3) {
      vals[i] = x0
      vals[i + 2] = z0
    }
  }
  return clip
}

const rawCache = new Map<string, Promise<VRMAnimation>>()

function loadVrmaAsset(url: string): Promise<VRMAnimation> {
  let promise = rawCache.get(url)
  if (!promise) {
    const loader = new GLTFLoader().register(parser => new VRMAnimationLoaderPlugin(parser))
    promise = loader.loadAsync(url).then(gltf => {
      const anim = gltf.userData.vrmAnimations?.[0] as VRMAnimation | undefined
      if (!anim) throw new Error(`VRMA 文件缺少动画轨道：${url}`)
      return anim
    })
    rawCache.set(url, promise)
  }
  return promise
}

export class VrmaPlayer {
  private readonly mixer: THREE.AnimationMixer
  private readonly actions = new Map<string, THREE.AnimationAction>()
  private readonly fingerAnimated = new Map<string, boolean>()
  private readonly loading = new Map<string, Promise<THREE.AnimationAction | null>>()
  private current: THREE.AnimationAction | null = null
  private currentId: string | null = null
  private idleId: IdleClipId = 'idle-maid'
  private oneShotReturnId: string | null = null
  private oneShotActive = false
  private playToken = 0
  private disposed = false

  constructor(private readonly vrm: VRM) {
    this.mixer = new THREE.AnimationMixer(vrm.scene)
    this.mixer.addEventListener('finished', e => {
      if (this.oneShotActive && e.action === this.current) {
        this.oneShotActive = false
        const back = (this.oneShotReturnId as BuiltinClipId | null) ?? this.idleId
        this.oneShotReturnId = null
        void this.playLoop(back, 0.35, back === 'idle-sway' ? 0.62 : 1.0)
      }
    })
  }

  get active() { return this.current !== null }
  get activeId() { return this.currentId }
  get isOneShotActive() { return this.oneShotActive }
  get currentHasFingers() { return this.currentId ? (this.fingerAnimated.get(this.currentId) ?? false) : false }
  get currentIdle(): IdleClipId { return this.idleId }

  private async ensureAction(id: BuiltinClipId): Promise<THREE.AnimationAction | null> {
    if (this.disposed) return null
    const cached = this.actions.get(id)
    if (cached) return cached
    let pending = this.loading.get(id)
    if (!pending) {
      const url = new URL(CLIP_FILES[id], window.location.href).href
      pending = loadVrmaAsset(url)
        .then(anim => {
          if (this.disposed) return null
          const clip = createVRMAnimationClip(anim, this.vrm)
          // Lock horizontal root motion on walk & grabbed & idle loops so the character stays centered.
          stabilizeClip(clip, true)
          // Strip expression tracks so VRM expressionManager remains cleanly controlled by pet reactions.
          clip.tracks = clip.tracks.filter(t => !t.name.startsWith('VRMExpression_'))
          // Strip stiff/flat finger tracks on non-hand-crafted clips so our soft anime finger layer stays alive!
          const hasFingers = id === 'idle-maid' || id === 'idle-sitting'
          if (!hasFingers) {
            clip.tracks = clip.tracks.filter(t => !/(Thumb|Index|Middle|Ring|Little)(Metacarpal|Proximal|Intermediate|Distal)/i.test(t.name))
          }
          this.fingerAnimated.set(id, hasFingers)
          const action = this.mixer.clipAction(clip)
          this.actions.set(id, action)
          return action
        })
        .catch(err => {
          console.warn('VRMA 加载失败:', id, err)
          return null
        })
        .finally(() => this.loading.delete(id))
      this.loading.set(id, pending)
    }
    return pending
  }

  async preloadCore() {
    await Promise.all([
      this.ensureAction('idle-maid'),
      this.ensureAction('bandai-walk-feminine'),
      this.ensureAction('bandai-walk-happy'),
    ])
  }

  async setIdleClip(id: IdleClipId, fadeSec = 0.35) {
    this.idleId = id
    const rate = id === 'idle-sway' ? 0.62 : 1.0
    await this.playLoop(id, fadeSec, rate)
  }

  async playLoop(id: BuiltinClipId, fadeSec = 0.32, timeScale = 1.0) {
    const req = ++this.playToken
    const next = await this.ensureAction(id)
    if (!next || this.disposed || req !== this.playToken) return false
    this.oneShotActive = false
    this.oneShotReturnId = null
    next.setLoop(THREE.LoopRepeat, Infinity)
    next.clampWhenFinished = false
    next.timeScale = timeScale
    if (this.current === next) {
      next.enabled = true
      next.setEffectiveWeight(1)
      return true
    }
    next.reset()
    next.enabled = true
    next.setEffectiveWeight(1)
    next.play()
    if (this.current) {
      this.current.crossFadeTo(next, fadeSec, false)
    }
    this.current = next
    this.currentId = id
    return true
  }

  async playOnce(id: BuiltinClipId, fadeSec = 0.25, timeScale = 1.0) {
    const req = ++this.playToken
    const next = await this.ensureAction(id)
    if (!next || this.disposed || req !== this.playToken) return false
    this.oneShotReturnId = this.idleId
    this.oneShotActive = true
    next.setLoop(THREE.LoopOnce, 1)
    next.clampWhenFinished = true
    next.timeScale = timeScale
    next.reset()
    next.enabled = true
    next.setEffectiveWeight(1)
    next.play()
    if (this.current && this.current !== next) {
      this.current.crossFadeTo(next, fadeSec, false)
    }
    this.current = next
    this.currentId = id
    return true
  }

  setTimeScale(scale: number) {
    if (this.current) this.current.timeScale = scale
  }

  async playBuffer(buffer: ArrayBuffer, name: string, fadeSec = 0.3) {
    const loader = new GLTFLoader().register(parser => new VRMAnimationLoaderPlugin(parser))
    const gltf = await loader.parseAsync(buffer, '')
    const anim = gltf.userData.vrmAnimations?.[0] as VRMAnimation | undefined
    if (!anim) throw new Error(`${name} 不包含有效的 VRMA 动画数据`)
    const clip = stabilizeClip(createVRMAnimationClip(anim, this.vrm), true)
    const action = this.mixer.clipAction(clip)
    this.oneShotActive = false
    action.setLoop(THREE.LoopRepeat, Infinity)
    action.reset().setEffectiveWeight(1).play()
    if (this.current && this.current !== action) this.current.crossFadeTo(action, fadeSec, false)
    this.current = action
    this.currentId = name
    return { duration: clip.duration }
  }

  update(dt: number) {
    if (this.disposed) return
    this.mixer.update(dt)
  }

  stop() {
    this.oneShotActive = false
    this.oneShotReturnId = null
    this.mixer.stopAllAction()
    this.current = null
    this.currentId = null
  }

  dispose() {
    this.disposed = true
    this.stop()
    this.mixer.uncacheRoot(this.vrm.scene)
  }
}
