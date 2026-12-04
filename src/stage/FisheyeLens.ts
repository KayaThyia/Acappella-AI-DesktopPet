// SPDX-License-Identifier: GPL-3.0-or-later
// Camera-space projection adapted from the 通用肖像透视插件 radial.py and trajectory.py.
import * as THREE from 'three'
import profile from '../../ref_portrait_lens/profile.json'
import trajectory from '../../ref_portrait_lens/trajectory.json'

export interface FacialMarks {
  left: THREE.Vector3
  right: THREE.Vector3
  head: THREE.Vector3
  up: THREE.Vector3
  chin: THREE.Vector3
  mouth: THREE.Vector3
}

export interface AuthoredLensFrame {
  p: number
  pos: [number, number, number]
  quat: [number, number, number, number]
  lensMm: number
  shiftX: number
  shiftY: number
}

export interface AuthoredPortraitLens {
  expressionName: string
  referenceAspect: number
  sensorWidthMm: number
  frames: AuthoredLensFrame[]
}

export interface LensViewport {
  cxNdc: number
  cyNdc: number
  peepHFrac: number
  baseCenterWorld?: THREE.Vector3
  baseDistance?: number
}

const sat = THREE.MathUtils.clamp
const smooth = (v: number) => { const t = sat(v, 0, 1); return t*t*t*(10+t*(-15+6*t)) }

const referenceAspect = 7 / 6
const opticalFrames = trajectory.map(([position, [w, x, y, z], optics]) => ({
  position: new THREE.Vector3().fromArray(position),
  rotation: new THREE.Quaternion(x, y, z, w).normalize(),
  optics: new THREE.Vector3().fromArray(optics),
}))
const terminal = opticalFrames[opticalFrames.length - 1]
terminal.position.fromArray(profile.camera_local)
terminal.optics.set(36 * profile.optics[0], profile.optics[1], profile.optics[2])
const isHair = /hair|bang|fringe|刘海|长卷|前发|头发|髪/i

// Blender's push keys in shot.py. Hermite tangents keep the four keyed times exact.
const pushTimes = [0, 8 / 45, 31 / 45, 1]
const pushValues = [0, 0.04, 0.8, 1]
function pushParameter(t: number) {
  const i = t <= pushTimes[1] ? 0 : t <= pushTimes[2] ? 1 : 2
  const dt = pushTimes[i+1] - pushTimes[i]
  const u = sat((t-pushTimes[i])/dt,0,1)
  const slope = (j: number) => {
    if (j === 0 || j === 3) return 0
    const a = (pushValues[j]-pushValues[j-1])/(pushTimes[j]-pushTimes[j-1])
    const b = (pushValues[j+1]-pushValues[j])/(pushTimes[j+1]-pushTimes[j])
    return 2*a*b/(a+b)
  }
  return THREE.MathUtils.lerp(pushValues[i],pushValues[i+1],u*u*(3-2*u))
       + dt*u*(1-u)*((1-u)*slope(i)-u*slope(i+1))
}

function sampleTrack(key: 'position' | 'optics', index: number, t: number, out: THREE.Vector3) {
  const a = opticalFrames[Math.max(0,index-1)][key], b = opticalFrames[index][key]
  const c = opticalFrames[index+1][key], d = opticalFrames[Math.min(index+2,opticalFrames.length-1)][key]
  const t2 = t*t, t3 = t2*t
  return out.copy(b).multiplyScalar(1-2.5*t2+1.5*t3)
    .addScaledVector(a,-0.5*t+t2-0.5*t3)
    .addScaledVector(c,0.5*t+2*t2-1.5*t3)
    .addScaledVector(d,-0.5*t2+0.5*t3)
}

const shaderHeader = `
uniform float uFisheyeStrength;
uniform vec2 uLensNearEye, uLensFarEye, uLensMouth, uLensChin;
uniform float uLensEyeRatio, uLensEyeSpacing, uFringeClearance;
uniform vec2 uLensEyeDepth;
float portraitRamp(float low, float high, float x) {
  float t = clamp((x-low)/(high-low), 0.0, 1.0);
  return t*t*t*(t*(t*6.0-15.0)+10.0);
}
vec2 portraitRadial(vec2 uv, vec2 origin, float sep) {
  vec2 delta = uv-origin;
  float r = max(length(delta)/sep,0.0001);
  float eq = 0.82 * atan(r*0.88/0.82) / atan(0.88);
  return delta * (0.118*tanh((eq-r)/0.118)/r);
}
vec2 portraitOffset(vec2 uv, float depth) {
  vec2 eyes = uLensFarEye-uLensNearEye;
  float sep = max(length(eyes),0.00001);
  vec2 across = eyes/sep;
  vec2 down = vec2(across.y,-across.x);
  if (down.y>0.0) down = -down;
  vec2 origin = uLensNearEye+0.34*eyes+0.075*sep*down;
  float nearR = distance(uv,uLensNearEye)/sep;
  float farR = distance(uv,uLensFarEye)/sep;
  vec2 shift = portraitRadial(uv,origin,sep);
  shift *= portraitRamp(0.26,0.69,nearR) * mix(0.25,1.0,portraitRamp(0.30,0.98,farR));
  // Fit the radial secant along the lip/chin midline to keep moving lip corners connected.
  float below = dot(uv-uLensMouth,down);
  float h = max(dot(uLensChin-uLensMouth,down),0.06*sep);
  vec2 mouthShift = portraitRadial(uLensMouth,origin,sep);
  vec2 slope = clamp((portraitRadial(uLensChin,origin,sep)-mouthShift)/h,vec2(-0.27),vec2(0.27));
  float mid = 1.0-portraitRamp(0.28,0.72,abs(dot(uv-uLensMouth,across))/sep);
  shift = mix(shift,mouthShift+slope*below,mid*portraitRamp(-0.48,-0.075,below/sep));
  float farGain = clamp(0.65*(uLensEyeRatio/1.68-1.0),0.0,0.12);
  float nearGain = clamp(1.60*(1.0+farGain)/uLensEyeRatio,0.84,1.28)-1.0;
  shift += (uv-uLensNearEye)*nearGain*(1.0-portraitRamp(0.23,0.65,nearR));
  shift += (uv-uLensFarEye)*farGain*(1.0-portraitRamp(0.31,0.75,farR));
  if (uFringeClearance > 0.0) {
    // Only foreground hair receives clearance. Lift bangs cleanly upward off the eye line
    // (especially the far eye) instead of folding center strands sideways across the pupil.
    vec2 reaches = vec2(1.0-portraitRamp(0.12,0.48,nearR), 1.0-portraitRamp(0.14,0.62,farR));
    vec2 front = vec2(1.0-portraitRamp(0.03,0.26,(depth-uLensEyeDepth.x)/uLensEyeSpacing),
                      1.0-portraitRamp(0.03,0.34,(depth-uLensEyeDepth.y)/uLensEyeSpacing));
    vec2 weights = reaches*front;
    shift += sep*uFringeClearance*(0.18*across*(weights.y-weights.x)-0.92*down*(0.50*weights.x+1.25*weights.y));
  }
  float extent = max(1.40,distance(origin,uLensChin)/sep+0.12);
  float eyeDepth = mix(uLensEyeDepth.x,uLensEyeDepth.y,nearR/max(nearR+farR,0.0001));
  float relativeDepth = depth/max(eyeDepth,0.00001);
  float depthGate = portraitRamp(0.33,0.65,relativeDepth)*(1.0-portraitRamp(1.30,1.75,relativeDepth));
  return shift*depthGate*(1.0-portraitRamp(extent,extent+0.74,distance(origin,uv)/sep));
}
vec4 portraitView(vec4 mv) {
  // Never divide behind or on the camera plane. The displacement already fades
  // to zero well before this numerical guard.
  if (uFisheyeStrength > 0.0 && -mv.z > 0.3*min(uLensEyeDepth.x,uLensEyeDepth.y)) {
    mv.xy += portraitOffset(mv.xy / -mv.z, -mv.z) * (-mv.z * uFisheyeStrength);
  }
  return mv;
}
`

export class FisheyeLens {
  readonly camera = new THREE.PerspectiveCamera()
  private readonly uniforms = {
    uFisheyeStrength: { value: 0 },
    uLensNearEye: { value: new THREE.Vector2() },
    uLensFarEye: { value: new THREE.Vector2() },
    uLensMouth: { value: new THREE.Vector2() },
    uLensChin: { value: new THREE.Vector2() },
    uLensEyeRatio: { value: 1 },
    uLensEyeDepth: { value: new THREE.Vector2(1,1) },
    uLensEyeSpacing: { value: 1 },
  }
  private readonly installed = new WeakSet<THREE.Material>()
  private readonly scratch = new THREE.Vector3()
  private readonly focus = new THREE.Vector3()
  private readonly rightAxis = new THREE.Vector3()
  private readonly upAxis = new THREE.Vector3()
  private readonly frontAxis = new THREE.Vector3()
  private readonly headFrame = new THREE.Quaternion()
  private readonly basis = new THREE.Matrix4()
  private readonly offset = new THREE.Vector3()
  private readonly entryOffset = new THREE.Vector3()
  private readonly rotation = new THREE.Quaternion()
  private readonly reflected = new THREE.Quaternion()
  private readonly optics = new THREE.Vector3()
  private readonly lookingAt = new THREE.Vector3()
  private readonly hybrid = new THREE.OrthographicCamera()
  private readonly headWorldPos = new THREE.Vector3()
  private readonly headWorldQuat = new THREE.Quaternion()
  private readonly quatA = new THREE.Quaternion()
  private readonly quatB = new THREE.Quaternion()
  private readonly posA = new THREE.Vector3()
  private readonly posB = new THREE.Vector3()
  private authored: AuthoredPortraitLens | null = null
  private sculptValue = 0
  private end = -Infinity
  private phase = 0
  private lastTime = 0
  private side = -1
  private desiredSide = -1
  private power = 1
  get amount() { return Math.max(this.uniforms.uFisheyeStrength.value, this.sculptValue) }
  get sculptWeight() { return this.sculptValue }
  get transitionPhase() { return this.phase }
  get isAuthored() { return this.authored !== null }

  setAuthored(authored?: AuthoredPortraitLens | null) {
    this.authored = authored?.frames?.length ? authored : null
  }

  attach(root: THREE.Object3D) {
    root.traverse(node => {
      if (!(node instanceof THREE.Mesh)) return
      for (const material of ([] as THREE.Material[]).concat(node.material)) {
        if (this.installed.has(material)) continue
        this.installed.add(material)
        const previous = material.onBeforeCompile
        const priorKey = material.customProgramCacheKey()
        const fringe = isHair.test(material.name) || (!material.name && isHair.test(node.name))
        material.customProgramCacheKey = () => priorKey + '-portrait-view-' + fringe
        material.onBeforeCompile = (shader, renderer) => {
          previous.call(material, shader, renderer)
          Object.assign(shader.uniforms, this.uniforms, { uFringeClearance: { value: fringe ? 0.38 : 0 } })
          // Both Three standard materials and three-vrm 3.6.1 use this chunk after skinning.
          const project = THREE.ShaderChunk.project_vertex.replace(
            'gl_Position = projectionMatrix * mvPosition;',
            'mvPosition = portraitView(mvPosition);\n gl_Position = projectionMatrix * mvPosition;')
          shader.vertexShader = shaderHeader + shader.vertexShader
            .replace('#include <project_vertex>', project)
            // MToon extrudes an additional outline shell after its surface projection.
            .replace('projectionMatrix * modelViewMatrix * vec4( outlineOffset + transformed, 1.0 )',
                     'projectionMatrix * portraitView(modelViewMatrix * vec4( outlineOffset + transformed, 1.0 ))')
        }
        material.needsUpdate = true
      }
    })
  }

  trigger(holdMs = 2500, side: 'left'|'right' = 'left', strength = 1) {
    const now = performance.now()
    this.desiredSide = side === 'left' ? -1 : 1
    if (this.phase === 0) this.side = this.desiredSide
    this.power = sat(strength,0,1.2)
    this.end = now + 1150*(1-this.phase) + sat(holdMs,0,600000)
    this.lastTime = now
  }

  reset() {
    this.end = -Infinity
    this.phase = 0
    this.sculptValue = 0
    this.uniforms.uFisheyeStrength.value = 0
  }

  update(now: number, base: THREE.OrthographicCamera, target: THREE.Vector3, marks: FacialMarks, headNode?: THREE.Object3D, viewport?: LensViewport) {
    const delta = Math.max(0,(now-this.lastTime)/1000)
    this.lastTime = now
    // Single smooth continuous cinematic push-in (1.15s) and gentle pull-back (1.05s).
    if (now <= this.end) this.phase = Math.min(1,this.phase+delta/1.15)
    else this.phase = Math.max(0,this.phase-delta/1.05)
    this.side = THREE.MathUtils.lerp(this.side,this.desiredSide,1-Math.exp(-6*delta))
    if (this.phase === 0) {
      this.sculptValue = 0
      this.uniforms.uFisheyeStrength.value = 0
      return base
    }
    // Overlap camera entry and authored push trajectory smoothly so there is zero two-stage zoom kink.
    const entry = smooth(this.phase / 0.78)
    const p = smooth((this.phase - 0.08) / 0.92)
    const cam = this.camera
    const aspect = (base.right-base.left)/(base.top-base.bottom)
    const cxNdc = viewport?.cxNdc ?? 0
    const cyNdc = viewport?.cyNdc ?? 0
    const peepH = sat(viewport?.peepHFrac ?? 1, 0.15, 1.5)
    const startTarget = viewport?.baseCenterWorld ?? target
    const baseDistance = viewport?.baseDistance ?? base.position.distanceTo(target)

    // Authored DeepSeek 158 mode: exact Blender plugin trajectory + portrait_fisheye_sculpt morph
    // (reproduces native_fields.npz + chin.py + iris_disc.py + registration 100% faithfully).
    if (this.authored && headNode) {
      this.uniforms.uFisheyeStrength.value = 0
      this.sculptValue = sat(p * this.power, 0, 1.2)
      const frames = this.authored.frames
      const fIdx = p * (frames.length - 1)
      const i0 = Math.min(Math.floor(fIdx), frames.length - 2)
      const frac = fIdx - i0
      const a = frames[i0], bF = frames[i0 + 1]
      headNode.getWorldPosition(this.headWorldPos)
      headNode.getWorldQuaternion(this.headWorldQuat)
      this.posA.fromArray(a.pos)
      this.posB.fromArray(bF.pos)
      this.offset.lerpVectors(this.posA, this.posB, frac).applyQuaternion(this.headWorldQuat)
      this.quatA.fromArray(a.quat)
      this.quatB.fromArray(bF.quat)
      this.rotation.slerpQuaternions(this.quatA, this.quatB, frac).premultiply(this.headWorldQuat)
      const lensMm = THREE.MathUtils.lerp(a.lensMm, bF.lensMm, frac)
      const rawShiftX = THREE.MathUtils.lerp(a.shiftX, bF.shiftX, frac)
      const rawShiftY = THREE.MathUtils.lerp(a.shiftY, bF.shiftY, frac)
      const effAspect = Math.min(aspect, this.authored.referenceAspect)
      const kVert = (lensMm / this.authored.sensorWidthMm) * effAspect * peepH
      const shiftX = rawShiftX * (effAspect / aspect) * peepH
      const shiftY = rawShiftY * effAspect * peepH
      const endDistance = Math.max(0.01, this.offset.length())
      const distance = baseDistance * Math.pow(endDistance / baseDistance, entry)
      this.entryOffset.subVectors(base.position, target).normalize()
      this.entryOffset.lerp(this.offset.clone().normalize(), entry).normalize()
      this.lookingAt.copy(startTarget).lerp(this.headWorldPos, entry)
      cam.position.copy(this.lookingAt).addScaledVector(this.entryOffset, distance)
      cam.quaternion.slerpQuaternions(base.quaternion, this.rotation, entry)
      cam.up.set(0, 1, 0).applyQuaternion(cam.quaternion)
      cam.aspect = aspect
      cam.near = 0.002
      cam.far = base.far
      const startSpan = (base.top - base.bottom) / base.zoom
      const endSpan = endDistance / kVert
      const span = startSpan * Math.pow(endSpan / startSpan, entry)
      cam.fov = THREE.MathUtils.radToDeg(2 * Math.atan(span / (2 * distance)))
      cam.updateProjectionMatrix()
      const mat = cam.projectionMatrix.elements
      mat[8] = -cxNdc + 2 * shiftX * entry
      mat[9] = -cyNdc + 2 * shiftY * entry
      if (entry < 1) {
        this.hybrid.left = -span * aspect / 2
        this.hybrid.right = -this.hybrid.left
        this.hybrid.top = span / 2
        this.hybrid.bottom = -this.hybrid.top
        this.hybrid.near = cam.near
        this.hybrid.far = cam.far
        this.hybrid.updateProjectionMatrix()
        const hMat = this.hybrid.projectionMatrix.elements
        hMat[12] = cxNdc
        hMat[13] = cyNdc
        for (let j = 0; j < 16; j++) mat[j] = (1 - entry) * hMat[j] * distance + entry * mat[j]
      }
      cam.updateMatrixWorld()
      cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert()
      return cam
    }

    this.sculptValue = 0
    // Join the desktop orthographic view to the first recorded position, then
    // play the entire optical track. The same path runs in reverse on release.
    this.uniforms.uFisheyeStrength.value = this.power*p*p*(3-2*p)
    const frame = p*(opticalFrames.length-1)
    const i = Math.min(Math.floor(frame),opticalFrames.length-2)
    const t = frame-i
    const reflection = -this.side
    const sep = Math.max(0.0001,marks.left.distanceTo(marks.right))
    this.rightAxis.subVectors(marks.left,marks.right).normalize()
    this.frontAxis.crossVectors(this.rightAxis,marks.up).normalize()
    this.upAxis.crossVectors(this.frontAxis,this.rightAxis).normalize()
    this.headFrame.setFromRotationMatrix(this.basis.makeBasis(this.rightAxis,this.upAxis,this.frontAxis))
    // Bone pivots sit inside the eyeballs; shift focus forward onto the front iris plane
    // so camera_local in profile.json matches the exact Blender iris-surface distance.
    this.focus.copy(marks.left).lerp(marks.right,0.5).addScaledVector(this.frontAxis, sep * 0.24)

    sampleTrack('position',i,t,this.offset)
    this.offset.x *= reflection
    this.offset.applyQuaternion(this.headFrame).multiplyScalar(sep)
    this.rotation.slerpQuaternions(opticalFrames[i].rotation,opticalFrames[i+1].rotation,t)
    this.reflected.set(this.rotation.x,-this.rotation.y,-this.rotation.z,this.rotation.w)
    this.rotation.slerp(this.reflected,(1-reflection)/2).premultiply(this.headFrame)
    sampleTrack('optics',i,t,this.optics)

    // Raw optics are measured on a horizontal 36 mm film back, with shifts in
    // sensor-width units. Preserve the exact horizontal framing of the 7:6 reference
    // inside the circular peephole viewport.
    const effAspect = Math.min(aspect, referenceAspect)
    const kVert = (this.optics.x / 36) * effAspect * peepH
    const shiftX = this.optics.y * (effAspect / aspect) * peepH * reflection
    const shiftY = this.optics.z * effAspect * peepH
    const endDistance = this.offset.length()
    const distance = baseDistance*Math.pow(endDistance/baseDistance,entry)
    this.entryOffset.subVectors(base.position,target).normalize()
    this.entryOffset.lerp(this.offset.normalize(),entry).normalize()
    this.lookingAt.copy(startTarget).lerp(this.focus,entry)
    cam.position.copy(this.lookingAt).addScaledVector(this.entryOffset,distance)
    cam.quaternion.slerpQuaternions(base.quaternion,this.rotation,entry)
    cam.up.set(0,1,0).applyQuaternion(cam.quaternion)
    cam.aspect = aspect
    cam.near = Math.max(0.0001,sep*0.065)
    cam.far = base.far
    const startSpan = (base.top-base.bottom)/base.zoom
    const endSpan = endDistance/kVert
    const span = startSpan*Math.pow(endSpan/startSpan,entry)
    cam.fov = THREE.MathUtils.radToDeg(2*Math.atan(span/(2*distance)))
    cam.updateProjectionMatrix()
    const b = cam.projectionMatrix.elements
    b[8] = -cxNdc + 2*shiftX*entry
    b[9] = -cyNdc + 2*shiftY*entry
    if (entry < 1) {
      this.hybrid.left = -span*aspect/2
      this.hybrid.right = -this.hybrid.left
      this.hybrid.top = span/2
      this.hybrid.bottom = -this.hybrid.top
      this.hybrid.near = cam.near
      this.hybrid.far = cam.far
      this.hybrid.updateProjectionMatrix()
      const a = this.hybrid.projectionMatrix.elements
      a[12] = cxNdc
      a[13] = cyNdc
      for (let j=0;j<16;j++) b[j] = (1-entry)*a[j]*distance + entry*b[j]
    }
    cam.updateMatrixWorld()
    cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert()

    const slope = (world: THREE.Vector3, out: THREE.Vector2) => {
      this.scratch.copy(world).applyMatrix4(cam.matrixWorldInverse)
      const depth = Math.max(0.001,-this.scratch.z)
      out.set(this.scratch.x/depth,this.scratch.y/depth)
      return depth
    }
    const u = this.uniforms
    const dl = slope(marks.left,u.uLensNearEye.value)
    const dr = slope(marks.right,u.uLensFarEye.value)
    if (dl>dr) {
      const a = u.uLensNearEye.value
      u.uLensNearEye.value = u.uLensFarEye.value
      u.uLensFarEye.value = a
    }
    u.uLensEyeDepth.value.set(Math.min(dl,dr),Math.max(dl,dr))
    u.uLensEyeSpacing.value = sep
    u.uLensEyeRatio.value = Math.max(dl,dr)/Math.min(dl,dr)
    slope(marks.mouth,u.uLensMouth.value)
    slope(marks.chin,u.uLensChin.value)
    return cam
  }
}
