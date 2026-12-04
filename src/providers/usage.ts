export interface LocalUsageSnapshot {
  date: string
  ttsCalls: number
  ttsChars: number
  ttsFromDshCalls: number
  ttsFromDshChars: number
  localLlmCalls: number
  localLlmInput: number
  localLlmOutput: number
}

const STORAGE_KEY = 'deepseek-pet-local-usage-v1'
const todayStr = () => new Date().toISOString().slice(0, 10)

function blank(): LocalUsageSnapshot {
  return {
    date: todayStr(),
    ttsCalls: 0,
    ttsChars: 0,
    ttsFromDshCalls: 0,
    ttsFromDshChars: 0,
    localLlmCalls: 0,
    localLlmInput: 0,
    localLlmOutput: 0,
  }
}

class LocalUsageTracker {
  private data: LocalUsageSnapshot
  private listeners = new Set<(snap: LocalUsageSnapshot) => void>()

  constructor() {
    this.data = this.load()
  }

  private load(): LocalUsageSnapshot {
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      if (!raw) return blank()
      const parsed = JSON.parse(raw) as Partial<LocalUsageSnapshot>
      return { ...blank(), ...parsed, date: parsed.date || todayStr() }
    } catch {
      return blank()
    }
  }

  private save() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(this.data)) } catch {}
    const snap = this.snapshot()
    for (const fn of this.listeners) fn(snap)
  }

  snapshot(): LocalUsageSnapshot {
    return { ...this.data }
  }

  subscribe(fn: (snap: LocalUsageSnapshot) => void) {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  recordTts(chars: number, fromDsh: boolean) {
    if (chars <= 0) return
    this.data.ttsCalls += 1
    this.data.ttsChars += chars
    if (fromDsh) {
      this.data.ttsFromDshCalls += 1
      this.data.ttsFromDshChars += chars
    }
    this.save()
  }

  recordLocalLlm(inputTokens: number, outputTokens: number) {
    this.data.localLlmCalls += 1
    this.data.localLlmInput += Math.max(0, Math.round(inputTokens))
    this.data.localLlmOutput += Math.max(0, Math.round(outputTokens))
    this.save()
  }

  reset() {
    this.data = blank()
    this.save()
  }
}

export const localUsage = new LocalUsageTracker()
