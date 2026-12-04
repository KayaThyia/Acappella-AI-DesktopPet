import { MathUtils, Quaternion, Vector3, type Object3D } from 'three'
import type { VRM, VRMHumanBoneName } from '@pixiv/three-vrm'

type BoneName = VRMHumanBoneName
type Key = { frame: number }
type BoneKey = Key & { position: Vector3; rotation: Quaternion; interpolation?: Uint8Array }
type MorphKey = Key & { weight: number }
type Tracks<T> = Map<string, T[]>
type Binary = ArrayBuffer | Uint8Array

export interface MmdMotion {
  bones: Tracks<BoneKey>
  morphs: Tracks<MorphKey>
  ikSwitches: Tracks<Key & { enabled: boolean }>
  boneKeys: number
  morphKeys: number
  maxFrame: number
}

export interface MotionSummary {
  boneKeys: number
  morphKeys: number
  maxFrame: number
  mappedBones: number
  mappedMorphs: number
}

// Normalizing half-width katakana and full-width digits also covers older PMD names.
const canonical = (name: string) => name.trim().normalize('NFKC')
const shiftJis = new TextDecoder('shift-jis')
const bytesOf = (data: Binary) => data instanceof Uint8Array ? data : new Uint8Array(data)
const newMotion = (): MmdMotion => ({
  bones: new Map(), morphs: new Map(), ikSwitches: new Map(), boneKeys: 0, morphKeys: 0, maxFrame: 0,
})

function append<T extends Key>(tracks: Tracks<T>, name: string, key: T) {
  const id = canonical(name)
  const keys = tracks.get(id)
  if (keys) keys.push(key)
  else tracks.set(id, [key])
}

function finalize<T extends Key>(tracks: Tracks<T>) {
  for (const keys of tracks.values()) {
    keys.sort((a, b) => a.frame - b.frame)
    let write = 0
    for (const key of keys) {
      if (write > 0 && keys[write - 1].frame === key.frame) keys[write - 1] = key
      else keys[write++] = key
    }
    keys.length = write
  }
}

class Reader {
  private readonly data: DataView
  offset = 0
  constructor(readonly bytes: Uint8Array) {
    this.data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }
  get remaining() { return this.bytes.length - this.offset }
  take(size: number) {
    if (size > this.remaining) throw new Error('VMD 数据截断，无法读取完整关键帧')
    const at = this.offset
    this.offset += size
    return at
  }
  name(size: number) {
    const start = this.take(size)
    const field = this.bytes.subarray(start, start + size)
    const end = field.indexOf(0)
    return shiftJis.decode(end < 0 ? field : field.subarray(0, end))
  }
  uint() { return this.data.getUint32(this.take(4), true) }
  float() {
    const n = this.data.getFloat32(this.take(4), true)
    if (!Number.isFinite(n)) throw new Error('动作关键帧含无效浮点数')
    return n
  }
  count(recordSize: number) {
    const count = this.uint()
    if (count > Math.floor(this.remaining / recordSize)) throw new Error('VMD 关键帧数超出文件长度')
    return count
  }
}

// MMD is left handed. VRM normalized bones use right-handed glTF coordinates.
const rotationOf = (x: number, y: number, z: number, w: number) => new Quaternion(-x, -y, z, w).normalize()
const positionOf = (x: number, y: number, z: number) => new Vector3(x, y, -z)

export function parseVmd(data: Binary): MmdMotion {
  const reader = new Reader(bytesOf(data))
  const header = reader.name(30)
  if (!['Vocaloid Motion Data 0002', 'Vocaloid Motion Data file'].includes(header)) {
    throw new Error('无法识别 VMD 文件头')
  }
  reader.name(header.endsWith('0002') ? 20 : 10)
  const motion = newMotion()
  motion.boneKeys = reader.count(111)
  for (let i = 0; i < motion.boneKeys; i++) {
    const name = reader.name(15)
    const frame = reader.uint()
    const position = positionOf(reader.float(), reader.float(), reader.float())
    const rotation = rotationOf(reader.float(), reader.float(), reader.float(), reader.float())
    const offset = reader.take(64)
    const interpolation = reader.bytes.subarray(offset, offset + 16)
    append(motion.bones, name, { frame, position, rotation, interpolation })
    motion.maxFrame = Math.max(motion.maxFrame, frame)
  }
  motion.morphKeys = reader.count(23)
  for (let i = 0; i < motion.morphKeys; i++) {
    const name = reader.name(15)
    const frame = reader.uint()
    append(motion.morphs, name, { frame, weight: MathUtils.clamp(reader.float(), 0, 1) })
    motion.maxFrame = Math.max(motion.maxFrame, frame)
  }
  // Camera, lighting and self-shadow do not belong to the character. Some writers end early.
  for (const size of [61, 28, 9]) {
    if (!reader.remaining) break
    reader.take(reader.count(size) * size)
  }
  if (reader.remaining) {
    const frames = reader.count(9)
    for (let i = 0; i < frames; i++) {
      const frame = reader.uint()
      reader.take(1) // display flag
      const switches = reader.count(21)
      for (let j = 0; j < switches; j++) {
        const name = reader.name(20)
        append(motion.ikSwitches, name, { frame, enabled: Boolean(reader.bytes[reader.take(1)]) })
      }
    }
  }
  finalize(motion.bones)
  finalize(motion.morphs)
  finalize(motion.ikSwitches)
  return motion
}

function decodePose(data: Binary | string) {
  if (typeof data === 'string') return data
  const bytes = bytesOf(data)
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { return shiftJis.decode(bytes) }
}

function poseNumbers(text: string, size: number): number[] {
  const fields = text.trim().split(/\s*,\s*/)
  const values = fields.map(Number)
  if (fields.length !== size || fields.some(value => !value) || !values.every(Number.isFinite)) {
    throw new Error('VPD 骨骼坐标或四元数格式错误')
  }
  return values
}

export function parseVpd(data: Binary | string): MmdMotion {
  const text = decodePose(data).replace(/\/\/[^\r\n]*/g, '').trim()
  const header = /^Vocaloid Pose Data file\s+[^;]+;\s*(\d+)\s*;/i.exec(text)
  if (!header) throw new Error('无法识别 VPD 文件头或骨骼数量')
  const motion = newMotion()
  const blocks = /\bBone\d+\s*\{\s*([^\r\n{}]+)[\r\n]+\s*([^;{}]+);\s*([^;{}]+);\s*\}/gi
  for (const match of text.matchAll(blocks)) {
    const [x, y, z] = poseNumbers(match[2], 3)
    const [qx, qy, qz, w] = poseNumbers(match[3], 4)
    append(motion.bones, match[1], { frame: 0, position: positionOf(x, y, z), rotation: rotationOf(qx, qy, qz, w) })
    motion.boneKeys++
  }
  if (Number(header[1]) !== motion.boneKeys || !motion.boneKeys) {
    throw new Error('VPD 骨骼数量与可读取的姿势记录不符')
  }
  return motion
}

// Candidate names allow the same motion to run on VRMs without the maid's custom shapes.
export const MMD_MORPH_MAP: Readonly<Record<string, readonly string[]>> = {
  'あ': ['aa'], 'い': ['ih'], 'う': ['ou'], 'え': ['ee'], 'えー': ['ee'], 'お': ['oh'],
  'まばたき': ['blink'], '笑い': ['happy'], 'ウィンク': ['blinkLeft'], 'ウィンク2': ['blinkLeft'],
  'ウィンク右': ['blinkRight'], 'ウィンク2右': ['blinkRight'], 'ウィンク右2': ['blinkRight'],
  'じと目': ['expr_10_jidome', 'relaxed'], 'びっくり': ['surprised'], 'はぅ': ['expr_06_teary', 'sad'],
  'なごみ': ['relaxed'], 'なぬ!': ['surprised'], '瞳小': ['surprised'],
  '怒り': ['angry'], '困る': ['sad'], 'にこり': ['happy'], '上': ['surprised'], '下': ['sad'],
  '真面目': ['expr_09_thinking', 'relaxed'], 'にやり': ['expr_03_cat_smug', 'happy'],
  'ω': ['expr_03_cat_smug', 'happy'], 'ω□': ['expr_02_fang_laugh', 'happy'],
  'ぺろっ': ['expr_07_tongue', 'happy'], 'はんっ!': ['expr_05_pout', 'angry'],
  '∧': ['expr_06_teary', 'sad'], '照れ': ['expr_12_awkward', 'relaxed'],
  '涙': ['expr_06_teary', 'sad'], '星': ['expr_04_star_eyes', 'happy'], '▲': ['expr_08_scream', 'surprised'],
}

const boneMap = new Map<string, BoneName>([
  ['全ての親', 'hips'], ['センター', 'hips'], ['グルーブ', 'hips'], ['腰', 'hips'], ['下半身', 'hips'],
  ['上半身', 'spine'], ['上半身2', 'chest'], ['上半身3', 'upperChest'], ['首', 'neck'], ['頭', 'head'],
])
const fingers = { '人指': 'Index', '人差指': 'Index', '中指': 'Middle', '薬指': 'Ring', '小指': 'Little' }
const segments = ['Proximal', 'Intermediate', 'Distal']
for (const [label, side] of [['左', 'left'], ['右', 'right']] as const) {
  for (const [name, part] of Object.entries({
    '肩': 'Shoulder', '腕': 'UpperArm', '腕捩': 'UpperArm', '腕捻': 'UpperArm',
    'ひじ': 'LowerArm', '肘': 'LowerArm', '手捩': 'LowerArm', '手捻': 'LowerArm',
    '手首': 'Hand', '足': 'UpperLeg', 'ひざ': 'LowerLeg', '膝': 'LowerLeg',
    '足首': 'Foot', 'つま先': 'Toes', '足先EX': 'Toes', '目': 'Eye',
  })) boneMap.set(label + name, (side + part) as BoneName)
  for (const [name, finger] of Object.entries(fingers)) {
    segments.forEach((segment, i) => {
      boneMap.set(label + name + (i + 1), (side + finger + segment) as BoneName)
    })
  }
  const thumbSegments = ['Metacarpal', 'Proximal', 'Distal']
  thumbSegments.forEach((part, i) => {
    boneMap.set(label + '親指' + i, (side + 'Thumb' + part) as BoneName)
  })
}

// Last key at or before the requested frame. A late first key holds its initial value.
function keyIndex<T extends Key>(keys: T[], frame: number) {
  let lo = 0, hi = keys.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (keys[mid].frame <= frame) lo = mid + 1
    else hi = mid
  }
  return Math.max(0, lo - 1)
}

function cubic(t: number, p1: number, p2: number) {
  const s = 1 - t
  return t * (3 * s * s * p1 + 3 * s * t * p2 + t * t)
}

function curve(key: BoneKey, channel: number, amount: number) {
  const b = key.interpolation
  if (!b || amount <= 0 || amount >= 1) return amount
  const x1 = Math.min(b[channel], 127) / 127, y1 = Math.min(b[channel + 4], 127) / 127
  const x2 = Math.min(b[channel + 8], 127) / 127, y2 = Math.min(b[channel + 12], 127) / 127
  if (x1 === y1 && x2 === y2) return amount
  // Solve x(t) = elapsed time first. y(elapsed time) alone produces the wrong easing.
  let lo = 0, hi = 1
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) * 0.5
    if (cubic(mid, x1, x2) < amount) lo = mid
    else hi = mid
  }
  return cubic((lo + hi) * 0.5, y1, y2)
}

const amountAt = (a: Key, b: Key, t: number) => b === a ? 0 : MathUtils.clamp((t - a.frame) / (b.frame - a.frame), 0, 1)

function sampleBone(keys: BoneKey[], frame: number, position: Vector3, rotation: Quaternion) {
  const i = keyIndex(keys, frame), a = keys[i], b = keys[Math.min(i + 1, keys.length - 1)]
  const t = amountAt(a, b, frame)
  position.copy(a.position)
  rotation.copy(a.rotation)
  if (t <= 0) return
  for (const [index, axis] of (['x', 'y', 'z'] as const).entries()) {
    if (a.position[axis] !== b.position[axis]) position[axis] = MathUtils.lerp(a.position[axis], b.position[axis], curve(b, index, t))
  }
  rotation.slerp(b.rotation, curve(b, 3, t))
}

function sampleMorph(keys: MorphKey[], frame: number) {
  const i = keyIndex(keys, frame), a = keys[i], b = keys[Math.min(i + 1, keys.length - 1)]
  return MathUtils.lerp(a.weight, b.weight, amountAt(a, b, frame))
}

const rootOrder = ['全ての親', 'センター', 'グルーブ', '腰', '下半身']
function orderOf(name: string) {
  if (rootOrder.includes(name)) return rootOrder.indexOf(name) - rootOrder.length
  if (name === '両目') return -1
  return /[捩捻]$/.test(name) ? 1 : 0
}

type RigBone = {
  id: BoneName
  node: Object3D
  restPosition: Vector3
  previousPosition: Vector3
  previousRotation: Quaternion
  tracks: Array<{ name: string; keys: BoneKey[] }>
  basis: Quaternion
  inverseParentBasis: Quaternion
}

const leftArmBasis = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -MathUtils.degToRad(35))
const rightArmBasis = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), MathUtils.degToRad(35))
const identity = new Quaternion()
function sourceBasis(id: BoneName) {
  if (!/(UpperArm|LowerArm|Hand|Thumb|Index|Middle|Ring|Little)/.test(id)) return identity
  return id.startsWith('left') ? leftArmBasis : rightArmBasis
}

type FootIK = {
  upper: RigBone
  lower: RigBone
  foot: RigBone
  restFoot: Vector3
  keys: BoneKey[]
  switchName: string
}

const ikBase = new Vector3(), ikMid = new Vector3(), ikEnd = new Vector3(), ikTarget = new Vector3()
const ikDirection = new Vector3(), ikPole = new Vector3(), ikKnee = new Vector3()
const from = new Vector3(), to = new Vector3()
const parentRotation = new Quaternion(), worldRotation = new Quaternion(), deltaRotation = new Quaternion()

function aimBone(node: Object3D, origin: Vector3, oldEnd: Vector3, newEnd: Vector3) {
  from.subVectors(oldEnd, origin).normalize()
  to.subVectors(newEnd, origin).normalize()
  if (!from.lengthSq() || !to.lengthSq()) return
  node.getWorldQuaternion(worldRotation)
  node.parent!.getWorldQuaternion(parentRotation)
  deltaRotation.setFromUnitVectors(from, to)
  node.quaternion.copy(parentRotation.invert()).multiply(deltaRotation).multiply(worldRotation).normalize()
}

export class VmdPlayer {
  private motion: MmdMotion | null = null
  private readonly rig = new Map<BoneName, RigBone>()
  private readonly morphs = new Map<string, MorphKey[][]>()
  private readonly previousMorphs = new Map<string, number>()
  private readonly footIK: FootIK[] = []
  private readonly overrides: Map<string, string>
  private readonly ownedBones = new Set<BoneName>()
  private readonly ownedExpressions = new Set<string>()
  private readonly translation = new Vector3()
  private readonly rotation = new Quaternion()
  private readonly lowerBody = new Quaternion()
  private readonly rootRotation = new Quaternion()
  private readonly rootOffset = new Vector3()
  private readonly unit: number
  private readonly vrm: VRM
  frame = 0
  paused = false

  constructor(vrm: VRM, morphOverrides: Record<string, string> = {}) {
    this.vrm = vrm
    this.overrides = new Map(Object.entries(morphOverrides).filter(([, id]) => typeof id === 'string').map(([k, v]) => [canonical(k), v]))
    // Scale a typical 10-MMD-unit resting pelvis height to the target's own proportions.
    const hips = vrm.humanoid.normalizedRestPose.hips?.position
    this.unit = hips && hips[1] > 0 ? hips[1] / 10 : 0.08
  }
  get active() { return this.motion !== null }
  get animatedBones(): ReadonlySet<BoneName> { return this.ownedBones }
  get animatedExpressions(): ReadonlySet<string> { return this.ownedExpressions }

  private bind(id: BoneName) {
    const existing = this.rig.get(id)
    if (existing) return existing
    const node = this.vrm.humanoid.getNormalizedBoneNode(id)
    if (!node) return undefined
    const rest = this.vrm.humanoid.normalizedRestPose[id]?.position
    const rig: RigBone = {
      id, node, restPosition: rest ? new Vector3().fromArray(rest) : node.position.clone(),
      previousPosition: node.position.clone(), previousRotation: node.quaternion.clone(), tracks: [],
      basis: sourceBasis(id),
      inverseParentBasis: (/UpperArm/.test(id) ? identity : sourceBasis(id)).clone().invert(),
    }
    this.rig.set(id, rig)
    this.ownedBones.add(id)
    return rig
  }

  private boneIds(name: string): BoneName[] {
    if (name === '両目') return ['leftEye', 'rightEye']
    const id = boneMap.get(name)
    if (id === 'upperChest' && !this.vrm.humanoid.getNormalizedBoneNode(id)) return this.boneIds('上半身2')
    if (id === 'chest' && !this.vrm.humanoid.getNormalizedBoneNode(id)) return ['spine']
    return id ? [id] : []
  }

  private resolveMorph(name: string) {
    const manager = this.vrm.expressionManager
    if (this.overrides.has(name)) {
      const id = this.overrides.get(name)!
      return id && manager?.getExpression(id) ? id : undefined
    }
    return (MMD_MORPH_MAP[name] ?? [name]).find(id => manager?.getExpression(id))
  }

  private bindFeet(motion: MmdMotion) {
    for (const [jp, side] of [['左', 'left'], ['右', 'right']] as const) {
      const switchName = jp + '足IK'
      const keys = motion.bones.get(switchName)
      if (!keys) continue
      const upper = this.bind(side + 'UpperLeg' as BoneName)
      const lower = this.bind(side + 'LowerLeg' as BoneName)
      const foot = this.bind(side + 'Foot' as BoneName)
      if (!upper || !lower || !foot) continue
      // Normalized rest offsets use one common orientation throughout the skeleton.
      const restFoot = foot.restPosition.clone().add(lower.restPosition).add(upper.restPosition)
      const hips = this.vrm.humanoid.normalizedRestPose.hips?.position
      if (hips) restFoot.add(new Vector3().fromArray(hips))
      this.footIK.push({ upper, lower, foot, keys, restFoot, switchName })
    }
  }

  load(data: Binary | string, filename: string): MotionSummary {
    const ext = filename.split('.').pop()?.toLowerCase()
    let motion: MmdMotion
    if (ext === 'vpd') motion = parseVpd(data)
    else if (ext === 'vmd' && typeof data !== 'string') motion = parseVmd(data)
    else throw new Error('请选择二进制 .vmd 动作或 .vpd 姿势')
    const mappedBones = new Map<string, BoneName[]>()
    for (const name of motion.bones.keys()) {
      const ids = this.boneIds(name).filter(id => this.vrm.humanoid.getNormalizedBoneNode(id))
      if (ids.length) mappedBones.set(name, ids)
    }
    const mappedMorphs = new Map<string, string>()
    for (const name of motion.morphs.keys()) {
      const id = this.resolveMorph(name)
      if (id) mappedMorphs.set(name, id)
    }
    if (!mappedBones.size && !mappedMorphs.size && !motion.bones.has('左足IK') && !motion.bones.has('右足IK')) {
      throw new Error('当前角色没有匹配的 MMD 人形骨骼或表情')
    }

    this.stop()
    this.motion = motion
    for (const [name, ids] of mappedBones) {
      for (const id of ids) this.bind(id)!.tracks.push({ name, keys: motion.bones.get(name)! })
    }
    if (motion.bones.has('下半身')) this.bind('spine')
    this.bindFeet(motion)
    for (const bone of this.rig.values()) bone.tracks.sort((a, b) => orderOf(a.name) - orderOf(b.name))
    for (const [name, id] of mappedMorphs) {
      this.ownedExpressions.add(id)
      this.previousMorphs.set(id, this.vrm.expressionManager!.getValue(id) ?? 0)
      const tracks = this.morphs.get(id) ?? []
      tracks.push(motion.morphs.get(name)!)
      this.morphs.set(id, tracks)
    }
    this.paused = motion.maxFrame === 0
    this.seek(0)
    return {
      boneKeys: motion.boneKeys, morphKeys: motion.morphKeys, maxFrame: motion.maxFrame,
      mappedBones: this.rig.size, mappedMorphs: mappedMorphs.size,
    }
  }

  private applyFootIK(leg: FootIK, root: Object3D, frame: number) {
    const switches = this.motion!.ikSwitches.get(leg.switchName)
    if (switches && switches[0].frame <= frame && !switches[keyIndex(switches, frame)].enabled) return
    sampleBone(leg.keys, frame, this.translation, this.rotation)
    leg.upper.node.getWorldPosition(ikBase)
    leg.lower.node.getWorldPosition(ikMid)
    leg.foot.node.getWorldPosition(ikEnd)
    const thigh = ikBase.distanceTo(ikMid), shin = ikMid.distanceTo(ikEnd)
    if (Math.min(thigh, shin) < 0.00001) return
    ikTarget.copy(leg.restFoot).addScaledVector(this.translation, this.unit)
      .applyQuaternion(this.rootRotation).add(this.rootOffset)
    root.localToWorld(ikTarget)
    ikDirection.subVectors(ikTarget, ikBase)
    const distance = MathUtils.clamp(ikDirection.length(), Math.abs(thigh - shin) + 0.000001, thigh + shin - 0.000001)
    if (ikDirection.lengthSq() < 1e-10) return
    ikDirection.normalize()
    ikTarget.copy(ikBase).addScaledVector(ikDirection, distance)
    // Use the character's forward direction to select the human knee-bending solution.
    root.getWorldQuaternion(parentRotation)
    leg.upper.node.getWorldQuaternion(worldRotation)
    ikPole.set(0, 0, 1).applyQuaternion(worldRotation)
    ikPole.addScaledVector(ikDirection, -ikPole.dot(ikDirection))
    if (ikPole.lengthSq() < 1e-8) ikPole.set(1, 0, 0).applyQuaternion(parentRotation).cross(ikDirection)
    ikPole.normalize()
    const along = (thigh * thigh - shin * shin + distance * distance) / (2 * distance)
    ikKnee.copy(ikBase).addScaledVector(ikDirection, along).addScaledVector(ikPole, Math.sqrt(Math.max(0, thigh * thigh - along * along)))
    aimBone(leg.upper.node, ikBase, ikMid, ikKnee)
    leg.lower.node.getWorldPosition(ikMid)
    leg.foot.node.getWorldPosition(ikEnd)
    aimBone(leg.lower.node, ikMid, ikEnd, ikTarget)
    root.getWorldQuaternion(worldRotation)
    leg.foot.node.parent!.getWorldQuaternion(parentRotation)
    leg.foot.node.quaternion.copy(parentRotation.invert()).multiply(worldRotation).multiply(this.rootRotation).multiply(this.rotation)
  }

  seek(frame: number) {
    if (!this.motion || !Number.isFinite(frame)) return
    this.frame = MathUtils.clamp(frame, 0, this.motion.maxFrame)
    this.lowerBody.identity()
    this.rootRotation.identity()
    this.rootOffset.set(0, 0, 0)
    for (const rig of this.rig.values()) {
      rig.node.position.copy(rig.restPosition)
      rig.node.quaternion.copy(rig.inverseParentBasis)
      for (const track of rig.tracks) {
        sampleBone(track.keys, this.frame, this.translation, this.rotation)
        if (rig.id === 'hips') {
          this.translation.multiplyScalar(this.unit).applyQuaternion(rig.node.quaternion)
          rig.node.position.add(this.translation)
          if (track.name === '全ての親') {
            this.rootRotation.copy(this.rotation)
            this.rootOffset.copy(this.translation)
            rig.node.position.copy(rig.restPosition).applyQuaternion(this.rotation).add(this.rootOffset)
          }
          if (track.name === '下半身') this.lowerBody.copy(this.rotation)
        }
        rig.node.quaternion.multiply(this.rotation)
      }
      rig.node.quaternion.multiply(rig.basis)
    }
    // MMD upper/lower torsos are siblings. Compensate at the VRM spine where they are parent/child.
    this.rig.get('spine')?.node.quaternion.premultiply(this.lowerBody.invert())
    const root = this.vrm.humanoid.getNormalizedBoneNode('hips')?.parent
    if (root) for (const leg of this.footIK) this.applyFootIK(leg, root, this.frame)
    for (const [id, tracks] of this.morphs) {
      let weight = 0
      for (const keys of tracks) weight = Math.max(weight, sampleMorph(keys, this.frame))
      this.vrm.expressionManager!.setValue(id, weight)
    }
  }
  update(deltaSeconds: number) {
    if (!this.motion || !Number.isFinite(deltaSeconds)) return
    let frame = this.frame
    if (!this.paused && this.motion.maxFrame) {
      frame += Math.max(0, deltaSeconds) * 30
      if (frame > this.motion.maxFrame) frame %= this.motion.maxFrame
    }
    this.seek(frame)
  }
  stop() {
    for (const { node, previousPosition, previousRotation } of this.rig.values()) {
      node.position.copy(previousPosition)
      node.quaternion.copy(previousRotation)
    }
    for (const [id, value] of this.previousMorphs) this.vrm.expressionManager?.setValue(id, value)
    this.rig.clear()
    this.morphs.clear()
    this.previousMorphs.clear()
    this.footIK.length = 0
    this.ownedBones.clear()
    this.ownedExpressions.clear()
    this.motion = null
    this.frame = 0
    this.paused = false
  }
}
