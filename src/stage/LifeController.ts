import type { ReactionClip, RoamBounds, WalkStyle } from '../bridge/AgentBridge'

export interface LifeHooks {
  canRoam(): boolean
  getBounds(): RoamBounds
  movePet(x: number, bottomY: number): void
  onWalk(dir: -1 | 0 | 1, style: WalkStyle, speedRatio: number): void
  consumeWalkDxPx(): number
  onIdleMoment(kind: 'peek' | 'emote' | 'reaction', text?: string, emotion?: string, clip?: ReactionClip): void
}

const RANDOM_IDLE_REACTIONS: Array<{ clip: ReactionClip; emotion?: string }> = [
  { clip: 'relax', emotion: 'relaxed' },
  { clip: 'look-around', emotion: 'neutral' },
  { clip: 'thinking', emotion: 'expr_09_thinking' },
  { clip: 'bandai-bow-feminine', emotion: 'happy' },
  { clip: 'bandai-bye-feminine', emotion: 'happy' },
  { clip: 'bandai-wave-both', emotion: 'expr_04_star_eyes' },
  { clip: 'bandai-guide-feminine', emotion: 'neutral' },
  { clip: 'bandai-raise-hands', emotion: 'expr_02_fang_laugh' },
  { clip: 'blush', emotion: 'expr_06_teary' },
  { clip: 'sleepy', emotion: 'relaxed' },
  { clip: 'cheer', emotion: 'expr_04_star_eyes' },
  { clip: 'clapping', emotion: 'happy' },
  // Studio mocap dances also trigger spontaneously as joyful idle actions!
  { clip: 'mv-spin-dance', emotion: 'happy' },
  { clip: 'bandai-dance', emotion: 'expr_04_star_eyes' },
  { clip: 'bandai-dance-idol', emotion: 'expr_02_fang_laugh' },
  { clip: 'bandai-dance-stage', emotion: 'happy' },
  { clip: 'bandai-dance-gentle', emotion: 'relaxed' },
]

const FALLBACK_SPEEDS: Record<WalkStyle, number> = {
  feminine: 145,
  happy: 165,
  childish: 175,
  shy: 115,
  'behind-back': 125,
}

export class LifeController {
  enabled = true
  private cinemaLock = false
  private bounds: RoamBounds | null = null
  private currentX = 0
  private currentY = 0
  private targetX: number | null = null
  private dir: -1 | 0 | 1 = 0
  private style: WalkStyle = 'feminine'
  // Autonomous strolling is an occasional pleasant surprise (~1.5 to 2.5 minutes apart).
  private nextRoamIn = 48 + Math.random() * 32
  private nextMomentIn = 22

  constructor(private readonly hooks: LifeHooks) {}

  syncBounds() {
    const b = this.hooks.getBounds()
    this.bounds = b
    this.currentX = b.x
    this.currentY = b.y
  }

  stopWalking() {
    if (this.dir !== 0 || this.targetX !== null) {
      this.dir = 0
      this.targetX = null
      this.hooks.onWalk(0, this.style, 0)
    }
  }

  setEnabled(value: boolean) {
    this.enabled = value
    if (!value) this.stopWalking()
    else this.nextRoamIn = 35 + Math.random() * 25
  }

  setCinemaLock(locked: boolean) {
    this.cinemaLock = locked
    if (locked) this.stopWalking()
    else {
      this.nextRoamIn = 45 + Math.random() * 30
      this.nextMomentIn = 24
    }
  }

  walkAcrossNow(preferredStyle?: WalkStyle) {
    this.syncBounds()
    const style = preferredStyle ?? this.pickStyle()
    if (!this.bounds) return
    const span = this.bounds.maxX - this.bounds.minX
    if (span < 60) return
    const mid = this.bounds.minX + span * 0.5
    const goLeft = this.currentX >= mid
    const margin = Math.min(48, span * 0.05)
    const dest = goLeft
      ? this.bounds.minX + margin + Math.random() * Math.min(220, span * 0.22)
      : this.bounds.maxX - margin - Math.random() * Math.min(220, span * 0.22)
    this.startWalkTo(dest, style)
  }

  private pickStyle(): WalkStyle {
    const r = Math.random()
    if (r < 0.30) return 'feminine'
    if (r < 0.54) return 'happy'
    if (r < 0.74) return 'behind-back'
    if (r < 0.89) return 'childish'
    return 'shy'
  }

  private startWalkTo(destX: number, style: WalkStyle) {
    if (!this.bounds) return
    const clamped = Math.max(this.bounds.minX, Math.min(this.bounds.maxX, destX))
    if (Math.abs(clamped - this.currentX) < 36) return
    this.style = style
    this.targetX = clamped
    this.dir = clamped > this.currentX ? 1 : -1
    // Gently keep her feet on the taskbar floor during walks if she was near the bottom.
    if (Math.abs(this.currentY - this.bounds.floorY) < 120) {
      this.currentY = this.bounds.floorY
    }
    this.hooks.onWalk(this.dir, this.style, 1)
  }

  update(dt: number) {
    if (!this.hooks.canRoam()) {
      this.stopWalking()
      return
    }

    // Actively walking across the full-screen canvas, locked pixel-for-pixel to the planted stance foot!
    if (this.targetX !== null && this.dir !== 0 && this.bounds) {
      const remaining = Math.abs(this.targetX - this.currentX)
      const easeOut = Math.min(1, Math.max(0.42, remaining / 75))
      const footDx = this.hooks.consumeWalkDxPx()
      const stepPx = Math.abs(footDx) > 0.001
        ? Math.abs(footDx)
        : FALLBACK_SPEEDS[this.style] * easeOut * dt * Math.max(0.75, Math.min(1.25, this.bounds.scale || 1))
      if (remaining <= stepPx + 1.5) {
        this.currentX = this.targetX
        this.hooks.movePet(this.currentX, this.currentY)
        this.stopWalking()
        this.nextRoamIn = 85 + Math.random() * 75
      } else {
        this.currentX += this.dir * stepPx
        this.hooks.movePet(this.currentX, this.currentY)
        this.hooks.onWalk(this.dir, this.style, easeOut)
      }
      return
    }

    if (!this.enabled || this.cinemaLock) return

    this.nextRoamIn -= dt
    this.nextMomentIn -= dt

    if (this.nextRoamIn <= 0) {
      this.nextRoamIn = 85 + Math.random() * 75
      this.syncBounds()
      if (!this.bounds) return
      const span = this.bounds.maxX - this.bounds.minX
      if (span < 100) return
      // Occasional leisurely stroll to the other side of the desktop
      const mid = this.bounds.minX + span * 0.5
      const dest = this.currentX >= mid
        ? this.bounds.minX + Math.random() * (span * 0.40)
        : mid + span * 0.10 + Math.random() * (span * 0.40)
      this.startWalkTo(dest, this.pickStyle())
      return
    }

    // Rich autonomous idle moments while standing still (stretching, waves, dances, blush, yawn, peek, etc.)
    if (this.nextMomentIn <= 0) {
      this.nextMomentIn = 20 + Math.random() * 22
      const r = Math.random()
      if (r < 0.14) {
        this.hooks.onIdleMoment('peek', '盯——让我看看你在忙什么。', 'neutral')
      } else if (r < 0.84) {
        const pick = RANDOM_IDLE_REACTIONS[Math.floor(Math.random() * RANDOM_IDLE_REACTIONS.length)]
        this.hooks.onIdleMoment('reaction', undefined, pick.emotion, pick.clip)
      } else if (r < 0.92) {
        this.hooks.onIdleMoment('emote', undefined, 'expr_03_cat_smug')
      } else {
        this.hooks.onIdleMoment('emote', undefined, 'happy')
      }
    }
  }
}
