import type { TtsConfig, TtsProvider } from './types'
import { post } from './http'
import { localUsage } from './usage'
import { LipSync } from '../stage/LipSync'

export function sentences(text: string) {
  return (text.match(/[^。！？!?\n]+[。！？!?]*|[。！？!?]+/gu) ?? [text])
    .flatMap(part => part.match(/[\s\S]{1,220}/gu) ?? [])
    .map(s => s.trim())
    .filter(Boolean)
}

function hexToArrayBuffer(hex: string): ArrayBuffer {
  const clean = hex.trim()
  const len = clean.length >> 1
  const out = new Uint8Array(len)
  for (let i = 0; i < len; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  }
  return out.buffer
}

function mapMiniMaxProsody(mood?: string, fast?: boolean): { emotion?: string; speed: number } {
  const m = String(mood || '').toLowerCase()
  let emotion: string | undefined
  let speed = fast ? 1.12 : 1.0
  if (/(happy|fang_laugh|star_eyes|cat_smug|tongue|cheer)/.test(m)) {
    emotion = 'happy'
    speed = fast ? 1.14 : 1.04
  } else if (/(teary|sad)/.test(m)) {
    emotion = 'sad'
    speed = 0.94
  } else if (/(pout|angry)/.test(m)) {
    emotion = 'angry'
    speed = fast ? 1.12 : 1.04
  } else if (/(scream|surprised)/.test(m)) {
    emotion = 'surprised'
    speed = fast ? 1.16 : 1.08
  } else if (/(disgust|jidome)/.test(m)) {
    emotion = 'disgusted'
    speed = 0.98
  } else if (/(awkward|fear)/.test(m)) {
    emotion = 'fearful'
    speed = 1.02
  }
  return { emotion, speed }
}

export function isTtsConfigured(config: TtsConfig): boolean {
  if (config.mode === 'mute') return false
  if (config.mode === 'system') return 'speechSynthesis' in window
  const endpoint = config.endpoint?.trim() || ''
  if (!endpoint) return false
  if (config.mode === 'minimax' || config.mode === 'fish' || config.mode === 'openai') {
    const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(\/|$)/i.test(endpoint)
    if (!isLocal && !config.key?.trim()) return false
  }
  return true
}

export class SpeechOutput implements TtsProvider {
  constructor(
    private config: TtsConfig,
    private lip: LipSync,
    private fromDsh = false,
    private mood?: string,
    private fast = false,
  ) {}

  async speak(text: string, signal: AbortSignal) {
    if (!isTtsConfigured(this.config)) return
    const parts = sentences(text)
    for (const part of parts) {
      signal.throwIfAborted()
      if (this.config.mode === 'system') {
        await this.synthesize(part, signal)
      } else if (this.config.mode === 'minimax') {
        const audio = await this.fetchMiniMax(part, signal)
        localUsage.recordTts(part.length, this.fromDsh)
        await this.lip.play(audio, signal)
      } else if (this.config.mode === 'fish') {
        const payload: Record<string, unknown> = { text: part, format: 'mp3' }
        if (this.config.voice.trim()) payload.reference_id = this.config.voice.trim()
        const extraHeaders = this.config.model.trim() ? { model: this.config.model.trim() } : undefined
        const response = await post('tts', this.config, payload, signal, extraHeaders)
        const buf = await response.arrayBuffer()
        localUsage.recordTts(part.length, this.fromDsh)
        await this.lip.play(buf, signal)
      } else if (this.config.mode === 'custom') {
        const extra = JSON.parse(this.config.extraJson || '{}')
        if (extra === null || Array.isArray(extra) || typeof extra !== 'object') {
          throw Error('自定义语音参数需要 JSON 对象')
        }
        const response = await post('tts', this.config, { ...extra, text: part }, signal)
        const buf = await response.arrayBuffer()
        localUsage.recordTts(part.length, this.fromDsh)
        await this.lip.play(buf, signal)
      } else {
        // Standard OpenAI / SiliconFlow / compatible /v1/audio/speech
        const payload = {
          input: part,
          model: this.config.model,
          voice: this.config.voice,
          response_format: 'mp3',
        }
        const response = await post('tts', this.config, payload, signal)
        const buf = await response.arrayBuffer()
        localUsage.recordTts(part.length, this.fromDsh)
        await this.lip.play(buf, signal)
      }
    }
  }

  private async fetchMiniMax(part: string, signal: AbortSignal, allowEmotion = true): Promise<ArrayBuffer> {
    const prosody = mapMiniMaxProsody(this.mood, this.fast)
    const voiceSetting: Record<string, unknown> = {
      voice_id: this.config.voice || 'female-shaonv',
      speed: prosody.speed,
      vol: 1.0,
      pitch: 0,
    }
    if (allowEmotion && prosody.emotion) {
      voiceSetting.emotion = prosody.emotion
    }
    const payload = {
      model: this.config.model || 'speech-02-turbo',
      text: part,
      stream: false,
      output_format: 'hex',
      voice_setting: voiceSetting,
      audio_setting: {
        sample_rate: 32000,
        bitrate: 128000,
        format: 'mp3',
        channel: 1,
      },
    }
    const response = await post('tts', this.config, payload, signal)
    const json = await response.json() as {
      base_resp?: { status_code?: number; status_msg?: string }
      data?: { audio?: string }
    }
    const code = json?.base_resp?.status_code
    if (typeof code === 'number' && code !== 0) {
      // If a specific model rejects the optional emotion field, gracefully retry once without emotion!
      if (allowEmotion && prosody.emotion && /emotion/i.test(String(json.base_resp?.status_msg || ''))) {
        return this.fetchMiniMax(part, signal, false)
      }
      throw Error(`MiniMax 语音返回错误（${code}）：${json.base_resp?.status_msg || '请检查 API Key、音色 ID 或账户余额'}`)
    }
    const hex = json?.data?.audio
    if (typeof hex !== 'string' || hex.length < 16) {
      throw Error('MiniMax 语音未返回有效音频数据，请检查模型与音色 ID')
    }
    return hexToArrayBuffer(hex)
  }

  private synthesize(part: string, signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
      if (!('speechSynthesis' in window)) {
        reject(Error('系统缺少语音合成，请切换在线 TTS'))
        return
      }
      const utterance = new SpeechSynthesisUtterance(part)
      utterance.lang = /[\u3400-\u9fff]/u.test(part) ? 'zh-CN' : navigator.language
      const voice = speechSynthesis.getVoices().find(v => v.name === this.config.voice)
      if (voice) utterance.voice = voice
      let settled = false
      const done = (err?: unknown) => {
        if (settled) return
        settled = true
        this.lip.systemSpeaking = false
        signal.removeEventListener('abort', cancel)
        err ? reject(err) : resolve()
      }
      const cancel = () => { done(signal.reason); speechSynthesis.cancel() }
      signal.addEventListener('abort', cancel, { once: true })
      utterance.onstart = () => { if (!settled) this.lip.systemSpeaking = true }
      utterance.onend = () => done()
      utterance.onerror = e => done(Error('系统语音：' + e.error))
      speechSynthesis.speak(utterance)
    })
  }
}
