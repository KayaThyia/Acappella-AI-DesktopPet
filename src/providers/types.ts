export type Emotion = 'happy' | 'pout' | 'thinking' | 'surprised'
export type State = 'idle' | 'thinking' | 'coding' | 'success' | 'error'
export type View = 'full' | 'half'
export type Credentials = { endpoint: string; key: string; model: string }
export type TtsMode = 'mute' | 'system' | 'minimax' | 'fish' | 'openai' | 'custom'
export type TtsConfig = Credentials & { mode: TtsMode; voice: string; extraJson: string; hideBubble: boolean }
export type AsrConfig = Credentials & { mode: 'system' | 'whisper'; language: string }
export interface LlmProfile {
  id: string
  name: string
  endpoint: string
  model: string
  key: string
}
export interface TtsProfile {
  id: string
  name: string
  mode: TtsMode
  endpoint: string
  model: string
  voice: string
  key: string
  extraJson: string
}
export interface PlacementPrefs {
  scale: number
  xRatio: number | null
  yRatio: number | null
  idlePose: string
  roamEnabled: boolean
  muted: boolean
  quickUseDsh: boolean
}
export type PerformanceMode = 'eco' | 'balanced' | 'high'
export interface Settings {
  character: string
  view: View
  performance?: PerformanceMode
  fisheye: { strength: number; durationMs: number; onError: boolean }
  llm: Credentials
  tts: TtsConfig
  asr: AsrConfig
  bridge: { enabled: boolean; port: number }
  placement?: PlacementPrefs
  llmProfiles?: LlmProfile[]
  ttsProfiles?: TtsProfile[]
}
export interface Turn { role: 'user' | 'assistant'; content: string }
export interface LlmProvider {
  reply(text: string, history: Turn[], image?: string, signal?: AbortSignal): Promise<{ text: string; emotion?: Emotion }>
}
export interface TtsProvider { speak(text: string, signal: AbortSignal): Promise<void> }
export interface AsrProvider { listen(signal: AbortSignal): Promise<string>; finish(): void }
export interface LiveRealtimeProvider {
  connect(options: { onTranscript: (text: string) => void; onAudio: (pcm: Float32Array) => void; signal: AbortSignal }): Promise<void>
  sendAudio(pcm: Float32Array, sampleRate: number): void
  disconnect(): void
}

export interface LlmPresetInfo {
  id: string
  name: string
  badge: string
  endpoint: string
  model: string
  models: Array<{ id: string; label: string }>
  needsKey: boolean
  keyPlaceholder: string
  keyHint: string
}

export const llmPresetList: LlmPresetInfo[] = [
  {
    id: 'DeepSeek',
    name: 'DeepSeek 官方',
    badge: '推荐',
    endpoint: 'https://api.deepseek.com/chat/completions',
    model: 'deepseek-chat',
    models: [
      { id: 'deepseek-chat', label: 'deepseek-chat（日常对话推荐）' },
      { id: 'deepseek-reasoner', label: 'deepseek-reasoner（深度思考）' },
    ],
    needsKey: true,
    keyPlaceholder: 'sk-xxxxxxxxxxxxxxxxxxxxxxxx',
    keyHint: '在 platform.deepseek.com 左侧「API keys」创建并粘贴，通常以 sk- 开头。',
  },
  {
    id: 'OpenAI',
    name: 'OpenAI / 中转',
    badge: '支持看屏',
    endpoint: 'https://api.openai.com/v1/chat/completions',
    model: 'gpt-4o-mini',
    models: [
      { id: 'gpt-4o-mini', label: 'gpt-4o-mini（高性价比 · 支持看屏）' },
      { id: 'gpt-4o', label: 'gpt-4o（全能多模态 · 支持看屏）' },
    ],
    needsKey: true,
    keyPlaceholder: 'sk-xxxxxxxxxxxxxxxxxxxxxxxx',
    keyHint: '使用中转站时，可在下方「高级：接口地址」只填中转域名，系统会自动补齐路径。',
  },
  {
    id: 'Gemini',
    name: 'Google Gemini',
    badge: '多模态',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    model: 'gemini-2.5-flash',
    models: [
      { id: 'gemini-2.5-flash', label: 'gemini-2.5-flash（快速 · 支持看屏）' },
      { id: 'gemini-2.5-pro', label: 'gemini-2.5-pro（旗舰推理）' },
    ],
    needsKey: true,
    keyPlaceholder: 'AIzaSyxxxxxxxxxxxxxxxx',
    keyHint: '在 Google AI Studio 获取 Gemini API Key，直接走 OpenAI 兼容端点。',
  },
  {
    id: 'SiliconFlow',
    name: '硅基流动',
    badge: '国内直连',
    endpoint: 'https://api.siliconflow.cn/v1/chat/completions',
    model: 'deepseek-ai/DeepSeek-V3',
    models: [
      { id: 'deepseek-ai/DeepSeek-V3', label: 'DeepSeek-V3（高速直连）' },
      { id: 'Qwen/Qwen2.5-VL-72B-Instruct', label: 'Qwen2.5-VL-72B（支持看屏）' },
    ],
    needsKey: true,
    keyPlaceholder: 'sk-xxxxxxxxxxxxxxxxxxxxxxxx',
    keyHint: '国内网络直连稳定，注册即可领取免费体验额度。',
  },
  {
    id: 'Qwen',
    name: '通义千问',
    badge: '国内直连',
    endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    model: 'qwen-plus',
    models: [
      { id: 'qwen-plus', label: 'qwen-plus（均衡推荐）' },
      { id: 'qwen-vl-plus', label: 'qwen-vl-plus（视觉看屏）' },
    ],
    needsKey: true,
    keyPlaceholder: 'sk-xxxxxxxxxxxxxxxxxxxxxxxx',
    keyHint: '在阿里云百炼控制台创建 API Key 后直接粘贴使用。',
  },
  {
    id: 'Ollama',
    name: '本地 Ollama',
    badge: '免费离线',
    endpoint: 'http://127.0.0.1:11434/v1/chat/completions',
    model: 'qwen2.5:7b',
    models: [
      { id: 'qwen2.5:7b', label: 'qwen2.5:7b（本地中文推荐）' },
      { id: 'gemma3', label: 'gemma3（谷歌轻量本地模型）' },
      { id: 'deepseek-r1:8b', label: 'deepseek-r1:8b（本地推理）' },
    ],
    needsKey: false,
    keyPlaceholder: '本地运行无需填写 API Key',
    keyHint: '先在本机运行 Ollama 并拉取模型，完全离线免费，API Key 留空即可。',
  },
]

export const llmPresets: Record<string, Pick<Credentials, 'endpoint' | 'model'>> = Object.fromEntries(
  llmPresetList.map(p => [p.id, { endpoint: p.endpoint, model: p.model }]),
)

export interface TtsPresetInfo {
  id: string
  name: string
  badge: string
  sub: string
  mode: TtsMode
  endpoint: string
  model: string
  models: Array<{ id: string; label: string }>
  voice: string
  voices: Array<{ id: string; label: string }>
  needsKey: boolean
  keyPlaceholder: string
  keyHint: string
  extraJson?: string
}

export const ttsPresetList: TtsPresetInfo[] = [
  {
    id: 'system',
    name: '系统自带语音',
    badge: '免配置',
    sub: '直接调用系统中文语音',
    mode: 'system',
    endpoint: '',
    model: '',
    models: [],
    voice: '',
    voices: [],
    needsKey: false,
    keyPlaceholder: '',
    keyHint: '直接调用 Windows 系统语音，无需填写 API Key，音色留空会自动选中文语音。',
  },
  {
    id: 'minimax',
    name: 'MiniMax 语音',
    badge: '拟人推荐',
    sub: 'speech-02-turbo · 少女音色',
    mode: 'minimax',
    endpoint: 'https://api.minimaxi.com/v1/t2a_v2',
    model: 'speech-02-turbo',
    models: [
      { id: 'speech-02-turbo', label: 'speech-02-turbo（极速低延迟 · 推荐）' },
      { id: 'speech-02-hd', label: 'speech-02-hd（高清自然情感）' },
      { id: 'speech-2.6-turbo', label: 'speech-2.6-turbo（新一代极速）' },
      { id: 'speech-2.6-hd', label: 'speech-2.6-hd（新一代旗舰）' },
    ],
    voice: 'female-shaonv',
    voices: [
      { id: 'female-shaonv', label: 'female-shaonv（青涩少女 · 推荐）' },
      { id: 'lovely_girl', label: 'lovely_girl（元气可爱少女）' },
      { id: 'female-tianmei', label: 'female-tianmei（甜美温柔女声）' },
      { id: 'female-yujie', label: 'female-yujie（知性御姐音）' },
      { id: 'Chinese (Mandarin)_Sweet_Girl', label: 'Sweet_Girl（甜心女孩）' },
    ],
    needsKey: true,
    keyPlaceholder: 'eyJhbGciOi... 或 sk-api-...',
    keyHint: '在 MiniMax 开放平台（platform.minimaxi.com）创建 API Key 粘贴即可；国际版可在下方高级地址改用 api.minimax.io/v1/t2a_v2。',
  },
  {
    id: 'siliconflow',
    name: '硅基流动语音',
    badge: '国内直连',
    sub: 'CosyVoice2 · 免费额度',
    mode: 'openai',
    endpoint: 'https://api.siliconflow.cn/v1/audio/speech',
    model: 'FunAudioLLM/CosyVoice2-0.5B',
    models: [
      { id: 'FunAudioLLM/CosyVoice2-0.5B', label: 'CosyVoice2-0.5B（自然中文推荐）' },
      { id: 'fishaudio/fish-speech-1.5', label: 'Fish Speech 1.5' },
    ],
    voice: 'FunAudioLLM/CosyVoice2-0.5B:bella',
    voices: [
      { id: 'FunAudioLLM/CosyVoice2-0.5B:bella', label: 'Bella（活泼少女 · 推荐）' },
      { id: 'FunAudioLLM/CosyVoice2-0.5B:diana', label: 'Diana（甜美女声）' },
      { id: 'FunAudioLLM/CosyVoice2-0.5B:claire', label: 'Claire（温柔女声）' },
      { id: 'FunAudioLLM/CosyVoice2-0.5B:anna', label: 'Anna（沉稳女声）' },
    ],
    needsKey: true,
    keyPlaceholder: 'sk-xxxxxxxxxxxxxxxxxxxxxxxx',
    keyHint: '直接复用硅基流动的 API Key，国内直连无需代理，支持口型实时同步。',
  },
  {
    id: 'fish',
    name: 'Fish Audio',
    badge: '二次元声线',
    sub: '海量社区动漫角色音色',
    mode: 'fish',
    endpoint: 'https://api.fish.audio/v1/tts',
    model: 's1',
    models: [
      { id: 's1', label: 's1（最新高表现力）' },
      { id: 'speech-1.6', label: 'speech-1.6（经典稳定）' },
    ],
    voice: '',
    voices: [],
    needsKey: true,
    keyPlaceholder: '粘贴 Fish Audio API Key',
    keyHint: '在 fish.audio 获取 API Key；音色栏填入任意社区声音的 reference_id（留空则使用默认声线）。',
  },
  {
    id: 'openai',
    name: 'OpenAI / 兼容',
    badge: '通用标准',
    sub: 'gpt-4o-mini-tts · tts-1',
    mode: 'openai',
    endpoint: 'https://api.openai.com/v1/audio/speech',
    model: 'gpt-4o-mini-tts',
    models: [
      { id: 'gpt-4o-mini-tts', label: 'gpt-4o-mini-tts（新一代自然语音）' },
      { id: 'tts-1', label: 'tts-1（经典低延迟）' },
      { id: 'tts-1-hd', label: 'tts-1-hd（高清）' },
    ],
    voice: 'nova',
    voices: [
      { id: 'nova', label: 'nova（活泼女声 · 推荐）' },
      { id: 'shimmer', label: 'shimmer（柔和女声）' },
      { id: 'alloy', label: 'alloy（中性平衡）' },
      { id: 'coral', label: 'coral（明快温暖）' },
    ],
    needsKey: true,
    keyPlaceholder: 'sk-xxxxxxxxxxxxxxxxxxxxxxxx',
    keyHint: '支持 OpenAI 官方及所有 /v1/audio/speech 兼容中转站，中转域名可在下方高级设置修改。',
  },
  {
    id: 'local',
    name: '本地 / 静音',
    badge: '离线定制',
    sub: 'GPT-SoVITS · CosyVoice · 静音',
    mode: 'custom',
    endpoint: 'http://127.0.0.1:9880/tts',
    model: '',
    models: [],
    voice: '',
    voices: [],
    needsKey: false,
    keyPlaceholder: '本地服务一般无需 API Key',
    keyHint: '支持本机部署的 GPT-SoVITS v2、CosyVoice，或点下方按钮一键切换静音模式。',
    extraJson: JSON.stringify({ text_lang: 'zh', prompt_lang: 'zh', ref_audio_path: 'reference.wav', prompt_text: '', media_type: 'wav' }, null, 2),
  },
]

export const defaults: Settings = {
  character: 'deepseek-maid',
  view: 'full',
  performance: 'balanced',
  fisheye: { strength: 1, durationMs: 2500, onError: false },
  llm: { endpoint: llmPresets.DeepSeek.endpoint, model: llmPresets.DeepSeek.model, key: '' },
  tts: { mode: 'system', endpoint: 'https://api.openai.com/v1/audio/speech', model: 'tts-1', voice: '', key: '', extraJson: '{}', hideBubble: false },
  asr: { mode: 'system', endpoint: 'http://127.0.0.1:8080/v1/audio/transcriptions', model: 'whisper-1', language: 'zh', key: '' },
  bridge: { enabled: true, port: 19820 },
  placement: { scale: 1.0, xRatio: null, yRatio: null, idlePose: 'idle-maid', roamEnabled: true, muted: false, quickUseDsh: true },
  llmProfiles: [],
  ttsProfiles: [],
}

export function readSettings(saved: Partial<Settings>): Settings {
  return {
    ...defaults,
    ...saved,
    fisheye: { ...defaults.fisheye, ...saved.fisheye },
    bridge: { ...defaults.bridge, ...saved.bridge },
    llm: { ...defaults.llm, ...saved.llm },
    tts: { ...defaults.tts, ...saved.tts },
    asr: { ...defaults.asr, ...saved.asr },
    placement: { ...defaults.placement!, ...(saved.placement || {}) },
    llmProfiles: Array.isArray(saved.llmProfiles) ? saved.llmProfiles : [],
    ttsProfiles: Array.isArray(saved.ttsProfiles) ? saved.ttsProfiles : [],
  }
}
