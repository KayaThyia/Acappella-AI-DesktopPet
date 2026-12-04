import * as THREE from 'three'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { VRMLoaderPlugin, VRMUtils, type VRM, type VRMHumanBoneName } from '@pixiv/three-vrm'
import type { AuthoredPortraitLens, FacialMarks } from './FisheyeLens'
import type { IdlePose, ReactionClip, WalkStyle } from '../bridge/AgentBridge'
import { VrmaPlayer } from './VrmaPlayer'

export type PetState = 'idle'|'thinking'|'coding'|'success'|'error'
export type { WalkStyle }
export type TouchRegion = 'ahoge'|'head'|'cheek'|'tail'
interface LidTrack { node: number; target: number; targetName: string; delta: number[] }
export interface CharacterManifest {
  defaultExpression?: string
  emotionMap?: Record<string,string>
  lensCalibration?: {
    chinLandmarkM?: number[]
    irisSurface?: Partial<Record<'left' | 'right', { meshCenterM?: number[] }>>
  }
  eyelidInterpolation?: { input: number[]; tracks: Record<string,LidTrack[]> }
  authoredPortraitLens?: AuthoredPortraitLens
}

async function installLids(gltf: GLTF, vrm: VRM, manifest: CharacterManifest) {
  // Optional glTF node/target indices from the character pack's two-stage eyelid calibration.
  const eyelid = manifest.eyelidInterpolation
  if (!eyelid || !Array.isArray(eyelid.input) || eyelid.input.length !== 3) return
  const middle = eyelid.input[1]
  if (!(middle>0 && middle<1)) return
  for (const [id, tracks] of Object.entries(eyelid.tracks ?? {})) {
    const exp = vrm.expressionManager?.getExpression(id)
    if (!exp || !Array.isArray(tracks)) continue
    for (const track of tracks) {
      if (!Number.isInteger(track.node) || !gltf.parser.json.nodes?.[track.node] || !Array.isArray(track.delta) || track.delta.length!==3) continue
      const node: THREE.Object3D = await gltf.parser.getDependency('node', track.node)
      const meshes: number[][] = []
      node.traverse(m => {
        if (m instanceof THREE.Mesh && m.morphTargetDictionary?.[track.targetName] === track.target && m.morphTargetInfluences) meshes.push(m.morphTargetInfluences)
      })
      exp.addBind({
        clearAppliedWeight() { for (const weights of meshes) weights[track.target] = 0 },
        applyWeight(weight) {
          const t = THREE.MathUtils.clamp(weight,0,1)
          const d = track.delta
          const delta = t<middle ? THREE.MathUtils.lerp(d[0],d[1],t/middle) : THREE.MathUtils.lerp(d[1],d[2],(t-middle)/(1-middle))
          for (const weights of meshes) weights[track.target] += delta
        },
      })
    }
  }
}

const aliases: Record<string,string[]> = {
  idle: ['neutral'], coding: ['expr_10_jidome','relaxed'], thinking: ['expr_09_thinking','relaxed'],
  success: ['expr_04_star_eyes','expr_02_fang_laugh','happy'], error: ['expr_08_scream','expr_10_jidome','surprised'],
  pout: ['expr_05_pout','angry'], tongue: ['expr_07_tongue','happy'], surprised: ['surprised'],
}

async function downscaleOversizedTextures(scene: THREE.Object3D) {
  if (typeof createImageBitmap !== 'function') return
  const seen = new Set<THREE.Texture>()
  const jobs: Promise<void>[] = []
  const isFaceTex = /face|eye|brow|iris|lash|mouth|head/i
  scene.traverse(obj => {
    if (!(obj instanceof THREE.Mesh)) return
    obj.castShadow = false
    obj.receiveShadow = false
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
    for (const mat of mats) {
      if (!mat) continue
      const matFace = isFaceTex.test(mat.name || '') || isFaceTex.test(obj.name || '')
      for (const val of Object.values(mat)) {
        if (!(val instanceof THREE.Texture) || seen.has(val)) continue
        seen.add(val)
        const img = val.image as { width?: number; height?: number; close?: () => void } | undefined
        if (!img || !img.width || !img.height) continue
        // Preserve razor-sharp 2048px on face/eye textures for fisheye close-ups, cap body/outfit textures at 1024px!
        const maxDim = (matFace || isFaceTex.test(val.name || '')) ? 2048 : 1024
        const longest = Math.max(img.width, img.height)
        if (longest <= maxDim) continue
        const scale = maxDim / longest
        const nw = Math.max(1, Math.round(img.width * scale))
        const nh = Math.max(1, Math.round(img.height * scale))
        jobs.push((async () => {
          try {
            const resized = await createImageBitmap(img as ImageBitmapSource, {
              resizeWidth: nw,
              resizeHeight: nh,
              resizeQuality: 'high',
            })
            val.image = resized
            val.needsUpdate = true
            if (typeof img.close === 'function') img.close()
          } catch {
            // Keep original texture if platform cannot resize this source
          }
        })())
      }
    }
  })
  if (jobs.length) await Promise.all(jobs)
}

export class VrmCharacter {
  static async load(url: string, manifest: CharacterManifest = {}) {
    const loader = new GLTFLoader().register(parser => new VRMLoaderPlugin(parser))
    const gltf = await loader.loadAsync(url)
    const vrm = gltf.userData.vrm as VRM|undefined
    if (!vrm) { VRMUtils.deepDispose(gltf.scene); throw new Error('所选文件缺少 VRM 人形角色扩展。') }
    try {
      VRMUtils.rotateVRM0(vrm)
      await downscaleOversizedTextures(vrm.scene)
      await installLids(gltf,vrm,manifest)
      const ch = new VrmCharacter(vrm, manifest)
      await ch.initMocap()
      return ch
    } catch (error) { VRMUtils.deepDispose(gltf.scene); throw error }
  }

  readonly bounds: THREE.Box3
  readonly height: number
  readonly vrma: VrmaPlayer
  private readonly headBone: THREE.Object3D
  private readonly headUpLocal = new THREE.Vector3()
  private readonly headRotation = new THREE.Quaternion()
  private readonly chinLocal = new THREE.Vector3()
  private readonly mouthLocal = new THREE.Vector3()
  private readonly leftLocal = new THREE.Vector3()
  private readonly rightLocal = new THREE.Vector3()
  private readonly gazeTarget = new THREE.Object3D()
  private readonly gaze = new THREE.Vector2()
  private readonly spinner: THREE.Object3D|undefined
  private readonly spinnerRest = new THREE.Quaternion()
  private readonly spinDelta = new THREE.Quaternion()
  private readonly spinAxis = new THREE.Vector3(0,1,0)
  private readonly marks: FacialMarks = { left: new THREE.Vector3(), right: new THREE.Vector3(), head: new THREE.Vector3(), up: new THREE.Vector3(), mouth: new THREE.Vector3(), chin: new THREE.Vector3() }
  private readonly weights = new Map<string,number>()
  private override: {name:string;weight:number;until:number}|null = null
  private blinkAt = 3+Math.random()*3
  private tick = 0
  private nodAt = -100
  private bounceAt = -100
  private state: PetState = 'idle'
  private idlePose: IdlePose = 'idle-maid'
  private walkDir: -1 | 0 | 1 = 0
  private walkStyle: WalkStyle = 'feminine'
  private walkSpeed = 0
  private walkOverlayBlend = 0
  private grabbed = false
  private facingYaw = 0
  private moving = false
  private prevFootL = new THREE.Vector3()
  private prevFootR = new THREE.Vector3()
  private currFootL = new THREE.Vector3()
  private currFootR = new THREE.Vector3()
  private invScene = new THREE.Matrix4()
  private lastStance: 'L' | 'R' | null = null
  private smoothStepRate = 0
  private pendingStrideM = 0
  private tailBones: Array<{ bone: THREE.Object3D; restQuat: THREE.Quaternion; yawAxis: THREE.Vector3; pitchAxis: THREE.Vector3; weight: number; t: number }> = []
  private tailYaw = 0
  private tailYawVel = 0
  private tailPitch = 0
  private tailPitchVel = 0
  private tailMidYaw = 0
  private tailMidPitch = 0
  private tailTipYaw = 0
  private tailTipPitch = 0
  private smoothHipYawVel = 0
  private smoothHipYVel = 0
  private prevHipYaw: number | null = null
  private prevHipY: number | null = null
  private smoothPelvisQuat: THREE.Quaternion | null = null
  private grabBlend = 0
  private landingTime = -1
  private dragVelX = 0
  private dragVelY = 0
  private dragPendulum = 0
  private dragPendulumVel = 0
  private headTrackBlend = 1
  private springRest: Array<{ joint: NonNullable<VRM['springBoneManager']>['joints'] extends Set<infer T> ? T : never; gravityDir: THREE.Vector3; gravityPower: number; scale: number }> = []
  private readonly tailQ1 = new THREE.Quaternion()
  private readonly tailQ2 = new THREE.Quaternion()
  private readonly tailIdentQ = new THREE.Quaternion()
  private readonly tailCancelQ = new THREE.Quaternion()
  private readonly tailInvParentQ = new THREE.Quaternion()
  private readonly tailParentQ = new THREE.Quaternion()
  private readonly hipWorldPos = new THREE.Vector3()
  private readonly hipWorldQuat = new THREE.Quaternion()
  private readonly hipFwd = new THREE.Vector3()
  private readonly headFwd = new THREE.Vector3()
  private readonly headNormQuat = new THREE.Quaternion()
  private readonly eyeMid = new THREE.Vector3()
  private readonly neutralGazePos = new THREE.Vector3()
  private readonly windDir = new THREE.Vector3()
  private readonly hipsNormRestPos = new THREE.Vector3()
  private readonly trackEuler = new THREE.Euler(0, 0, 0, 'YXZ')
  private readonly trackQuat = new THREE.Quaternion()
  private readonly prevAdditiveInv = new Map<VRMHumanBoneName, THREE.Quaternion>()
  private readonly additivePool = new Map<VRMHumanBoneName, THREE.Quaternion>()
  private readonly additiveScratchInv = new THREE.Quaternion()
  private readonly cachedFingerHands: Array<{
    sign: number
    phaseOffset: number
    thumbMeta: THREE.Object3D | null
    thumbProx: THREE.Object3D | null
    thumbDist: THREE.Object3D | null
    fingers: Array<{ prox: THREE.Object3D | null; inter: THREE.Object3D | null; dist: THREE.Object3D | null }>
  }> = []
  fisheyeActive = false
  fisheyeBlend = 0
  fisheyeSculpt = 0
  readonly fisheyeCamPos = new THREE.Vector3()

  get headNormalizedNode() {
    return this.vrm.humanoid.getNormalizedBoneNode('head') ?? this.headBone
  }

  get isDynamicMotion() {
    return this.moving
      || this.grabbed
      || this.grabBlend > 0.01
      || this.landingTime >= 0
      || this.walkDir !== 0
      || (this.tick - this.bounceAt) < 1.05
      || this.vrma.isOneShotActive
      || this.isDanceClip(this.vrma.activeId)
      || Math.abs(this.dragPendulum) > 0.004
  }

  getTailHitNodes(): { base: THREE.Object3D | null; tip: THREE.Object3D | null } {
    if (!this.tailBones.length) return { base: null, tip: null }
    return {
      base: this.tailBones[0]?.bone ?? null,
      tip: this.tailBones[this.tailBones.length - 1]?.bone ?? null,
    }
  }

  private constructor(readonly vrm: VRM, private readonly manifest: CharacterManifest) {
    this.vrma = new VrmaPlayer(vrm)
    const rig = vrm.humanoid
    this.headBone = rig.getRawBoneNode('head') ?? vrm.scene
    rig.getNormalizedBoneNode('hips')?.position && this.hipsNormRestPos.copy(rig.getNormalizedBoneNode('hips')!.position)
    this.spinner = vrm.scene.getObjectByName('FX_LoadingSpinner')
    if (this.spinner) this.spinnerRest.copy(this.spinner.quaternion)
    if (vrm.lookAt) vrm.lookAt.target = this.gazeTarget
    vrm.scene.updateMatrixWorld(true)
    const bindToHead = this.headBone.matrixWorld.clone().invert().multiply(vrm.scene.matrixWorld)
    this.headUpLocal.set(0,1,0).transformDirection(bindToHead)
    this.fallbackPose(0)
    rig.update()
    vrm.scene.updateMatrixWorld(true)
    // Compute once from actual skinned vertices. Bind-pose bounding spheres include
    // out-of-use facial props and horizontal T-pose arms on some exporters.
    this.bounds = new THREE.Box3().setFromObject(vrm.scene,true)
    this.height = Math.max(0.10,this.bounds.max.y-this.bounds.min.y)
    const head = this.headBone.getWorldPosition(this.marks.head)
    const estimated = new THREE.Vector3(0,0.055,0.055).multiplyScalar(this.height).add(head)
    this.leftLocal.copy(estimated)
    this.rightLocal.copy(estimated)
    this.leftLocal.x += this.height*0.024
    this.rightLocal.x -= this.height*0.024
    rig.getRawBoneNode('leftEye')?.getWorldPosition(this.leftLocal)
    rig.getRawBoneNode('rightEye')?.getWorldPosition(this.rightLocal)
    const middle = this.leftLocal.clone().lerp(this.rightLocal,0.5)
    const sep = Math.max(this.height*0.025,this.leftLocal.distanceTo(this.rightLocal))
    const chin = manifest.lensCalibration?.chinLandmarkM
    if (chin?.length===3 && chin.every(Number.isFinite)) this.chinLocal.fromArray(chin).applyMatrix4(vrm.scene.matrixWorld)
    else this.chinLocal.copy(middle).add(new THREE.Vector3(0,-sep*1.1,sep*0.25))
    this.mouthLocal.copy(middle).lerp(this.chinLocal,0.72)
    this.mouthLocal.z += sep*0.11
    for (const landmark of [this.leftLocal,this.rightLocal,this.mouthLocal,this.chinLocal]) this.headBone.worldToLocal(landmark)
    // The lens profile measures iris surfaces, which lie in front of the eye-bone pivots.
    for (const [side,dst] of [['left',this.leftLocal],['right',this.rightLocal]] as const) {
      const center = manifest.lensCalibration?.irisSurface?.[side]?.meshCenterM
      if (center?.length === 3 && center.every(Number.isFinite)) dst.fromArray(center).applyMatrix4(bindToHead)
    }
    if (chin?.length === 3 && chin.every(Number.isFinite)) this.chinLocal.fromArray(chin).applyMatrix4(bindToHead)
    this.gazeTarget.position.copy(middle)
    this.gazeTarget.position.z += this.height*2
    this.gazeTarget.updateMatrixWorld()
    // Prevent Three.js bind-pose bounding-sphere frustum culling from ever dropping morphed iris/eye
    // meshes during extreme 8cm close-up fisheye shots.
    vrm.scene.traverse(obj => {
      if (obj instanceof THREE.Mesh) obj.frustumCulled = false
    })
    // Ensure screen-plane pendulum swing (rotation.z) stays in screen space even when turned 3/4 sideways.
    vrm.scene.rotation.order = 'ZXY'
    for (const side of ['left', 'right'] as const) {
      this.cachedFingerHands.push({
        sign: side === 'left' ? -1 : 1,
        phaseOffset: side === 'left' ? 0 : 1.4,
        thumbMeta: rig.getNormalizedBoneNode((side + 'ThumbMetacarpal') as VRMHumanBoneName),
        thumbProx: rig.getNormalizedBoneNode((side + 'ThumbProximal') as VRMHumanBoneName),
        thumbDist: rig.getNormalizedBoneNode((side + 'ThumbDistal') as VRMHumanBoneName),
        fingers: (['Index', 'Middle', 'Ring', 'Little'] as const).map(finger => ({
          prox: rig.getNormalizedBoneNode((side + finger + 'Proximal') as VRMHumanBoneName),
          inter: rig.getNormalizedBoneNode((side + finger + 'Intermediate') as VRMHumanBoneName),
          dist: rig.getNormalizedBoneNode((side + finger + 'Distal') as VRMHumanBoneName),
        })),
      })
    }
    this.softenTailSprings()
  }

  private softenTailSprings() {
    const manager = this.vrm.springBoneManager
    if (!manager) return
    const allJoints = Array.from(manager.joints)
    const isTail = (name: string) => /WhaleTail|WhaleFlukes/i.test(name)
    const tailJoints = allJoints.filter(j => isTail(j.bone?.name ?? '') || isTail(j.child?.name ?? ''))
    // Cache rest gravity for all hair/skirt/ribbon SpringBones so window drag wind can sway them smoothly!
    this.springRest = allJoints
      .filter(j => !tailJoints.includes(j))
      .map(joint => {
        const nm = joint.bone?.name ?? ''
        const isHairOrSkirt = /Hair|Skirt|Ribbon|Bow/i.test(nm)
        return {
          joint,
          gravityDir: joint.settings.gravityDir.clone(),
          gravityPower: joint.settings.gravityPower,
          scale: isHairOrSkirt ? 1.0 : 0.4,
        }
      })
    if (!tailJoints.length) return
    const order = (name: string) => {
      if (/flukes/i.test(name)) return 999
      const m = name.match(/(\d+)/)
      return m ? parseInt(m[1], 10) : 500
    }
    tailJoints.sort((a, b) => order(a.bone.name) - order(b.bone.name))
    // Detach all whale-tail segments via official deleteJoint() AND restore matrixAutoUpdate = true!
    // (VRMSpringBoneJoint's constructor sets bone.matrixAutoUpdate = false, which otherwise freezes the tail!)
    for (const j of tailJoints) {
      manager.deleteJoint(j)
      j.bone.matrixAutoUpdate = true
      if (j.child) j.child.matrixAutoUpdate = true
    }
    this.vrm.scene.updateMatrixWorld(true)
    const n = tailJoints.length
    const last = Math.max(1, n - 1)
    const rawWeights = tailJoints.map((_, i) => 0.45 + 1.15 * Math.pow(i / last, 1.15))
    const weightSum = rawWeights.reduce((a, b) => a + b, 0) || 1
    const worldUp = new THREE.Vector3(0, 1, 0)
    const invParent = new THREE.Quaternion()
    const boneWorldQ = new THREE.Quaternion()
    const boneDirW = new THREE.Vector3()
    const sideAxisW = new THREE.Vector3()
    this.tailBones = tailJoints.map((j, i) => {
      const bone = j.bone
      const parent = bone.parent
      if (parent) parent.getWorldQuaternion(invParent).invert()
      else invParent.identity()
      bone.getWorldQuaternion(boneWorldQ)
      boneDirW.set(0, 1, 0).applyQuaternion(boneWorldQ).normalize()
      // Horizontal wag rotates around world +Y expressed in parent-local frame
      const yawAxis = worldUp.clone().applyQuaternion(invParent).normalize()
      // Vertical soft bounce rotates around horizontal axis perpendicular to tail segment
      sideAxisW.crossVectors(boneDirW, worldUp)
      if (sideAxisW.lengthSq() < 1e-4) sideAxisW.set(1, 0, 0)
      else sideAxisW.normalize()
      const pitchAxis = sideAxisW.clone().applyQuaternion(invParent).normalize()
      return {
        bone,
        restQuat: bone.quaternion.clone(),
        yawAxis,
        pitchAxis,
        weight: rawWeights[i] / weightSum,
        t: i / last,
      }
    })
  }

  updatePlushWhaleTail(dt: number) {
    if (!this.tailBones.length) return
    const stepDt = Math.min(0.05, Math.max(0.001, dt))
    const hips = this.vrm.humanoid.getRawBoneNode('hips')
    let rawYawVel = 0
    let rawYVel = 0
    if (hips) {
      hips.getWorldPosition(this.hipWorldPos)
      hips.getWorldQuaternion(this.hipWorldQuat)
      this.hipFwd.set(0, 0, 1).applyQuaternion(this.hipWorldQuat)
      const yaw = Math.atan2(this.hipFwd.x, this.hipFwd.z)
      if (this.prevHipYaw !== null && this.prevHipY !== null) {
        let dyaw = yaw - this.prevHipYaw
        if (dyaw > Math.PI) dyaw -= Math.PI * 2
        if (dyaw < -Math.PI) dyaw += Math.PI * 2
        rawYawVel = THREE.MathUtils.clamp(dyaw / stepDt, -7, 7)
        rawYVel = THREE.MathUtils.clamp((this.hipWorldPos.y - this.prevHipY) / stepDt, -2.5, 2.5)
      }
      this.prevHipYaw = yaw
      this.prevHipY = this.hipWorldPos.y
    }
    // Strong low-pass filtering rejects 30fps mocap keyframe velocity corners & variable-dt noise (zero micro-jitter!).
    const velSmooth = 1 - Math.exp(-stepDt * 4.5)
    this.smoothHipYawVel = THREE.MathUtils.lerp(this.smoothHipYawVel, rawYawVel, velSmooth)
    this.smoothHipYVel = THREE.MathUtils.lerp(this.smoothHipYVel, rawYVel, velSmooth)

    // Pelvis tremor isolation: smoothly track hips world rotation so 30Hz mocap pelvis micro-quiver
    // never amplifies down the 1.15m whale tail lever arm into fluke jitter!
    let hasRootCancel = false
    if (hips && this.tailBones.length) {
      if (!this.smoothPelvisQuat) {
        this.smoothPelvisQuat = this.hipWorldQuat.clone()
      } else {
        this.smoothPelvisQuat.slerp(this.hipWorldQuat, 1 - Math.exp(-stepDt * 4.2))
      }
      // World-space residual tremor = smoothPelvis * inv(rawPelvis)
      this.tailCancelQ.copy(this.hipWorldQuat).invert().premultiply(this.smoothPelvisQuat)
      if (this.tailCancelQ.w < 0) this.tailCancelQ.set(-this.tailCancelQ.x, -this.tailCancelQ.y, -this.tailCancelQ.z, -this.tailCancelQ.w)
      const angle = 2 * Math.acos(THREE.MathUtils.clamp(this.tailCancelQ.w, -1, 1))
      if (angle > 0.24) {
        this.tailCancelQ.slerp(new THREE.Quaternion(), 1 - 0.24 / angle)
      }
      const rootParent = this.tailBones[0].bone.parent
      if (rootParent) {
        rootParent.getWorldQuaternion(this.tailParentQ)
        this.tailInvParentQ.copy(this.tailParentQ).invert()
        // Convert world delta rotation into rootParent local frame: inv(P) * deltaW * P
        this.tailCancelQ.premultiply(this.tailInvParentQ).multiply(this.tailParentQ)
        hasRootCancel = true
      }
    }

    // Overdamped velvet spring normally (zeta=1.06), switching smoothly to a lively hanging pendulum
    // (zeta=0.45) when lifted so the drooping whale tail clearly swings with mouse drag motion!
    const g = this.grabBlend
    const dragYawDrive = THREE.MathUtils.clamp(-this.dragVelX * THREE.MathUtils.lerp(0.14, 0.55, g), -0.95, 0.95)
    // Because lifted pose faces ~-55 deg sideways, horizontal screen drag (dragVelX) swings the drooping tail visibly in BOTH pitch & yaw!
    const dragPitchDrive = THREE.MathUtils.clamp(
      this.dragVelY * THREE.MathUtils.lerp(0.10, 0.28, g) - this.dragVelX * 0.34 * g * Math.sign(this.facingYaw || -1),
      -0.65,
      0.65
    )
    const grabChainDroop = -0.22 * g
    const yawLim = THREE.MathUtils.lerp(0.56, 1.05, g)
    const pitchMin = THREE.MathUtils.lerp(-0.26, -0.78, g)
    const pitchMax = THREE.MathUtils.lerp(0.26, 0.55, g)
    const targetYaw = THREE.MathUtils.clamp(-this.smoothHipYawVel * 0.12 + dragYawDrive, -yawLim, yawLim)
    const targetPitch = THREE.MathUtils.clamp(-this.smoothHipYVel * 0.11 + dragPitchDrive + grabChainDroop, pitchMin, pitchMax)
    const omegaY = THREE.MathUtils.lerp(2.6, 4.4, g)
    const zetaY = THREE.MathUtils.lerp(1.06, 0.45, g)
    const accY = omegaY * omegaY * (targetYaw - this.tailYaw) - 2 * zetaY * omegaY * this.tailYawVel
    this.tailYawVel += accY * stepDt
    this.tailYaw = THREE.MathUtils.clamp(this.tailYaw + this.tailYawVel * stepDt, -yawLim - 0.1, yawLim + 0.1)
    const omegaP = THREE.MathUtils.lerp(3.0, 4.6, g)
    const zetaP = THREE.MathUtils.lerp(1.06, 0.48, g)
    const accP = omegaP * omegaP * (targetPitch - this.tailPitch) - 2 * zetaP * omegaP * this.tailPitchVel
    this.tailPitchVel += accP * stepDt
    this.tailPitch = THREE.MathUtils.clamp(this.tailPitch + this.tailPitchVel * stepDt, pitchMin - 0.1, pitchMax + 0.1)

    // Pure time-continuous 3-stage cascade (root -> mid -> tip) for silky follow-through with ZERO frame-stepping!
    const midAlpha = 1 - Math.exp(-stepDt * THREE.MathUtils.lerp(4.0, 6.5, g))
    const tipAlpha = 1 - Math.exp(-stepDt * THREE.MathUtils.lerp(2.8, 5.2, g))
    this.tailMidYaw = THREE.MathUtils.lerp(this.tailMidYaw, this.tailYaw, midAlpha)
    this.tailMidPitch = THREE.MathUtils.lerp(this.tailMidPitch, this.tailPitch, midAlpha)
    this.tailTipYaw = THREE.MathUtils.lerp(this.tailTipYaw, this.tailMidYaw, tipAlpha)
    this.tailTipPitch = THREE.MathUtils.lerp(this.tailTipPitch, this.tailMidPitch, tipAlpha)

    const isActive = this.walkDir !== 0 || this.isDanceClip(this.vrma.activeId)
    const swimAmp = (isActive ? 0.16 : 0.10) * (1 - 0.65 * g)
    const swimFreq = isActive ? 1.45 : 0.95
    // Natural downward gravity hang when lifted (-0.34 rad root droop + soft 0.38*g curve uncoil)
    // so the whole tail visibly hangs downward & swings widely while keeping the fluke inside the frame!
    const rootDroop = -0.34 * g
    const rootSwingPitch = (this.tailPitch - grabChainDroop) * 0.50 * g
    const rootSwingYaw = this.tailYaw * 0.55 * g

    for (let idx = 0; idx < this.tailBones.length; idx++) {
      const seg = this.tailBones[idx]
      const u = seg.t
      const inv = 1 - u
      const bendYaw = inv * inv * this.tailYaw + 2 * inv * u * this.tailMidYaw + u * u * this.tailTipYaw
      const bendPitch = inv * inv * this.tailPitch + 2 * inv * u * this.tailMidPitch + u * u * this.tailTipPitch
      const waveYaw = Math.sin(this.tick * swimFreq - u * 1.8) * swimAmp
      const wavePitch = Math.cos(this.tick * swimFreq * 0.8 - u * 1.5) * (swimAmp * 0.32)
      const totalYaw = THREE.MathUtils.clamp(bendYaw + waveYaw, -yawLim - 0.15, yawLim + 0.15)
      const totalPitch = THREE.MathUtils.clamp(bendPitch + wavePitch, pitchMin - 0.12, pitchMax + 0.12)
      const segYaw = totalYaw * seg.weight + (idx === 0 ? rootSwingYaw : 0)
      const segPitch = totalPitch * seg.weight + (idx === 0 ? rootDroop + rootSwingPitch : 0)
      this.tailQ1.setFromAxisAngle(seg.yawAxis, segYaw)
      this.tailQ2.setFromAxisAngle(seg.pitchAxis, segPitch)
      seg.bone.quaternion.copy(seg.restQuat)
      if (idx > 0 && g > 0.005) {
        seg.bone.quaternion.slerp(this.tailIdentQ, 0.38 * g)
      }
      seg.bone.quaternion.premultiply(this.tailQ2).premultiply(this.tailQ1)
      if (idx === 0 && hasRootCancel) {
        seg.bone.quaternion.premultiply(this.tailCancelQ)
      }
      seg.bone.updateMatrix()
    }
  }

  setDragVelocity(vxNorm: number, vyNorm: number) {
    // Incoming screen-space drag velocity (normalized roughly to [-6, 6])
    this.dragVelX = THREE.MathUtils.lerp(this.dragVelX, THREE.MathUtils.clamp(vxNorm, -6, 6), 0.45)
    this.dragVelY = THREE.MathUtils.lerp(this.dragVelY, THREE.MathUtils.clamp(vyNorm, -6, 6), 0.45)
  }

  private applyDragSpringInertia(dt: number) {
    // Decay drag velocity smoothly toward 0 when mouse stops moving
    const decay = Math.exp(-dt * 8.5)
    this.dragVelX *= decay
    this.dragVelY *= decay
    const speed = Math.hypot(this.dragVelX, this.dragVelY)
    if (!this.springRest.length) return
    if (speed < 0.02) {
      for (const s of this.springRest) {
        s.joint.settings.gravityDir.copy(s.gravityDir)
        s.joint.settings.gravityPower = s.gravityPower
      }
      return
    }
    // Inertial wind opposes window acceleration/velocity (moving right pushes hair & skirt left!)
    const windPower = THREE.MathUtils.clamp(speed * 0.085, 0, 0.36)
    this.windDir.set(-this.dragVelX, this.dragVelY - 0.6, 0.08).normalize()
    for (const s of this.springRest) {
      s.joint.settings.gravityDir.copy(s.gravityDir).lerp(this.windDir, Math.min(0.92, windPower * 2.5 * s.scale)).normalize()
      s.joint.settings.gravityPower = s.gravityPower + windPower * s.scale
    }
  }

  private isDanceClip(id: string | null) {
    return id === 'mv-spin-dance'
      || id === 'bandai-dance'
      || id === 'bandai-dance-idol'
      || id === 'bandai-dance-stage'
      || id === 'bandai-dance-gentle'
  }

  private idleRate(pose: IdlePose = this.idlePose) {
    return pose === 'idle-sway' ? 0.62 : 1.0
  }

  async initMocap() {
    await this.vrma.preloadCore()
    const ok = await this.vrma.playLoop(this.idlePose, 0.05, this.idleRate())
    if (ok) {
      this.vrma.update(1 / 60)
      this.vrm.humanoid.update()
      this.vrm.scene.updateMatrixWorld(true)
    }
  }

  get motionActive() { return this.moving }
  set motionActive(value: boolean) {
    if (value !== this.moving) {
      this.vrm.humanoid.resetNormalizedPose()
      this.vrm.expressionManager?.resetValues()
      this.weights.clear()
      this.moving = value
      if (!value) void this.vrma.playLoop(this.idlePose, 0.3, this.idleRate())
    }
  }
  setState(state: PetState) {
    this.state = state
    this.override = null
    if (state === 'success') {
      this.bounceAt = this.tick
      if (!this.moving && !this.grabbed && this.walkDir === 0) {
        void this.vrma.playOnce(Math.random() < 0.5 ? 'clapping' : 'jump', 0.25)
      }
    } else if (state === 'thinking') {
      if (!this.moving && !this.grabbed && this.walkDir === 0) {
        void this.vrma.playOnce('thinking', 0.3)
      }
    }
  }
  setIdlePose(pose: IdlePose) {
    this.idlePose = pose
    if (!this.moving && !this.grabbed && this.walkDir === 0) {
      void this.vrma.setIdleClip(pose, 0.38)
    }
  }
  playReaction(clip: ReactionClip) {
    if (this.moving || this.grabbed || this.walkDir !== 0) return
    void this.vrma.playOnce(clip, 0.28)
  }
  setGrabbed(value: boolean) {
    if (this.grabbed === value) return
    this.grabbed = value
    if (this.moving) return
    if (value) {
      this.walkDir = 0
      this.landingTime = -1
      const moods = ['surprised', 'expr_06_teary', 'expr_05_pout'] as const
      this.expression(moods[Math.floor(Math.random() * moods.length)], 0.88, 3600)
      void this.vrma.playLoop('idle-loop', 0.20)
    } else {
      this.bounceAt = this.tick
      this.landingTime = 0
      // Soft downward inertia kick on hair, skirt & whale tail as she settles onto the taskbar!
      this.dragVelY = Math.max(this.dragVelY, 2.4)
      void this.vrma.playLoop(this.idlePose, 0.28, this.idleRate())
    }
  }
  private walkClipFor(style: WalkStyle) {
    if (style === 'happy') return 'bandai-walk-happy' as const
    if (style === 'childish') return 'bandai-walk-childish' as const
    if (style === 'shy') return 'bandai-walk-shy' as const
    return 'bandai-walk-feminine' as const
  }

  setWalk(dir: -1 | 0 | 1, style: WalkStyle = 'feminine', speedRatio = 1) {
    const prevDir = this.walkDir
    const prevStyle = this.walkStyle
    this.walkDir = dir
    this.walkStyle = style
    this.walkSpeed = dir === 0 ? 0 : THREE.MathUtils.clamp(speedRatio, 0.3, 1.3)
    if (this.moving || this.grabbed) return
    const clipId = this.walkClipFor(style)
    const baseRate = style === 'childish' ? 1.02
      : style === 'happy' ? 1.00
      : style === 'shy' ? 0.88
      : style === 'behind-back' ? 0.82
      : 0.94
    if (dir !== 0) {
      const rate = baseRate * Math.max(0.45, this.walkSpeed)
      if (prevDir === 0 || prevStyle !== style || this.vrma.activeId !== clipId) {
        this.lastStance = null
        this.smoothStepRate = 0
        void this.vrma.playLoop(clipId, 0.34, rate)
      } else {
        this.vrma.setTimeScale(rate)
      }
    } else if (prevDir !== 0) {
      this.lastStance = null
      this.smoothStepRate = 0
      void this.vrma.playLoop(this.idlePose, 0.38, this.idleRate())
    }
  }

  sampleFootLock(dt: number) {
    this.pendingStrideM = 0
    const isWalkClip = !!this.vrma.activeId && (this.vrma.activeId === 'walk' || this.vrma.activeId.startsWith('bandai-walk-'))
    if (this.moving || this.grabbed || this.walkDir === 0 || !isWalkClip) {
      this.lastStance = null
      return
    }
    const fL = this.vrm.humanoid.getRawBoneNode('leftFoot')
    const fR = this.vrm.humanoid.getRawBoneNode('rightFoot')
    if (!fL || !fR) return
    this.invScene.copy(this.vrm.scene.matrixWorld).invert()
    fL.getWorldPosition(this.currFootL).applyMatrix4(this.invScene)
    fR.getWorldPosition(this.currFootR).applyMatrix4(this.invScene)
    const stance: 'L' | 'R' = this.currFootL.y <= this.currFootR.y ? 'L' : 'R'
    let rawBackM = 0
    if (this.lastStance === stance && dt > 0.0001) {
      const prevZ = stance === 'L' ? this.prevFootL.z : this.prevFootR.z
      const currZ = stance === 'L' ? this.currFootL.z : this.currFootR.z
      // Planted stance foot slides backward (-Z in character space) during in-place mocap.
      const deltaBack = prevZ - currZ
      if (deltaBack > 0 && deltaBack < 0.09) {
        rawBackM = deltaBack
        const instRate = deltaBack / dt
        this.smoothStepRate = this.smoothStepRate > 0
          ? THREE.MathUtils.lerp(this.smoothStepRate, instRate, 0.35)
          : instRate
      } else {
        rawBackM = this.smoothStepRate * dt
      }
    } else if (this.smoothStepRate > 0) {
      rawBackM = this.smoothStepRate * dt
    }
    this.prevFootL.copy(this.currFootL)
    this.prevFootR.copy(this.currFootR)
    this.lastStance = stance
    this.pendingStrideM = rawBackM * Math.sin(Math.abs(this.facingYaw)) * this.walkDir
  }

  consumeStrideMeters() {
    const v = this.pendingStrideM
    this.pendingStrideM = 0
    return v
  }
  private resolve(name: string) {
    return [this.manifest.emotionMap?.[name],name,...(aliases[name] ?? [])].find(s => s && this.vrm.expressionManager?.getExpression(s))
  }
  expression(name: string, weight = 1, durationMs = 3000) {
    if (name === 'neutral') {
      this.override = null
      this.state = 'idle'
      return
    }
    const expr = this.resolve(name)
    if (expr) this.override = { name:expr, weight:THREE.MathUtils.clamp(weight,0,1), until:performance.now()+durationMs }
  }
  releaseDrag() { this.setGrabbed(false) }
  touch(region: TouchRegion) {
    this.nodAt = this.tick
    if (region === 'ahoge') {
      this.bounceAt = this.tick
      if (Math.random() < 0.5) { this.expression('surprised', 0.9, 1800); return '哎呀！呆毛是深海信号接收器，别乱扯！' }
      this.expression('expr_04_star_eyes', 1, 2000); return '叮！呆毛雷达收到了一条神秘电波。'
    }
    if (region === 'tail') {
      this.bounceAt = this.tick
      if (Math.random() < 0.5) { this.expression('pout', 1, 2000); return '哇！鲸鱼尾很敏感的，不许偷袭尾巴！' }
      this.expression('expr_08_scream', 0.85, 1800); return '咿呀！再捏尾巴我就贴脸盯着你看了哦！'
    }
    if (region==='head') { this.expression('happy',1,1600); return '嘿嘿，再摸一下？' }
    if (Math.random()<0.5) { this.expression('pout',1,1600); return '唔，脸颊都被戳圆啦。' }
    this.expression('tongue',1,1600)
    return '略，抓不到我！'
  }
  private applyWalkStyleOverlay(blend: number) {
    if (this.walkStyle !== 'behind-back') return
    const blendBone = (id: VRMHumanBoneName, x: number, y: number, z: number, k = blend) => {
      const node = this.vrm.humanoid.getNormalizedBoneNode(id)
      if (!node) return
      node.rotation.x = THREE.MathUtils.lerp(node.rotation.x, x, k)
      node.rotation.y = THREE.MathUtils.lerp(node.rotation.y, y, k)
      node.rotation.z = THREE.MathUtils.lerp(node.rotation.z, z, k)
    }
    const addBone = (id: VRMHumanBoneName, dx: number, dy: number, dz: number, k = blend) => {
      const node = this.vrm.humanoid.getNormalizedBoneNode(id)
      if (!node) return
      node.rotation.x += dx * k
      node.rotation.y += dy * k
      node.rotation.z += dz * k
    }
    // Carefree anime stroll on top of real Bandai feminine walk:
    // hands clasped cleanly behind the lower back + gentle playful forward shoe kick!
    const sway = Math.sin(this.tick * 3.4)
    blendBone('leftShoulder', 0.04, 0.22, -0.08)
    blendBone('rightShoulder', 0.04, -0.22, 0.08)
    blendBone('leftUpperArm', 0.62, -1.42, -1.12)
    blendBone('rightUpperArm', 0.62, 1.42, 1.12)
    blendBone('leftLowerArm', 0.0, -0.98, 0.0)
    blendBone('rightLowerArm', 0.0, 0.98, 0.0)
    blendBone('leftHand', 0.0, -0.18, 0.12)
    blendBone('rightHand', 0.0, 0.18, -0.12)
    addBone('spine', 0.055, 0, 0.025 * sway)
    addBone('chest', 0.035, 0, 0.02 * sway)
    addBone('head', -0.04, 0.05 * sway, 0.09 * sway)
    const lUl = this.vrm.humanoid.getNormalizedBoneNode('leftUpperLeg')
    const rUl = this.vrm.humanoid.getNormalizedBoneNode('rightUpperLeg')
    const lLl = this.vrm.humanoid.getNormalizedBoneNode('leftLowerLeg')
    const rLl = this.vrm.humanoid.getNormalizedBoneNode('rightLowerLeg')
    const lFt = this.vrm.humanoid.getNormalizedBoneNode('leftFoot')
    const rFt = this.vrm.humanoid.getNormalizedBoneNode('rightFoot')
    if (lUl && lLl && lFt) {
      const fwdL = THREE.MathUtils.clamp(-lUl.rotation.x / 0.28, 0, 1)
      lUl.rotation.x -= 0.15 * fwdL * blend
      lLl.rotation.x *= (1 - 0.52 * fwdL * blend)
      lFt.rotation.x -= 0.14 * fwdL * blend
    }
    if (rUl && rLl && rFt) {
      const fwdR = THREE.MathUtils.clamp(-rUl.rotation.x / 0.28, 0, 1)
      rUl.rotation.x -= 0.15 * fwdR * blend
      rLl.rotation.x *= (1 - 0.52 * fwdR * blend)
      rFt.rotation.x -= 0.14 * fwdR * blend
    }
  }

  private applyKittenGrabPose(blend: number) {
    // Use pure Quaternion.slerp (NEVER Euler component lerp!) so grabbing from sitting, walking,
    // or 360-deg spinning can NEVER hit Euler wraparound and crumple the legs together!
    const slerpBone = (id: VRMHumanBoneName, x: number, y: number, z: number, k = blend) => {
      const node = this.vrm.humanoid.getNormalizedBoneNode(id)
      if (!node) return
      this.trackEuler.set(x, y, z, 'XYZ')
      this.trackQuat.setFromEuler(this.trackEuler)
      node.quaternion.slerp(this.trackQuat, k)
    }
    // Gently pull hips translation back to rest standing hip height (NOT 0!) so sitting grab lifts cleanly!
    const hipsNode = this.vrm.humanoid.getNormalizedBoneNode('hips')
    if (hipsNode && this.hipsNormRestPos.y > 0.1) {
      hipsNode.position.lerp(this.hipsNormRestPos, blend)
    }
    // 3/4 oblique side-view "lifted from the upper back / collar" dangle pose:
    // torso gracefully tilted forward, head peeking shyly back at viewer, arms & legs hanging limply downward!
    const dangle = Math.sin(this.tick * 2.9)
    const sway = THREE.MathUtils.clamp(-this.dragPendulum * 1.15, -0.28, 0.28)
    slerpBone('hips', 0.30, 0, sway * 0.18)
    slerpBone('spine', 0.16, 0, sway * 0.16)
    slerpBone('chest', 0.12, 0, sway * 0.12)
    slerpBone('neck', -0.18, 0.18, 0.05)
    slerpBone('head', -0.20, 0.30, 0.09 + 0.04 * dangle)
    slerpBone('leftShoulder', -0.06, -0.10, 0.16)
    slerpBone('rightShoulder', -0.06, 0.10, -0.16)
    slerpBone('leftUpperArm', -0.54 + 0.05 * dangle - sway * 0.35, 0.06, -1.36)
    slerpBone('rightUpperArm', -0.50 - 0.05 * dangle - sway * 0.35, -0.06, 1.36)
    slerpBone('leftLowerArm', -0.08, -0.14, 0.0)
    slerpBone('rightLowerArm', -0.08, 0.14, 0.0)
    slerpBone('leftHand', 0.0, 0.0, -0.16)
    slerpBone('rightHand', 0.0, 0.0, 0.16)
    // Keep thighs cleanly separated & hanging straight down under gravity (zero crossing or tucking!)
    slerpBone('leftUpperLeg', -0.24 + 0.04 * dangle - sway * 0.22, 0.02, 0.05)
    slerpBone('rightUpperLeg', -0.34 - 0.04 * dangle - sway * 0.22, -0.02, -0.05)
    slerpBone('leftLowerLeg', 0.22 + 0.04 * dangle, 0, 0)
    slerpBone('rightLowerLeg', 0.34 - 0.04 * dangle, 0, 0)
    slerpBone('leftFoot', 0.44, 0, 0)
    slerpBone('rightFoot', 0.48, 0, 0)
  }

  private addBoneDelta(id: VRMHumanBoneName, qDelta: THREE.Quaternion) {
    const node = this.vrm.humanoid.getNormalizedBoneNode(id)
    if (!node) return
    node.quaternion.multiply(qDelta)
    this.additiveScratchInv.copy(qDelta).invert()
    const prev = this.prevAdditiveInv.get(id)
    // If applied multiple times in one frame, undo in exact reverse order: inv(B) * inv(A)
    if (prev) {
      prev.premultiply(this.additiveScratchInv)
    } else {
      let pooled = this.additivePool.get(id)
      if (!pooled) {
        pooled = new THREE.Quaternion()
        this.additivePool.set(id, pooled)
      }
      pooled.copy(this.additiveScratchInv)
      this.prevAdditiveInv.set(id, pooled)
    }
  }

  private undoAdditiveDeltas() {
    if (!this.prevAdditiveInv.size) return
    for (const [id, inv] of this.prevAdditiveInv) {
      this.vrm.humanoid.getNormalizedBoneNode(id)?.quaternion.multiply(inv)
    }
    this.prevAdditiveInv.clear()
  }

  private applyLandingCushion(sq: number) {
    const mulBone = (id: VRMHumanBoneName, dx: number, dy: number, dz: number) => {
      this.trackEuler.set(dx * sq, dy * sq, dz * sq, 'XYZ')
      this.trackQuat.setFromEuler(this.trackEuler)
      this.addBoneDelta(id, this.trackQuat)
    }
    mulBone('spine', 0.06, 0, 0)
    mulBone('chest', 0.04, 0, 0)
    mulBone('leftUpperLeg', -0.18, 0, 0.02)
    mulBone('rightUpperLeg', -0.18, 0, -0.02)
    mulBone('leftLowerLeg', 0.36, 0, 0)
    mulBone('rightLowerLeg', 0.36, 0, 0)
    mulBone('leftFoot', -0.16, 0, 0)
    mulBone('rightFoot', -0.16, 0, 0)
    mulBone('leftUpperArm', 0, 0, 0.10)
    mulBone('rightUpperArm', 0, 0, -0.10)
  }

  private applySoftAnimeFingers() {
    // Give every mocap clip that lacks finger tracks graceful, alive, feminine curled hands
    // (zero per-frame string allocation: uses cached normalized finger bone references!).
    const isLimpDangle = this.grabBlend > 0.25
    if (this.vrma.currentHasFingers && !isLimpDangle) {
      // Preserve hand-authored finger animations untouched (zero += drift or twitch).
      return
    }
    const isWalking = this.walkDir !== 0
    const isWaving = this.vrma.activeId === 'bandai-bye-feminine' || this.vrma.activeId === 'bandai-wave-both' || this.vrma.activeId === 'goodbye'
    const isDancing = this.isDanceClip(this.vrma.activeId)
    const curlBoost = isLimpDangle ? -0.06 : isWaving ? -0.14 : isDancing ? -0.05 : (this.walkStyle === 'shy' && isWalking ? 0.16 : isWalking ? 0.05 : 0.0)
    const thumbCurl = isWaving ? 0.10 : 0.24
    const baseProx = [0.22, 0.30, 0.38, 0.46]
    const baseInter = [0.18, 0.24, 0.32, 0.40]
    const baseDist = [0.08, 0.12, 0.16, 0.20]
    const splayY = isWaving ? [0.032, 0.008, -0.012, -0.032] : [0.014, 0.004, -0.006, -0.018]
    for (let hIdx = 0; hIdx < this.cachedFingerHands.length; hIdx++) {
      const hand = this.cachedFingerHands[hIdx]
      const sign = hand.sign
      const breathWave = Math.sin(this.tick * 1.85 + hand.phaseOffset)
      hand.thumbMeta?.rotation.set(0.05, sign * -0.20, sign * (thumbCurl + 0.025 * breathWave))
      hand.thumbProx?.rotation.set(0.0, sign * -0.10, sign * (thumbCurl * 0.85))
      hand.thumbDist?.rotation.set(0, 0, sign * (thumbCurl * 0.6))
      for (let idx = 0; idx < hand.fingers.length; idx++) {
        const f = hand.fingers[idx]
        const w = Math.sin(this.tick * 1.95 + idx * 0.52 + hand.phaseOffset) * 0.048
        const extra = curlBoost + w
        f.prox?.rotation.set(0, sign * splayY[idx], sign * Math.max(0.04, baseProx[idx] + extra))
        f.inter?.rotation.set(0, 0, sign * Math.max(0.03, baseInter[idx] + extra * 0.9))
        f.dist?.rotation.set(0, 0, sign * Math.max(0.02, baseDist[idx] + extra * 0.55))
      }
    }
  }

  private fallbackPose(breath: number) {
    const r = (id: VRMHumanBoneName, x: number, y: number, z: number) =>
      this.vrm.humanoid.getNormalizedBoneNode(id)?.rotation.set(x, y, z)
    r('leftShoulder', 0.02, 0.08, -0.14)
    r('rightShoulder', 0.02, -0.08, 0.14)
    r('leftUpperArm', 0.14, 0.12, -1.24 + 0.01 * breath)
    r('rightUpperArm', 0.10, -0.12, 1.22 - 0.01 * breath)
    r('leftLowerArm', -0.08, -0.62, -0.10)
    r('rightLowerArm', -0.06, 0.56, 0.08)
  }
  facialMarks() {
    this.headBone.getWorldPosition(this.marks.head)
    this.headBone.getWorldQuaternion(this.headRotation)
    this.marks.up.copy(this.headUpLocal).applyQuaternion(this.headRotation)
    this.headBone.localToWorld(this.marks.left.copy(this.leftLocal))
    this.headBone.localToWorld(this.marks.right.copy(this.rightLocal))
    this.headBone.localToWorld(this.marks.chin.copy(this.chinLocal))
    this.headBone.localToWorld(this.marks.mouth.copy(this.mouthLocal))
    return this.marks
  }

  prepare(dt: number, pointer: THREE.Vector2, screenCenter: number) {
    this.tick += dt
    const breath = Math.sin(this.tick*1.7)
    const blend = 1-Math.exp(-dt*6.5)
    // Always honor live user mouse pointer cleanly (prevents gaze getting stuck sideways during coding state!)
    this.gaze.x = THREE.MathUtils.lerp(this.gaze.x, pointer.x, blend)
    this.gaze.y = THREE.MathUtils.lerp(this.gaze.y, pointer.y, blend)
    void screenCenter
    const face = this.facialMarks()
    this.eyeMid.copy(face.left).lerp(face.right, 0.5)
    this.gazeTarget.position.copy(this.eyeMid)
    this.gazeTarget.position.x += this.height*this.gaze.x*1.15*(1-this.fisheyeSculpt)
    this.gazeTarget.position.y += this.height*this.gaze.y*0.65*(1-this.fisheyeSculpt)
    this.gazeTarget.position.z += this.height*0.72
    if (this.fisheyeSculpt > 0.005) {
      // Authored fisheye already bakes Blender's exact 双眼独立注视 + iris_disc morph.
      // Lock gazeTarget strictly along head-local +Z so vrm.lookAt keeps eye bones at 0 deg
      // regardless of head tilt/turn, preventing iris discs from ever recessing behind the sclera!
      this.headNormalizedNode.getWorldQuaternion(this.headNormQuat)
      this.headFwd.set(0, 0, 1).applyQuaternion(this.headNormQuat)
      this.neutralGazePos.copy(this.eyeMid).addScaledVector(this.headFwd, this.height * 2.0)
      const lockK = THREE.MathUtils.smoothstep(this.fisheyeSculpt, 0, 0.35)
      this.gazeTarget.position.lerp(this.neutralGazePos, lockK)
    } else if (this.fisheyeBlend > 0.01) {
      // In generic (non-authored) fisheye mode, lock both eyes directly onto the active lens.
      this.gazeTarget.position.lerp(this.fisheyeCamPos, THREE.MathUtils.clamp(this.fisheyeBlend, 0, 1))
    }
    this.gazeTarget.updateMatrixWorld()

    // Smooth whole-body scruff-dangling pendulum & hair/skirt wind inertia while dragging!
    const stepDt = Math.min(0.05, Math.max(0.001, dt))
    const targetPendulum = this.grabbed ? THREE.MathUtils.clamp(-this.dragVelX * 0.075, -0.24, 0.24) : 0
    const pendAcc = 36 * (targetPendulum - this.dragPendulum) - 9.5 * this.dragPendulumVel
    this.dragPendulumVel += pendAcc * stepDt
    this.dragPendulum = THREE.MathUtils.clamp(this.dragPendulum + this.dragPendulumVel * stepDt, -0.26, 0.26)
    this.applyDragSpringInertia(stepDt)

    // Soft landing cushion squat curve (0.48s) when released from mouse drag
    let landingSquat = 0
    if (this.landingTime >= 0) {
      this.landingTime += stepDt
      const dur = 0.48
      if (this.landingTime >= dur) {
        this.landingTime = -1
      } else {
        const u = this.landingTime / dur
        landingSquat = Math.sin(u * Math.PI) * Math.exp(-u * 1.55)
      }
    }

    if (!this.moving) {
      // Undo ALL previous-frame additive bone deltas (neck/head tracking + landing cushion) BEFORE
      // mixer.update(dt) so clips with constant/omitted tracks NEVER accumulate permanent drift!
      this.undoAdditiveDeltas()
      if (this.vrma.active) {
        this.vrma.update(dt)
      } else {
        this.fallbackPose(breath)
      }
      const overlayTarget = (!this.grabbed && this.walkDir !== 0 && this.walkStyle === 'behind-back') ? 1 : 0
      this.walkOverlayBlend = THREE.MathUtils.lerp(this.walkOverlayBlend, overlayTarget, 1 - Math.exp(-dt * 8))
      if (this.walkOverlayBlend > 0.005) {
        this.applyWalkStyleOverlay(this.walkOverlayBlend)
      }
      this.grabBlend = THREE.MathUtils.lerp(this.grabBlend, this.grabbed ? 1 : 0, 1 - Math.exp(-dt * 10))
      if (this.grabBlend > 0.005) {
        this.applyKittenGrabPose(this.grabBlend)
      }
      if (landingSquat > 0.005 && this.grabBlend < 0.2 && this.idlePose !== 'idle-sitting') {
        this.applyLandingCushion(landingSquat)
      }
      this.applySoftAnimeFingers()

      // Smooth quaternion-based Neck + Head mouse tracking (suppressed during clips with strong authored head-turns so it never stacks off-axis!)
      const activeClip = this.vrma.activeId
      const clipTurnsHead = activeClip === 'look-around' || activeClip === 'thinking' || activeClip === 'sleepy' || activeClip === 'blush' || activeClip === 'bandai-bow-feminine'
      const busyMotion = this.fisheyeActive || this.grabbed || this.isDanceClip(activeClip) || clipTurnsHead
      const trackTarget = busyMotion ? 0 : (this.walkDir !== 0 ? 0.50 : 1.0)
      this.headTrackBlend = THREE.MathUtils.lerp(this.headTrackBlend, trackTarget, 1 - Math.exp(-dt * 6.5))
      if (this.headTrackBlend > 0.005) {
        const k = this.headTrackBlend
        const gx = THREE.MathUtils.clamp(this.gaze.x, -1, 1)
        const gy = THREE.MathUtils.clamp(this.gaze.y, -1, 1)
        this.trackEuler.set(-gy * 0.11 * k, gx * 0.17 * k, -gx * 0.04 * k, 'YXZ')
        this.trackQuat.setFromEuler(this.trackEuler)
        this.addBoneDelta('neck', this.trackQuat)
        this.trackEuler.set(-gy * 0.20 * k, gx * 0.30 * k, -gx * 0.06 * k, 'YXZ')
        this.trackQuat.setFromEuler(this.trackEuler)
        this.addBoneDelta('head', this.trackQuat)
      }

      // Show a cute 3/4 oblique side view (-55 deg) when lifted by her back so torso tilt & limp limbs shine!
      const targetYaw = this.grabbed
        ? -0.96
        : (this.walkDir === 0 ? 0 : this.walkDir * (this.walkStyle === 'shy' ? 0.88 : 1.02))
      this.facingYaw = THREE.MathUtils.lerp(this.facingYaw, targetYaw, 1 - Math.exp(-dt * 7.5))
      this.vrm.scene.rotation.y = this.facingYaw
    } else {
      this.walkOverlayBlend = 0
      this.grabBlend = 0
      this.facingYaw = THREE.MathUtils.lerp(this.facingYaw, 0, 1 - Math.exp(-dt * 8))
      this.vrm.scene.rotation.y = this.facingYaw
    }
    const time = this.tick-this.bounceAt
    const bounce = time<1 ? Math.exp(-time*5.8)*Math.sin(time*18) : 0
    this.vrm.scene.rotation.z = 0.025*bounce + this.dragPendulum
    this.vrm.scene.position.y = this.height*(0.015*Math.abs(bounce) - 0.044*landingSquat + 0.095*this.grabBlend)
    if (this.spinner) {
      this.spinDelta.setFromAxisAngle(this.spinAxis,this.state==='thinking' ? this.tick*3.1 : 0)
      this.spinner.quaternion.copy(this.spinnerRest).multiply(this.spinDelta)
    }
    const now = performance.now()
    if (this.override && now>this.override.until) this.override = null
    const exp = this.vrm.expressionManager
    if (!exp) return
    if (exp.getExpression('portrait_fisheye_sculpt')) {
      exp.setValue('portrait_fisheye_sculpt', THREE.MathUtils.clamp(this.fisheyeSculpt, 0, 1.2))
    }
    const current = this.override?.name ?? this.resolve(this.state==='idle' ? this.manifest.defaultExpression ?? 'idle' : this.state)
    const fisheyeExprMask = this.fisheyeSculpt > 0.02 ? (1 - THREE.MathUtils.smoothstep(this.fisheyeSculpt, 0.02, 0.4)) : 1
    if (current && !this.weights.has(current)) this.weights.set(current,0)
    for (const [name,old] of this.weights) {
      const target = (name===current ? this.override?.weight ?? 1 : 0) * fisheyeExprMask
      const value = THREE.MathUtils.lerp(old,target,1-Math.exp(-dt*16))
      exp.setValue(name,value)
      if (!target && value<0.002) { exp.setValue(name,0); this.weights.delete(name) }
      else this.weights.set(name,value)
    }
    if (!this.moving) {
      let blink = 0
      if (!this.fisheyeActive) {
        const progress = (this.tick-this.blinkAt)/0.19
        blink = progress>=0 && progress<1 ? Math.sin(Math.PI*progress)**1.3 : 0
        if (progress>=1) this.blinkAt = this.tick+3+3*Math.random()
        if (this.override?.name==='happy' && this.tick-this.nodAt<0.9) blink = Math.max(blink,0.85)
        if (current==='blink') blink = Math.max(blink,this.weights.get('blink') ?? 0)
      }
      exp.setValue('blink',blink)
    }
  }
  dispose() {
    this.vrma.dispose()
    const images = new Set<ImageBitmap>()
    this.vrm.scene.traverse(node => {
      if (node instanceof THREE.Mesh) for (const material of ([] as THREE.Material[]).concat(node.material)) {
        for (const prop of Object.values(material)) if (prop instanceof THREE.Texture && typeof ImageBitmap!=='undefined' && prop.image instanceof ImageBitmap) images.add(prop.image)
      }
    })
    VRMUtils.deepDispose(this.vrm.scene)
    for (const image of images) image.close()
  }
}
