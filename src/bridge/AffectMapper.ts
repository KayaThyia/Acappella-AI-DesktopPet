import type { ReactionClip } from './AgentBridge'

export type AffectSource = 'user' | 'reasoning' | 'assistant'

export interface AffectDecision {
  expression: string
  weight: number
  durationMs: number
  reaction?: ReactionClip
  fisheye?: boolean
  priority: number
}

interface AffectRule {
  id: string
  pattern: RegExp
  expression: string
  weight: number
  durationMs: number
  reaction?: ReactionClip
  fisheye?: boolean
  priority: number
  sources?: AffectSource[]
}

// Bilingual (Chinese + English) semantic rules tailored to DeepSeek-娘's 12 bespoke expressions
// and studio mocap reactions, distinguishing user speech vs live model reasoning chains!
const RULES: AffectRule[] = [
  // 1. Panic / Critical Error / Crash (highest priority)
  {
    id: 'panic-error',
    pattern: /破防|崩溃|报错|致命|完蛋|炸了|惨了|糟糕|居然挂了|failed|fatal|exception|traceback|crash|panic|segfault|syntaxerror|typeerror/i,
    expression: 'expr_08_scream',
    weight: 0.92,
    durationMs: 3600,
    priority: 95,
  },
  // 2. Eureka / Found root cause / Solved! (especially expressive in reasoning chains!)
  {
    id: 'eureka-found',
    pattern: /破案了|原来如此|找到了|发现了|搞定|成功了|太棒了|完美|bingo|eureka|aha!|root cause|fixed|solved|passed all/i,
    expression: 'expr_04_star_eyes',
    weight: 0.95,
    durationMs: 3600,
    reaction: 'cheer',
    priority: 88,
  },
  // 3. Praise / Love / Cute from user -> Starry eyes or fang laugh + blush/happy!
  {
    id: 'user-praise',
    pattern: /好可爱|真可爱|太可爱|喜欢你|爱你|最棒|真厉害|厉害|真聪明|夸夸|谢谢|感谢|辛苦了|好棒|好看|漂亮|牛逼|强啊|good job|awesome|cute|love you|thank/i,
    expression: 'expr_04_star_eyes',
    weight: 0.95,
    durationMs: 3800,
    reaction: 'blush',
    priority: 86,
    sources: ['user'],
  },
  // 4. Affection / Shy / Petting from user
  {
    id: 'user-shy',
    pattern: /摸摸头|摸头|贴贴|抱抱|亲亲|害羞|脸红|老婆|女仆|乖乖|好乖|pat|hug|blush/i,
    expression: 'expr_02_fang_laugh',
    weight: 0.88,
    durationMs: 3600,
    reaction: 'blush',
    priority: 84,
    sources: ['user'],
  },
  // 5. Scolding / Complaint / Impatience from user -> Pout or teary
  {
    id: 'user-pout',
    pattern: /笨蛋|傻瓜|不行|怎么又|搞错了|不对|生气|讨厌|快点|催|别偷懒|怎么这么慢|stupid|wrong|bad|annoying|hurry/i,
    expression: 'expr_05_pout',
    weight: 0.95,
    durationMs: 3800,
    priority: 82,
    sources: ['user'],
  },
  // 6. Sad / Apology / Sorry / Pity -> Teary
  {
    id: 'teary-sorry',
    pattern: /委屈|对不起|抱歉|难过|哭了|伤心|遗憾|可惜|失败了|救命|sorry|apologize|unfortunately|sad/i,
    expression: 'expr_06_teary',
    weight: 0.90,
    durationMs: 3500,
    priority: 76,
  },
  // 7. Awkward / Oops / Mistake in reasoning or reply
  {
    id: 'awkward-oops',
    pattern: /尴尬|社死|失误|写错了|漏掉了|忘了|手滑|乌龙|竟然忘了|oops|my bad|awkward|typo|missed/i,
    expression: 'expr_12_awkward',
    weight: 0.90,
    durationMs: 3400,
    priority: 78,
  },
  // 8. Speechless / Jidome / Disbelief
  {
    id: 'jidome-speechless',
    pattern: /无语|离谱|逆天|服了|居然是|又是这个|什么鬼|迷惑|wtf|ridiculous|weird|strange|odd/i,
    expression: 'expr_10_jidome',
    weight: 0.92,
    durationMs: 3400,
    priority: 74,
  },
  // 9. Disgust / Messy legacy code / Ugh
  {
    id: 'disgust-messy',
    pattern: /嫌弃|恶心|好脏|屎山|乱七八糟|丑死了|糟透了|ugh|gross|horrible|messy/i,
    expression: 'expr_11_disgust',
    weight: 0.88,
    durationMs: 3200,
    priority: 72,
  },
  // 10. Playful / Teasing / Tongue out
  {
    id: 'playful-tongue',
    pattern: /略略|吐舌|调皮|嘿嘿|嘻嘻|搞怪|开玩笑|恶作剧|摸鱼|hehe|tease|prank|jk/i,
    expression: 'expr_07_tongue',
    weight: 0.92,
    durationMs: 3400,
    priority: 75,
  },
  // 11. Smug / Confident / Easy win
  {
    id: 'cat-smug',
    pattern: /得意|小意思|轻松|拿捏|洒洒水|包在我身上|哼哼|稳了|毫无疑问|easy|piece of cake|got it|nailed it/i,
    expression: 'expr_03_cat_smug',
    weight: 0.92,
    durationMs: 3400,
    priority: 73,
  },
  // 12. Laughing / Happy / Celebration
  {
    id: 'fang-laugh',
    pattern: /哈哈|大笑|开心|高兴|太好了|耶|万岁|庆祝|跳舞|haha|lol|yay|happy|celebrate/i,
    expression: 'expr_02_fang_laugh',
    weight: 0.90,
    durationMs: 3400,
    priority: 70,
  },
  // 13. Sleepy / Tired / Late night
  {
    id: 'sleepy-tired',
    pattern: /好困|困了|睡觉|晚安|熬夜|好累|打哈欠|休息|sleepy|tired|goodnight|yawn/i,
    expression: 'relaxed',
    weight: 0.90,
    durationMs: 3800,
    reaction: 'sleepy',
    priority: 68,
    sources: ['user', 'assistant'],
  },
  // 14. Peek / Look at screen / Stare
  {
    id: 'peek-stare',
    pattern: /盯着你|看我|贴脸|鱼眼|凑近|看看屏幕|peek|stare|fisheye/i,
    expression: 'expr_04_star_eyes',
    weight: 0.85,
    durationMs: 3000,
    fisheye: true,
    priority: 80,
    sources: ['user'],
  },
  // 15. Deep Thinking / Investigating / Reasoning hesitation (great default for reasoning streams!)
  {
    id: 'deep-thinking',
    pattern: /等等|先看看|排查|分析一下|奇怪|为什么|怎么回事|需要确认|思考|推演|检查|怀疑|可能因为|wait|let me check|investigat|hmm|wonder|why did|let's trace/i,
    expression: 'expr_09_thinking',
    weight: 0.88,
    durationMs: 3200,
    priority: 55,
  },
]

export class AffectMapper {
  private lastAppliedAt = 0
  private lastPriority = 0
  private lastExpression = ''

  /** Analyze text from user / reasoning chain / assistant and return a smoothed expression decision. */
  analyze(text: string, source: AffectSource = 'reasoning', now = performance.now()): AffectDecision | null {
    const clean = text.trim()
    if (!clean) return null
    let best: AffectRule | null = null
    for (const rule of RULES) {
      if (rule.sources && !rule.sources.includes(source)) continue
      if (rule.pattern.test(clean)) {
        if (!best || rule.priority > best.priority) best = rule
      }
    }
    if (!best) return null

    // Cooldown prevents streaming reasoning tokens from jittering her face rapidly,
    // while allowing higher-priority emotions (e.g. panic / eureka) to break through immediately!
    const minCooldown = source === 'user' ? 450 : 1700
    const elapsed = now - this.lastAppliedAt
    if (elapsed < minCooldown) {
      if (best.priority <= this.lastPriority + 12) return null
    }
    if (best.expression === this.lastExpression && elapsed < 2600) {
      return null
    }

    this.lastAppliedAt = now
    this.lastPriority = best.priority
    this.lastExpression = best.expression
    return {
      expression: best.expression,
      weight: best.weight,
      durationMs: best.durationMs,
      // Only trigger full-body reaction clips on user messages or high-confidence assistant/eureka moments
      reaction: (source === 'user' || best.priority >= 88) ? best.reaction : undefined,
      fisheye: best.fisheye,
      priority: best.priority,
    }
  }
}
