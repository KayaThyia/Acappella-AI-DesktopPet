import { llmPresetList, ttsPresetList, type LlmPresetInfo, type TtsPresetInfo, type LlmProfile, type TtsProfile, type Settings, type View } from '../providers/types'
import { CompatibleLLM } from '../providers/llm'
import { localUsage, type LocalUsageSnapshot } from '../providers/usage'
import type { CharacterPack, DshPluginConfig, DshTelemetry, KnowledgeEntry } from '../bridge/AgentBridge'

type Actions = {
  save: (s: Settings) => Promise<void>
  view: (mode: View) => void
  character: (id: string) => Promise<void>
  fisheye: (ms: number, strength: number) => void
  motion: (file: string | File) => Promise<void>
  stopMotion: () => void
  testVoice?: (s: Settings) => Promise<void>
  sendBridgeCommand?: (cmd: Record<string, unknown>) => Promise<void>
  onClose?: () => void
}

function fmtTok(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(2) + 'M'
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'k'
  return String(Math.round(n))
}

/** Auto-complete OpenAI-compatible chat completions endpoint if user pastes a bare host or /v1 URL. */
export function normalizeChatEndpoint(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) throw Error('请填写 AI 接口地址')
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : 'https://' + trimmed
  const url = new URL(withProto)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw Error('接口地址仅支持 HTTP 或 HTTPS')
  }
  const p = url.pathname.replace(/\/+$/, '')
  if (!p || p === '') {
    url.pathname = url.hostname.includes('deepseek.com') ? '/chat/completions' : '/v1/chat/completions'
  } else if (/\/(v1|v3|openai|compatible-mode\/v1)$/i.test(p)) {
    url.pathname = p + '/chat/completions'
  }
  return url.href
}

function normalizeHttpUrl(raw: string, label: string): string {
  const trimmed = raw.trim()
  if (!trimmed) throw Error(`请填写${label}地址`)
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : 'https://' + trimmed
  const url = new URL(withProto)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw Error(`${label}仅支持 HTTP 或 HTTPS`)
  }
  return url.href
}

function matchPreset(endpoint: string): LlmPresetInfo | undefined {
  const low = endpoint.toLowerCase()
  return llmPresetList.find(p => {
    try {
      const ph = new URL(p.endpoint).hostname
      return low.includes(ph)
    } catch { return false }
  })
}

function matchTtsPreset(tts: Settings['tts']): TtsPresetInfo {
  if (tts.mode === 'system') return ttsPresetList.find(p => p.id === 'system')!
  if (tts.mode === 'minimax') return ttsPresetList.find(p => p.id === 'minimax')!
  if (tts.mode === 'fish') return ttsPresetList.find(p => p.id === 'fish')!
  if (tts.mode === 'mute' || tts.mode === 'custom') return ttsPresetList.find(p => p.id === 'local')!
  const low = (tts.endpoint || '').toLowerCase()
  if (low.includes('siliconflow')) return ttsPresetList.find(p => p.id === 'siliconflow')!
  return ttsPresetList.find(p => p.id === 'openai')!
}

export class SettingsModal {
  readonly el = document.querySelector<HTMLDialogElement>('#settings')!
  isDragging = false
  private positioned = false
  private current!: Settings
  private activePreset: LlmPresetInfo = llmPresetList[0]
  private activeTtsPreset: TtsPresetInfo = ttsPresetList[0]
  private activeTab = 'ai'
  private dshTelemetry: DshTelemetry = { connected: false }
  private kbFilter: 'all' | 'character' | 'meme' | 'auto' = 'all'
  private kbEditingId: string | null = null

  private q = <T extends HTMLElement = HTMLElement>(sel: string) => this.el.querySelector<T>(sel)!
  private input = (id: string) => this.el.querySelector<HTMLInputElement>('#' + id)!
  private selectEl = (id: string) => this.el.querySelector<HTMLSelectElement>('#' + id)!
  private value = (id: string) => (this.el.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('#' + id)?.value ?? '').trim()

  constructor(private actions: Actions) {
    const presetCards = llmPresetList.map(p => `
      <button type="button" class="preset-card" data-preset="${p.id}">
        <span class="preset-top"><strong>${p.name}</strong><em class="badge">${p.badge}</em></span>
        <span class="preset-sub">${p.model}</span>
      </button>
    `).join('')

    const ttsCards = ttsPresetList.map(p => `
      <button type="button" class="preset-card" data-tts-preset="${p.id}">
        <span class="preset-top"><strong>${p.name}</strong><em class="badge">${p.badge}</em></span>
        <span class="preset-sub">${p.sub}</span>
      </button>
    `).join('')

    this.el.innerHTML = `
      <form id="prefs" novalidate>
        <header class="dialog-head">
          <div class="head-title">
            <h1 id="settings-title">阿卡贝拉 · Acappella 设置</h1>
            <span class="head-sub">可按住顶部拖动 · 窗口外可直接点击复制 Key</span>
          </div>
          <button type="button" class="icon" id="close-prefs" aria-label="关闭">×</button>
        </header>

        <nav class="tab-bar" role="tablist">
          <button type="button" class="tab active" data-tab="ai" role="tab">AI 对话</button>
          <button type="button" class="tab" data-tab="voice" role="tab">语音与听觉</button>
          <button type="button" class="tab" data-tab="stage" role="tab">角色与互动</button>
          <button type="button" class="tab" data-tab="dev" role="tab">DSH 联动</button>
          <button type="button" class="tab" data-tab="kb" role="tab">角色与梗库</button>
        </nav>

        <div class="dialog-body">
          <!-- TAB 1: AI 对话 -->
          <section class="tab-panel active" data-panel="ai">
            <div class="profile-bar">
              <div class="row" style="justify-content:space-between">
                <span class="mini-label">已保存的 AI API 方案（多 Key 一键秒切）</span>
                <div class="row" style="gap:6px">
                  <input id="llm-prof-name" type="text" placeholder="方案名（可留空自动命名）" style="width:155px;padding:4px 8px;font-size:12px">
                  <button type="button" id="llm-prof-save" class="chip-btn">+ 存为方案</button>
                </div>
              </div>
              <div id="llm-prof-list" class="profile-chips"></div>
            </div>

            <div class="step-head"><span class="step-num">1</span>选择 AI 服务商（点一下自动填好地址与模型）</div>
            <div class="preset-grid">${presetCards}</div>

            <div class="step-head"><span class="step-num">2</span>粘贴 API Key</div>
            <div class="key-row">
              <input id="llm-key" type="password" autocomplete="off" placeholder="sk-xxxxxxxxxxxxxxxxxxxxxxxx">
              <button type="button" id="toggle-key" class="ghost-btn" title="显示或隐藏密钥">显示</button>
            </div>
            <p id="llm-hint" class="hint-box"></p>

            <div class="step-head"><span class="step-num">3</span>选择或填写模型</div>
            <div class="model-box">
              <select id="llm-model-pick"></select>
              <input id="llm-model" type="text" placeholder="输入模型名称，例如 deepseek-chat">
            </div>

            <div class="test-bar">
              <button type="button" id="test-llm" class="accent-btn">保存并测试连接</button>
              <span id="test-result" class="test-status" role="status"></span>
            </div>

            <details class="adv-box" id="llm-adv">
              <summary>高级：自定义接口地址 / 中转站域名</summary>
              <label>接口地址（支持只填域名或 /v1，保存时自动补全）
                <input id="llm-url" type="url" placeholder="https://api.deepseek.com/chat/completions">
              </label>
              <small>点击对话栏「看屏」会把当前主屏缩略图发送给所选模型；如需看屏，推荐 OpenAI、Gemini 或视觉模型。</small>
            </details>
          </section>

          <!-- TAB 2: 语音与听觉 -->
          <section class="tab-panel" data-panel="voice">
            <div class="profile-bar">
              <div class="row" style="justify-content:space-between">
                <span class="mini-label">已保存的语音 API 方案（多音色 / 多 Key 一键切换）</span>
                <div class="row" style="gap:6px">
                  <input id="tts-prof-name" type="text" placeholder="方案名（可留空自动命名）" style="width:155px;padding:4px 8px;font-size:12px">
                  <button type="button" id="tts-prof-save" class="chip-btn">+ 存为方案</button>
                </div>
              </div>
              <div id="tts-prof-list" class="profile-chips"></div>
            </div>

            <div class="step-head"><span class="step-num">1</span>选择角色语音引擎（点一下自动填好接口与音色）</div>
            <div class="preset-grid">${ttsCards}</div>
            <input id="tts-mode" type="hidden" value="system">

            <div id="tts-local-switch" class="row" style="margin-top:10px" hidden>
              <span class="mini-label">快捷切换：</span>
              <button type="button" class="chip-btn" data-tts-tpl="mute">静音（仅文字气泡）</button>
              <button type="button" class="chip-btn" data-tts-tpl="gpt">GPT-SoVITS v2</button>
              <button type="button" class="chip-btn" data-tts-tpl="cosy">CosyVoice 本地</button>
            </div>

            <div id="tts-system-box" class="sub-card">
              <label>系统音色名称（留空自动选用 Windows 中文语音）
                <input id="voice" type="text" placeholder="留空自动选择，例如 Xiaoxiao / Huihui">
              </label>
            </div>

            <div id="tts-remote-box" class="sub-card" hidden>
              <div id="tts-key-wrap">
                <div class="step-head" style="margin-top:0"><span class="step-num">2</span>粘贴语音 API Key</div>
                <div class="key-row">
                  <input id="tts-key" type="password" autocomplete="off" placeholder="粘贴 API Key">
                  <button type="button" id="toggle-tts-key" class="ghost-btn">显示</button>
                </div>
              </div>
              <p id="tts-hint" class="hint-box"></p>

              <div class="step-head"><span class="step-num">3</span>选择音色与模型</div>
              <div class="two-col">
                <label style="margin:0">音色 / Voice ID
                  <select id="tts-voice-pick"></select>
                  <input id="voice-remote" type="text" placeholder="输入音色 ID 或克隆音色 ID">
                </label>
                <label style="margin:0">语音模型
                  <select id="tts-model-pick"></select>
                  <input id="tts-model" type="text" placeholder="输入语音模型名称">
                </label>
              </div>

              <details class="adv-box" id="tts-adv">
                <summary>高级：自定义语音接口地址 / 附加 JSON 参数</summary>
                <label>语音接口地址
                  <input id="tts-url" type="url" placeholder="https://api.minimaxi.com/v1/t2a_v2">
                </label>
                <div id="tts-region-chips" class="row" style="margin:6px 0" hidden>
                  <span class="mini-label">MiniMax 节点：</span>
                  <button type="button" class="chip-btn" data-minimax-host="https://api.minimaxi.com/v1/t2a_v2">国内版（minimaxi.com）</button>
                  <button type="button" class="chip-btn" data-minimax-host="https://api.minimax.io/v1/t2a_v2">国际版（minimax.io）</button>
                </div>
                <label id="tts-json-wrap">自定义 POST 附加字段（仅本地 TTS 需要）
                  <textarea id="tts-json" spellcheck="false"></textarea>
                </label>
              </details>
            </div>

            <div class="test-bar" id="tts-test-bar">
              <button type="button" id="test-tts" class="accent-btn">保存并试听一句</button>
              <label class="check" style="margin:0"><input id="hide-bubble" type="checkbox"> 朗读时隐藏气泡</label>
              <span id="tts-test-result" class="test-status" role="status"></span>
            </div>

            <details class="adv-box" style="margin-top:14px">
              <summary>语音输入（麦克风识别设置）</summary>
              <div class="row" style="margin-top:8px">
                <label style="flex:1;margin:0">识别方式
                  <select id="asr-mode">
                    <option value="system">系统自带语音识别（免配置）</option>
                    <option value="whisper">Whisper 兼容 HTTP 接口</option>
                  </select>
                </label>
                <label style="width:110px;margin:0">语言代码
                  <input id="language" type="text" placeholder="zh">
                </label>
              </div>
              <div id="asr-remote-box" class="sub-card" hidden>
                <label>Whisper 接口地址 <input id="asr-url" type="url"></label>
                <div class="two-col">
                  <label>模型名称 <input id="asr-model" type="text"></label>
                  <label>API Key（可留空） <input id="asr-key" type="password" autocomplete="off"></label>
                </div>
              </div>
            </details>
          </section>

          <!-- TAB 3: 角色与互动 -->
          <section class="tab-panel" data-panel="stage">
            <div class="two-col">
              <label>当前角色包 <select id="character"></select></label>
              <label>默认视距
                <select id="view">
                  <option value="full">全身站立</option>
                  <option value="half">半身盯屏</option>
                </select>
              </label>
            </div>
            <label>渲染性能档位（保存后即时生效，高刷屏自动封顶防空转）
              <select id="perf-mode">
                <option value="balanced">均衡推荐（待机 30 FPS · 互动 60 FPS · 1.25× 清晰度）</option>
                <option value="eco">省电流畅（待机 24 FPS · 互动 45 FPS · 1.0× 清晰度）</option>
                <option value="high">高清顺滑（60 FPS · 1.5× 清晰度）</option>
              </select>
            </label>

            <div class="sub-card">
              <div class="card-title">贴脸鱼眼特写</div>
              <label class="range-label">
                <span>鱼眼强度 <strong id="strength-val">1.00×</strong></span>
                <input id="strength" type="range" min="0" max="1.2" step="0.05">
              </label>
              <label class="range-label">
                <span>特写停留时间 <strong id="hold-val">2.5 秒</strong></span>
                <input id="hold" type="range" min="800" max="8000" step="100">
              </label>
              <div class="row" style="justify-content:space-between;margin-top:8px">
                <label class="check" style="margin:0"><input id="on-error" type="checkbox"> 报错时自动触发鱼眼</label>
                <button type="button" id="test-lens" class="ghost-btn">立刻试镜</button>
              </div>
            </div>

            <div class="sub-card">
              <div class="card-title">自定义动作库（VMD / VPD）</div>
              <label style="margin-top:4px">已导入动作 <select id="motion"></select></label>
              <div class="row" style="margin-top:8px">
                <button type="button" id="play-motion" class="ghost-btn">播放动作</button>
                <button type="button" id="stop-motion" class="ghost-btn">恢复待机</button>
                <label class="file-pick">导入 VMD / VPD<input id="pose-file" type="file" accept=".vmd,.vpd" hidden></label>
              </div>
              <small style="margin-top:6px">提示：也可以直接把 .vmd / .vpd 文件拖到角色身上播放。</small>
            </div>
          </section>

          <!-- TAB 4: DSH 联动与额度分账 -->
          <section class="tab-panel" data-panel="dev">
            <div class="dsh-banner" id="dsh-conn-banner">
              <div class="row" style="gap:8px">
                <i class="dsh-dot" id="dsh-banner-dot"></i>
                <strong id="dsh-conn-text">等待 DeepSeek Harness 握手连接…</strong>
              </div>
              <div class="row">
                <button type="button" id="dsh-refresh-bal" class="chip-btn">刷新余额</button>
                <button type="button" id="dsh-reset-usage" class="chip-btn">清零统计</button>
              </div>
            </div>

            <div class="kpi-grid">
              <div class="kpi-card" id="kpi-bal-card">
                <span class="kpi-label">DeepSeek 账户剩余额度</span>
                <strong class="kpi-val" id="kpi-bal-val">--</strong>
                <span class="kpi-sub" id="kpi-bal-sub">连上 DSH 后自动同步余额</span>
              </div>
              <div class="kpi-card">
                <span class="kpi-label">桌宠额外消耗（与正常分开算）</span>
                <strong class="kpi-val" id="kpi-pet-val">0</strong>
                <span class="kpi-sub" id="kpi-pet-sub">工具 0 · 闲聊 0</span>
              </div>
              <div class="kpi-card">
                <span class="kpi-label">DSH 正常业务消耗</span>
                <strong class="kpi-val" id="kpi-norm-val">0</strong>
                <span class="kpi-sub" id="kpi-norm-sub">0 步 · 缓存命中 0</span>
              </div>
              <div class="kpi-card">
                <span class="kpi-label">语音 TTS 合成统计</span>
                <strong class="kpi-val" id="kpi-tts-val">0 字</strong>
                <span class="kpi-sub" id="kpi-tts-sub">0 次（来自 DSH 0 字）</span>
              </div>
            </div>

            <div class="sub-card">
              <div class="card-title">AI 操控桌宠功能开关（关闭的功能不占模型上下文）</div>
              <div class="switch-grid">
                <label class="check"><input id="dsh-allow-say" type="checkbox" checked> 允许 AI 语音说话（pet_say）</label>
                <label class="check"><input id="dsh-allow-emote" type="checkbox" checked> 允许 AI 切换颜艺（pet_emote）</label>
                <label class="check"><input id="dsh-allow-react" type="checkbox" checked> 允许 AI 跳舞/互动（pet_react）</label>
                <label class="check"><input id="dsh-allow-fisheye" type="checkbox" checked> 允许 AI 贴脸鱼眼（pet_fisheye）</label>
                <label class="check"><input id="dsh-allow-look" type="checkbox" checked> 允许 AI 按需看屏（pet_look_screen）</label>
                <label class="check"><input id="dsh-enable-affect" type="checkbox" checked> 思考链 &amp; 输入自动颜艺（0 Token）</label>
                <label class="check"><input id="dsh-enable-state" type="checkbox" checked> 思考/写代码/报错自动状态（0 Token）</label>
                <label class="check"><input id="dsh-greet-tts" type="checkbox" checked> 连上 DSH 时用语音打招呼</label>
                <label class="check" style="gap:6px">
                  低余额告警阈值（元）
                  <input id="dsh-low-bal" type="number" min="0" max="500" step="1" value="5" style="width:68px;padding:4px 7px">
                </label>
              </div>
              <div class="highlight-switch">
                <label class="check" style="margin:0;font-weight:700;color:#0f4c75">
                  <input id="dsh-force-voice" type="checkbox"> 强制通过桌宠口语交流（精简版，≤45 字）
                </label>
                <small style="margin-top:4px">开启后，DSH 的 AI 在完成回复时会自动调用桌宠语音，把核心结论压缩为 1 到 2 句自然可爱的中文口语（不念代码与符号）。</small>
                <label class="check" style="margin:9px 0 0;font-weight:700;color:#0f4c75">
                  <input id="dsh-full-reply" type="checkbox"> 允许 AI 通过桌宠全量对话（完整播报 DSH 回复 · 0 额外 Token）
                </label>
                <small style="margin-top:4px">开启后，DSH 每次回复结束会自动把完整正文转发给桌宠气泡并语音朗读（多行代码块自动略过提示「代码部分请看屏幕」），不消耗任何额外大模型 Token，与上方精简版互斥。</small>
              </div>
            </div>

            <div class="sub-card">
              <div class="row" style="justify-content:space-between;margin-bottom:8px">
                <div class="card-title" style="margin:0">全自主闲聊 &amp; 常驻陪看模式（无需 DSH 开启对话）</div>
                <button type="button" id="dsh-test-chitchat" class="chip-btn">立刻试聊一次</button>
              </div>
              <div class="mode-grid" id="chitchat-modes">
                <button type="button" class="mode-card" data-cc-mode="off"><strong>已关闭</strong><span>不主动搭话 · 0 额外消耗</span></button>
                <button type="button" class="mode-card" data-cc-mode="local"><strong>A 档 · 本地轻语料</strong><span>0 LLM Token · 约 20 字 TTS/次</span></button>
                <button type="button" class="mode-card" data-cc-mode="text"><strong>B 档 · 轻量 AI 闲聊（推荐）</strong><span>约 180–240 Tokens/次 + 25 字 TTS</span></button>
                <button type="button" class="mode-card" data-cc-mode="vision"><strong>C 档 · 偶发看屏吐槽</strong><span>约 1,000–1,600 Tokens/次（多模态）</span></button>
                <button type="button" class="mode-card mode-card-wide" data-cc-mode="companion"><strong>D 档 · 影院自适应陪看（一起看电影 / 追番 / 打游戏）</strong><span>热启动高频 + 本地 1 秒切镜检测（0 Token）+ 动态 1/2/4 宫格关键帧 + 自动缩角坐好停走动 + 绝不打断语音（悬浮胶囊可一键开关）</span></button>
              </div>
              <input id="dsh-cc-mode" type="hidden" value="off">
              <div class="two-col" id="cc-normal-opts" style="margin-top:8px">
                <label class="range-label" style="margin:0">
                  <span>闲聊间隔 <strong id="cc-interval-val">30 分钟</strong></span>
                  <input id="dsh-cc-interval" type="range" min="10" max="120" step="5" value="30">
                </label>
                <label style="margin:0">每日上限（防空烧护栏）
                  <input id="dsh-cc-limit" type="number" min="1" max="100" value="10">
                </label>
              </div>
              <div id="cc-companion-opts" style="margin-top:8px" hidden>
                <div class="dsh-warn-box">
                  <strong>⚠ 模型与全屏建议：</strong>陪看已采用更从容的节拍换取更深的剧情与字幕理解（默认开启「轻推理」兼顾速度与守规矩）；请勿在 DSH 全局强行使用超高推理（high / max）重型模型以免响应过慢。全屏看片请使用「网页全屏 / 无边框全屏」以便半身桌宠稳稳浮在右下角。
                </div>
                <div class="two-col" style="margin-top:8px;align-items:start">
                  <label class="range-label" style="margin:0">
                    <span>高能热区冷却 <strong id="comp-interval-val">18 秒</strong></span>
                    <input id="dsh-comp-interval" type="range" min="10" max="40" step="2" value="18">
                    <small style="margin-top:2px;font-weight:400">遇到连续切镜或大幅剧情转场时的最快唤醒间隔（默认 18 秒，不话密且给足看懂剧情的时间）。</small>
                  </label>
                  <label class="range-label" style="margin:0">
                    <span>平缓文戏间隔 <strong id="comp-steady-val">45 秒</strong></span>
                    <input id="dsh-comp-steady" type="range" min="25" max="120" step="5" value="45">
                    <small style="margin-top:2px;font-weight:400">画面回到慢节奏对话或日常镜头后自动放慢的间隔（越大越省额度；暂停静止自动 0 耗休眠）。</small>
                  </label>
                </div>
                <div class="two-col" style="margin-top:8px;align-items:center">
                  <label style="margin:0">视频风格分类（按题材切换说话语气）
                    <select id="dsh-comp-genre">
                      <option value="auto">自动识别视频风格（推荐）</option>
                      <option value="history">历史人文 · 沉稳聊因果与背景</option>
                      <option value="war">战争军事 · 克制聊战术与史实</option>
                      <option value="tech">科技科普 · 极客视角聊原理参数</option>
                      <option value="shonen">热血动作 · 招式博弈与名台词</option>
                      <option value="comedy">搞笑吐槽 · 损友接梗冷吐槽</option>
                      <option value="suspense">悬疑推理 · 低声抓细节与伏笔</option>
                      <option value="drama">剧情情感 · 细腻共情读潜台词</option>
                      <option value="game">游戏电竞 · 懂操作机制与决策</option>
                      <option value="music">音乐舞台 · 少打断走心赏析</option>
                      <option value="general">综合闲聊 · 随和聊具体亮点</option>
                    </select>
                  </label>
                  <label style="margin:0">单次最长陪看（分钟，防忘关自动停）
                    <input id="dsh-comp-max" type="number" min="10" max="360" step="10" value="120">
                  </label>
                </div>
                <div class="switch-grid" style="margin-top:8px">
                  <label class="check" style="margin:0">
                    <input id="dsh-comp-reasoning" type="checkbox" checked> 轻推理深读剧情（更懂字幕与规则）
                  </label>
                  <label class="check" style="margin:0">
                    <input id="dsh-comp-hide-bubble" type="checkbox"> 陪看时隐藏气泡（纯语音+表情）
                  </label>
                </div>
              </div>
              <small id="cc-mode-hint" style="margin-top:6px">提示：开启 D 档会自动切换为适中大小的右下角「半身盯屏」姿态、暂停走动与随机跳舞，退出时一键还原；暂停画面自动休眠（0 Token），连续报错 3 次或低余额会自动暂停。</small>
            </div>

            <details class="adv-box">
              <summary>高级：本地回环 Bridge 端口与推送地址</summary>
              <label class="check"><input id="bridge-on" type="checkbox"> 启用本机回环接口（仅监听 127.0.0.1）</label>
              <div class="row" style="margin-top:6px">
                <label style="width:120px;margin:0">监听端口 <input id="port" type="number" min="1" max="65535"></label>
                <div style="flex:1">
                  <div class="mini-label" style="margin-bottom:4px">事件推送地址</div>
                  <div class="row">
                    <code id="bridge-url" class="code-pill">http://127.0.0.1:19820/api/event</code>
                    <button type="button" id="copy-bridge" class="ghost-btn">复制</button>
                  </div>
                </div>
              </div>
            </details>
          </section>

          <!-- TAB 5: 角色与梗记忆库 -->
          <section class="tab-panel" data-panel="kb">
            <div class="sub-card" style="margin-top:0">
              <div class="row" style="justify-content:space-between;align-items:center">
                <label class="check" style="margin:0;font-weight:700;color:#0f4c75">
                  <input id="dsh-auto-learn" type="checkbox" checked> 自动收集新人物与新梗（即刻生效，随时可删）
                </label>
                <span class="mini-label" id="kb-count-label">0 条记忆</span>
              </div>
              <small style="margin-top:5px">陪看时会以本地极速检索（&lt;2ms，不影响实时速度）注入最相关的 5–8 条记忆，帮她认出 DeepSeek 拟人角色、特定人物并接住圈内梗。</small>
              <div class="row" style="margin-top:10px;justify-content:space-between">
                <div class="row" style="gap:6px">
                  <button type="button" id="kb-add-open" class="accent-btn" style="padding:6px 12px;font-size:12.5px">+ 手动新增</button>
                  <label class="file-pick" style="padding:6px 11px;font-size:12.5px">传图自动识别入库<input id="kb-image-file" type="file" accept="image/png,image/jpeg,image/webp" hidden></label>
                </div>
                <button type="button" id="kb-clear-auto" class="chip-btn">清空自动收集</button>
              </div>
              <span id="kb-status" class="test-status" style="display:block;margin-top:6px" role="status"></span>
            </div>

            <div class="sub-card" id="kb-editor" hidden>
              <div class="card-title" id="kb-editor-title">新增人物 / 梗词条</div>
              <div class="two-col">
                <label style="margin:0">词条类型
                  <select id="kb-kind">
                    <option value="character">人物 / 拟人角色</option>
                    <option value="meme">梗 / 黑话 / 弹幕</option>
                    <option value="context">作品 / 世界观背景</option>
                  </select>
                </label>
                <label style="margin:0">名称（如 DeepSeek 娘）
                  <input id="kb-name" type="text" maxlength="40" placeholder="简短好记的名称">
                </label>
              </div>
              <label>外貌识别线索 / 触发关键词（必填）
                <input id="kb-clues" type="text" maxlength="140" placeholder="如：蓝白女仆装、深蓝长发、小鲸鱼发饰，或字幕出现 XX">
              </label>
              <label>认出后怎么接话 / 吐槽方向（可选）
                <input id="kb-reaction" type="text" maxlength="120" placeholder="如：认出是自家姐妹，可以俏皮调侃开源或算力梗">
              </label>
              <div class="row" style="justify-content:space-between;margin-top:8px">
                <label class="check" style="margin:0"><input id="kb-pinned" type="checkbox"> 置顶常驻（优先带入陪看上下文）</label>
                <div class="row">
                  <button type="button" id="kb-cancel" class="ghost-btn">取消</button>
                  <button type="button" id="kb-save" class="accent-btn">保存词条</button>
                </div>
              </div>
            </div>

            <div class="row" id="kb-filters" style="margin-top:10px;gap:6px">
              <button type="button" class="chip-btn active" data-kb-filter="all">全部</button>
              <button type="button" class="chip-btn" data-kb-filter="character">人物</button>
              <button type="button" class="chip-btn" data-kb-filter="meme">梗与黑话</button>
              <button type="button" class="chip-btn" data-kb-filter="auto">仅看自动收集</button>
            </div>
            <div id="kb-list" class="kb-list"></div>
          </section>
        </div>

        <footer class="dialog-foot">
          <output id="settings-error" role="status"></output>
          <div class="row">
            <button type="button" id="cancel-prefs" class="ghost-btn">取消</button>
            <button type="submit" class="primary">保存设置</button>
          </div>
        </footer>
      </form>
    `

    // Tab switching
    this.el.querySelectorAll<HTMLButtonElement>('.tab').forEach(btn => {
      btn.onclick = () => this.switchTab(btn.dataset.tab || 'ai')
    })

    // Preset cards
    this.el.querySelectorAll<HTMLButtonElement>('.preset-card').forEach(btn => {
      btn.onclick = () => {
        const preset = llmPresetList.find(p => p.id === btn.dataset.preset)
        if (!preset) return
        this.applyPreset(preset, true)
      }
    })

    // Model dropdown <-> free text sync
    this.selectEl('llm-model-pick').onchange = () => {
      const v = this.selectEl('llm-model-pick').value
      const box = this.input('llm-model')
      if (v === '__custom__') {
        box.hidden = false
        box.focus()
      } else {
        box.value = v
        box.hidden = true
      }
    }

    // Show/hide API key
    this.q<HTMLButtonElement>('#toggle-key').onclick = () => {
      const k = this.input('llm-key')
      const show = k.type === 'password'
      k.type = show ? 'text' : 'password'
      this.q<HTMLButtonElement>('#toggle-key').textContent = show ? '隐藏' : '显示'
    }

    // One-click Save & Test Connection
    this.q<HTMLButtonElement>('#test-llm').onclick = () => void this.testConnection()

    // TTS preset cards
    this.el.querySelectorAll<HTMLButtonElement>('[data-tts-preset]').forEach(btn => {
      btn.onclick = () => {
        const preset = ttsPresetList.find(p => p.id === btn.dataset.ttsPreset)
        if (preset) this.applyTtsPreset(preset, true)
      }
    })

    // Show/hide TTS API key
    this.q<HTMLButtonElement>('#toggle-tts-key').onclick = () => {
      const k = this.input('tts-key')
      const show = k.type === 'password'
      k.type = show ? 'text' : 'password'
      this.q<HTMLButtonElement>('#toggle-tts-key').textContent = show ? '隐藏' : '显示'
    }

    // TTS voice & model dropdown <-> custom input sync
    this.selectEl('tts-voice-pick').onchange = () => {
      const v = this.selectEl('tts-voice-pick').value
      const box = this.input('voice-remote')
      if (v === '__custom__') { box.hidden = false; box.focus() }
      else { box.value = v; box.hidden = true }
    }
    this.selectEl('tts-model-pick').onchange = () => {
      const v = this.selectEl('tts-model-pick').value
      const box = this.input('tts-model')
      if (v === '__custom__') { box.hidden = false; box.focus() }
      else { box.value = v; box.hidden = true }
    }

    // MiniMax regional endpoint switch
    this.el.querySelectorAll<HTMLButtonElement>('[data-minimax-host]').forEach(btn => {
      btn.onclick = () => { this.input('tts-url').value = btn.dataset.minimaxHost || '' }
    })

    // Local TTS / Mute quick templates
    this.el.querySelectorAll<HTMLButtonElement>('[data-tts-tpl]').forEach(btn => {
      btn.onclick = () => {
        const name = btn.dataset.ttsTpl || ''
        if (name === 'mute') {
          this.input('tts-mode').value = 'mute'
          this.q('#tts-remote-box').hidden = true
          this.q('#tts-system-box').hidden = true
          this.setTtsTestStatus('已切换为静音模式（保存后生效）', 'ok')
        } else if (name === 'gpt') {
          this.input('tts-mode').value = 'custom'
          this.q('#tts-remote-box').hidden = false
          this.input('tts-url').value = 'http://127.0.0.1:9880/tts'
          this.input('tts-model').value = ''
          this.input('voice-remote').value = ''
          this.q<HTMLTextAreaElement>('#tts-json').value = JSON.stringify({
            text_lang: 'zh', prompt_lang: 'zh', ref_audio_path: 'reference.wav', prompt_text: '', media_type: 'wav',
          }, null, 2)
          this.setTtsTestStatus('已填入 GPT-SoVITS v2 模板', 'ok')
        } else if (name === 'cosy') {
          this.input('tts-mode').value = 'custom'
          this.q('#tts-remote-box').hidden = false
          this.input('tts-url').value = 'http://127.0.0.1:50000/tts'
          this.input('tts-model').value = ''
          this.input('voice-remote').value = '中文女'
          this.q<HTMLTextAreaElement>('#tts-json').value = JSON.stringify({ speaker: '中文女' }, null, 2)
          this.setTtsTestStatus('已填入 CosyVoice 模板', 'ok')
        }
      }
    })

    // One-click Save & Voice Test
    this.q<HTMLButtonElement>('#test-tts').onclick = () => void this.testVoicePlayback()

    // ASR mode toggle
    this.selectEl('asr-mode').onchange = () => this.syncAsrVisibility()

    // Range sliders live readout
    this.input('strength').oninput = () => {
      this.q('#strength-val').textContent = Number(this.input('strength').value).toFixed(2) + '×'
    }
    this.input('hold').oninput = () => {
      this.q('#hold-val').textContent = (Number(this.input('hold').value) / 1000).toFixed(1) + ' 秒'
    }

    // Bridge port live URL + copy
    this.input('port').oninput = () => {
      const p = this.value('port') || '19820'
      this.q('#bridge-url').textContent = `http://127.0.0.1:${p}/api/event`
    }
    this.q<HTMLButtonElement>('#copy-bridge').onclick = () => {
      const text = this.q('#bridge-url').textContent || ''
      void navigator.clipboard?.writeText(text).then(() => {
        const b = this.q<HTMLButtonElement>('#copy-bridge')
        b.textContent = '已复制'
        setTimeout(() => { b.textContent = '复制' }, 1500)
      })
    }

    // DSH Linkage interactive switches & chitchat controls (instant push to live DSH plugin!)
    const pushDshPatch = (patch: Partial<DshPluginConfig>) => {
      void this.actions.sendBridgeCommand?.({ action: 'plugin-config', patch })
    }
    const bindCheck = (id: string, key: keyof DshPluginConfig) => {
      this.input(id).onchange = () => pushDshPatch({ [key]: this.input(id).checked })
    }
    bindCheck('dsh-allow-say', 'allowSay')
    bindCheck('dsh-allow-emote', 'allowEmote')
    bindCheck('dsh-allow-react', 'allowReact')
    bindCheck('dsh-allow-fisheye', 'allowFisheye')
    bindCheck('dsh-allow-look', 'allowLookScreen')
    bindCheck('dsh-enable-affect', 'enableAffect')
    bindCheck('dsh-enable-state', 'enableAutoState')
    bindCheck('dsh-greet-tts', 'greetWithTts')
    this.input('dsh-force-voice').onchange = () => {
      const on = this.input('dsh-force-voice').checked
      if (on) this.input('dsh-full-reply').checked = false
      pushDshPatch({ forcePetVoiceReply: on, ...(on ? { fullPetReply: false } : {}) })
    }
    this.input('dsh-full-reply').onchange = () => {
      const on = this.input('dsh-full-reply').checked
      if (on) this.input('dsh-force-voice').checked = false
      pushDshPatch({ fullPetReply: on, ...(on ? { forcePetVoiceReply: false } : {}) })
    }
    this.input('dsh-low-bal').onchange = () => pushDshPatch({ lowBalanceThreshold: Number(this.input('dsh-low-bal').value) || 5 })
    this.input('dsh-cc-interval').oninput = () => {
      this.q('#cc-interval-val').textContent = `${this.input('dsh-cc-interval').value} 分钟`
    }
    this.input('dsh-cc-interval').onchange = () => pushDshPatch({ chitchatIntervalMin: Number(this.input('dsh-cc-interval').value) || 30 })
    this.input('dsh-cc-limit').onchange = () => pushDshPatch({ chitchatDailyLimit: Number(this.input('dsh-cc-limit').value) || 10 })
    this.input('dsh-comp-interval').oninput = () => {
      this.q('#comp-interval-val').textContent = `${this.input('dsh-comp-interval').value} 秒`
    }
    this.input('dsh-comp-interval').onchange = () => pushDshPatch({ companionIntervalSec: Number(this.input('dsh-comp-interval').value) || 18 })
    this.input('dsh-comp-steady').oninput = () => {
      this.q('#comp-steady-val').textContent = `${this.input('dsh-comp-steady').value} 秒`
    }
    this.input('dsh-comp-steady').onchange = () => pushDshPatch({ companionSteadySec: Number(this.input('dsh-comp-steady').value) || 45 })
    this.input('dsh-comp-max').onchange = () => pushDshPatch({ companionMaxMinutes: Number(this.input('dsh-comp-max').value) || 120 })
    this.selectEl('dsh-comp-genre').onchange = () => pushDshPatch({
      companionGenre: (this.selectEl('dsh-comp-genre').value || 'auto') as DshPluginConfig['companionGenre'],
    })
    bindCheck('dsh-comp-hide-bubble', 'companionHideBubble')
    bindCheck('dsh-comp-reasoning', 'companionLightReasoning')
    this.el.querySelectorAll<HTMLButtonElement>('[data-cc-mode]').forEach(btn => {
      btn.onclick = () => {
        const mode = (btn.dataset.ccMode || 'off') as DshPluginConfig['chitchatMode']
        this.setChitchatModeUi(mode)
        pushDshPatch({ chitchatMode: mode })
      }
    })
    this.q<HTMLButtonElement>('#dsh-refresh-bal').onclick = () => {
      void this.actions.sendBridgeCommand?.({ action: 'refresh-balance' })
    }
    this.q<HTMLButtonElement>('#dsh-reset-usage').onclick = () => {
      localUsage.reset()
      void this.actions.sendBridgeCommand?.({ action: 'reset-usage' })
      this.renderDshTelemetry()
    }
    this.q<HTMLButtonElement>('#dsh-test-chitchat').onclick = () => {
      const mode = (this.input('dsh-cc-mode').value || 'text') as DshPluginConfig['chitchatMode']
      void this.actions.sendBridgeCommand?.({ action: 'trigger-chitchat', mode: mode === 'off' ? 'text' : mode })
    }
    bindCheck('dsh-auto-learn', 'enableAutoLearn')
    this.q<HTMLButtonElement>('#kb-add-open').onclick = () => this.openKbEditor(null)
    this.q<HTMLButtonElement>('#kb-cancel').onclick = () => {
      this.kbEditingId = null
      this.q('#kb-editor').hidden = true
    }
    this.q<HTMLButtonElement>('#kb-save').onclick = () => {
      const name = this.value('kb-name')
      const clues = this.value('kb-clues')
      const reaction = this.value('kb-reaction')
      const kind = (this.selectEl('kb-kind').value || 'character') as KnowledgeEntry['kind']
      const pinned = this.input('kb-pinned').checked
      if (!name || !clues) {
        this.setKbStatus('请填写名称和识别线索后再保存', 'err')
        return
      }
      if (!this.dshTelemetry.connected) {
        this.setKbStatus('请先打开并连接 DeepSeek Harness 后再保存', 'err')
        return
      }
      void this.actions.sendBridgeCommand?.({
        action: 'kb-upsert',
        entry: {
          ...(this.kbEditingId ? { id: this.kbEditingId } : {}),
          kind,
          name,
          clues,
          reaction,
          pinned,
          enabled: true,
          source: 'manual',
        },
      })
      this.kbEditingId = null
      this.q('#kb-editor').hidden = true
      this.setKbStatus(`已保存「${name}」`, 'ok')
    }
    this.q<HTMLButtonElement>('#kb-clear-auto').onclick = () => {
      if (!this.dshTelemetry.connected) {
        this.setKbStatus('请先连接 DSH', 'err')
        return
      }
      void this.actions.sendBridgeCommand?.({ action: 'kb-clear-auto' })
      this.setKbStatus('已清空所有自动收集的词条（手动词条已保留）', 'ok')
    }
    this.input('kb-image-file').onchange = () => {
      const input = this.input('kb-image-file')
      const file = input.files?.[0]
      input.value = ''
      if (!file) return
      if (!this.dshTelemetry.connected) {
        this.setKbStatus('请先打开并连接 DSH，才能用多模态自动识图入库', 'err')
        return
      }
      void this.extractKbFromImageFile(file)
    }
    this.el.querySelectorAll<HTMLButtonElement>('[data-kb-filter]').forEach(btn => {
      btn.onclick = () => {
        this.kbFilter = (btn.dataset.kbFilter || 'all') as 'all' | 'character' | 'meme' | 'auto'
        this.el.querySelectorAll<HTMLButtonElement>('[data-kb-filter]').forEach(b => b.classList.toggle('active', b === btn))
        this.renderKnowledgeBase()
      }
    })
    localUsage.subscribe(() => this.renderLocalUsage(localUsage.snapshot()))

    // Stage buttons + Draggable non-modal header + Esc close
    this.q<HTMLButtonElement>('#close-prefs').onclick = () => this.el.close()
    this.q<HTMLButtonElement>('#cancel-prefs').onclick = () => this.el.close()
    const headEl = this.q<HTMLElement>('.dialog-head')
    let dragOffX = 0, dragOffY = 0
    headEl.onpointerdown = e => {
      if (e.button !== 0 || (e.target as Element)?.closest('button')) return
      const rect = this.el.getBoundingClientRect()
      this.positioned = true
      this.el.style.left = `${Math.round(rect.left)}px`
      this.el.style.top = `${Math.round(rect.top)}px`
      dragOffX = e.clientX - rect.left
      dragOffY = e.clientY - rect.top
      this.isDragging = true
      headEl.setPointerCapture(e.pointerId)
      e.preventDefault()
    }
    headEl.onpointermove = e => {
      if (!this.isDragging) return
      const rect = this.el.getBoundingClientRect()
      const maxX = Math.max(8, window.innerWidth - Math.min(rect.width, window.innerWidth - 16) - 8)
      const maxY = Math.max(8, window.innerHeight - 64)
      const nx = Math.max(8, Math.min(maxX, e.clientX - dragOffX))
      const ny = Math.max(8, Math.min(maxY, e.clientY - dragOffY))
      this.el.style.left = `${Math.round(nx)}px`
      this.el.style.top = `${Math.round(ny)}px`
    }
    const endDrag = (e: PointerEvent) => {
      if (!this.isDragging) return
      this.isDragging = false
      try { headEl.releasePointerCapture(e.pointerId) } catch {}
      this.actions.onClose?.()
    }
    headEl.onpointerup = endDrag
    headEl.onpointercancel = endDrag
    this.el.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        e.preventDefault()
        this.el.close()
      }
    })

    // Multi-API Profile Vault buttons (AI & TTS)
    this.q<HTMLButtonElement>('#llm-prof-save').onclick = () => void this.saveCurrentLlmProfile()
    this.q<HTMLButtonElement>('#tts-prof-save').onclick = () => void this.saveCurrentTtsProfile()
    this.q<HTMLButtonElement>('#test-lens').onclick = () => {
      this.actions.fisheye(Number(this.value('hold')), Number(this.value('strength')))
      this.el.close()
    }
    this.q<HTMLButtonElement>('#stop-motion').onclick = () => { this.actions.stopMotion(); this.el.close() }
    this.q<HTMLButtonElement>('#play-motion').onclick = () => { const file = this.value('motion'); if (file) void this.preview(file) }
    this.input('pose-file').onchange = () => {
      const input = this.input('pose-file'), f = input.files?.[0]
      if (f) void this.preview(f)
      input.value = ''
    }

    this.el.querySelector('form')!.onsubmit = e => { e.preventDefault(); void this.commit(true) }
    this.el.addEventListener('close', () => this.actions.onClose?.())
  }

  private switchTab(tab: string) {
    this.activeTab = tab
    this.el.querySelectorAll<HTMLButtonElement>('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab))
    this.el.querySelectorAll<HTMLElement>('.tab-panel').forEach(p => p.classList.toggle('active', p.dataset.panel === tab))
  }

  private applyPreset(preset: LlmPresetInfo, overwriteFields: boolean) {
    this.activePreset = preset
    this.el.querySelectorAll<HTMLButtonElement>('.preset-card').forEach(b => b.classList.toggle('active', b.dataset.preset === preset.id))
    const keyInput = this.input('llm-key')
    keyInput.placeholder = preset.keyPlaceholder
    this.q('#llm-hint').textContent = preset.keyHint
    const sel = this.selectEl('llm-model-pick')
    sel.replaceChildren(
      ...preset.models.map(m => new Option(m.label, m.id)),
      new Option('自定义输入模型名称…', '__custom__'),
    )
    if (overwriteFields) {
      this.input('llm-url').value = preset.endpoint
      this.input('llm-model').value = preset.model
      sel.value = preset.model
      this.input('llm-model').hidden = true
      this.setTestStatus('', '')
    } else {
      const curModel = this.input('llm-model').value.trim()
      if (preset.models.some(m => m.id === curModel)) {
        sel.value = curModel
        this.input('llm-model').hidden = true
      } else {
        sel.value = '__custom__'
        this.input('llm-model').hidden = false
      }
    }
  }

  private applyTtsPreset(preset: TtsPresetInfo, overwriteFields: boolean) {
    this.activeTtsPreset = preset
    this.el.querySelectorAll<HTMLButtonElement>('[data-tts-preset]').forEach(b => b.classList.toggle('active', b.dataset.ttsPreset === preset.id))
    const isSystem = preset.id === 'system'
    const isLocal = preset.id === 'local'
    const currentMode = overwriteFields ? preset.mode : (this.input('tts-mode').value as Settings['tts']['mode'])
    const isMute = isLocal && !overwriteFields && currentMode === 'mute'
    this.input('tts-mode').value = isMute ? 'mute' : preset.mode
    this.q('#tts-local-switch').hidden = !isLocal
    this.q('#tts-system-box').hidden = !isSystem
    this.q('#tts-remote-box').hidden = isSystem || isMute
    this.q('#tts-key-wrap').hidden = !preset.needsKey
    this.q('#tts-region-chips').hidden = preset.id !== 'minimax'
    this.q('#tts-json-wrap').hidden = !isLocal
    this.q('#tts-hint').textContent = preset.keyHint
    this.input('tts-key').placeholder = preset.keyPlaceholder

    const vSel = this.selectEl('tts-voice-pick')
    const vBox = this.input('voice-remote')
    if (preset.voices.length) {
      vSel.hidden = false
      vSel.replaceChildren(...preset.voices.map(v => new Option(v.label, v.id)), new Option('自定义音色 ID…', '__custom__'))
    } else {
      vSel.hidden = true
      vSel.replaceChildren(new Option('自定义', '__custom__'))
      vSel.value = '__custom__'
      vBox.hidden = false
    }

    const mSel = this.selectEl('tts-model-pick')
    const mBox = this.input('tts-model')
    if (preset.models.length) {
      mSel.hidden = false
      mSel.replaceChildren(...preset.models.map(m => new Option(m.label, m.id)), new Option('自定义模型名…', '__custom__'))
    } else {
      mSel.hidden = true
      mSel.replaceChildren(new Option('自定义', '__custom__'))
      mSel.value = '__custom__'
      mBox.hidden = false
    }

    if (overwriteFields) {
      if (preset.endpoint) this.input('tts-url').value = preset.endpoint
      this.input('tts-model').value = preset.model
      this.input('voice-remote').value = preset.voice
      if (preset.extraJson) this.q<HTMLTextAreaElement>('#tts-json').value = preset.extraJson
      if (preset.voices.length) { vSel.value = preset.voice; vBox.hidden = true }
      if (preset.models.length) { mSel.value = preset.model; mBox.hidden = true }
      this.setTtsTestStatus('', '')
    } else {
      const curV = vBox.value.trim()
      if (preset.voices.length && preset.voices.some(v => v.id === curV)) { vSel.value = curV; vBox.hidden = true }
      else if (preset.voices.length) { vSel.value = '__custom__'; vBox.hidden = false }
      const curM = mBox.value.trim()
      if (preset.models.length && preset.models.some(m => m.id === curM)) { mSel.value = curM; mBox.hidden = true }
      else if (preset.models.length) { mSel.value = '__custom__'; mBox.hidden = false }
    }
  }

  private setTtsTestStatus(text: string, kind: '' | 'ok' | 'err' | 'busy') {
    const el = this.q('#tts-test-result')
    el.textContent = text
    el.className = 'test-status' + (kind ? ' ' + kind : '')
  }

  private async testVoicePlayback() {
    const btn = this.q<HTMLButtonElement>('#test-tts')
    btn.disabled = true
    this.error('')
    this.setTtsTestStatus('正在保存并合成试听语音…', 'busy')
    try {
      const saved = await this.commit(false)
      if (!saved) return
      if (saved.tts.mode === 'mute') {
        this.setTtsTestStatus('当前为静音模式（已保存，如需发声请先选一个语音引擎）', 'ok')
        return
      }
      if (this.activeTtsPreset.needsKey && !saved.tts.key) {
        throw Error('请先在第 2 步粘贴语音 API Key 再试听')
      }
      if (this.actions.testVoice) {
        await this.actions.testVoice(saved)
        this.setTtsTestStatus('试听成功（配置已自动保存）', 'ok')
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      this.setTtsTestStatus('试听失败：' + msg, 'err')
    } finally {
      btn.disabled = false
    }
  }

  private syncAsrVisibility() {
    this.q('#asr-remote-box').hidden = this.selectEl('asr-mode').value !== 'whisper'
  }

  private setTestStatus(text: string, kind: '' | 'ok' | 'err' | 'busy') {
    const el = this.q('#test-result')
    el.textContent = text
    el.className = 'test-status' + (kind ? ' ' + kind : '')
  }

  private async preview(file: string | File) {
    try { await this.actions.motion(file); this.el.close() } catch (e) { this.error(e) }
  }

  private error(e: unknown) {
    this.q('output').textContent = e instanceof Error ? e.message : String(e)
  }

  library(packs: CharacterPack[], motions: string[]) {
    const fill = (id: string, entries: [string, string][]) => {
      const sel = this.selectEl(id), prev = sel.value
      sel.replaceChildren(...entries.map(([v, s]) => new Option(s, v)))
      if (entries.some(([value]) => value === prev)) sel.value = prev
    }
    fill('character', packs.map(p => [p.id, p.name]))
    fill('motion', motions.length ? motions.map(s => [s, s]) : [['', '暂无本地动作文件']])
  }

  private setChitchatModeUi(mode: DshPluginConfig['chitchatMode']) {
    this.input('dsh-cc-mode').value = mode
    this.el.querySelectorAll<HTMLButtonElement>('[data-cc-mode]').forEach(b => b.classList.toggle('active', b.dataset.ccMode === mode))
    const isCompanion = mode === 'companion'
    this.q('#cc-normal-opts').hidden = isCompanion
    this.q('#cc-companion-opts').hidden = !isCompanion
  }

  updateDshTelemetry(t: DshTelemetry) {
    this.dshTelemetry = {
      connected: t.connected,
      balance: t.balance !== undefined ? t.balance : this.dshTelemetry.balance,
      usage: t.usage ?? this.dshTelemetry.usage,
      config: t.config ?? this.dshTelemetry.config,
      knowledge: t.knowledge ?? this.dshTelemetry.knowledge,
    }
    this.renderDshTelemetry()
  }

  private setKbStatus(text: string, kind: '' | 'ok' | 'err' | 'busy') {
    const el = this.q('#kb-status')
    el.textContent = text
    el.className = 'test-status' + (kind ? ' ' + kind : '')
  }

  private openKbEditor(entry: KnowledgeEntry | null) {
    this.kbEditingId = entry?.id ?? null
    this.q('#kb-editor-title').textContent = entry ? `编辑词条：${entry.name}` : '新增人物 / 梗词条'
    this.selectEl('kb-kind').value = entry?.kind ?? 'character'
    this.input('kb-name').value = entry?.name ?? ''
    this.input('kb-clues').value = entry?.clues ?? ''
    this.input('kb-reaction').value = entry?.reaction ?? ''
    this.input('kb-pinned').checked = Boolean(entry?.pinned)
    this.q('#kb-editor').hidden = false
    this.setKbStatus('', '')
    this.input('kb-name').focus()
  }

  private async extractKbFromImageFile(file: File) {
    this.setKbStatus('正在压缩参考图并交由 DSH 多模态提炼特征…', 'busy')
    try {
      const url = URL.createObjectURL(file)
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image()
        el.onload = () => resolve(el)
        el.onerror = () => reject(Error('无法读取图片文件'))
        el.src = url
      })
      URL.revokeObjectURL(url)
      const maxDim = 768
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(img.width * scale))
      canvas.height = Math.max(1, Math.round(img.height * scale))
      canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height)
      const dataUrl = canvas.toDataURL('image/jpeg', 0.80)
      await this.actions.sendBridgeCommand?.({ action: 'kb-extract-image', dataUrl })
      this.setKbStatus('已发送给 DSH 识别，几秒后新词条会自动出现在下方列表中', 'ok')
    } catch (e) {
      this.setKbStatus('识图失败：' + (e instanceof Error ? e.message : String(e)), 'err')
    }
  }

  private renderKnowledgeBase() {
    const listEl = this.q('#kb-list')
    const all = this.dshTelemetry.knowledge ?? []
    const autoCount = all.filter(k => k.source === 'auto').length
    this.q('#kb-count-label').textContent = `共 ${all.length} 条（自动收集 ${autoCount} 条）`
    const items = all.filter(k => {
      if (this.kbFilter === 'all') return true
      if (this.kbFilter === 'auto') return k.source === 'auto'
      return k.kind === this.kbFilter
    })
    if (!items.length) {
      const empty = document.createElement('div')
      empty.className = 'hint-box'
      empty.textContent = this.dshTelemetry.connected
        ? '当前分类暂无词条，可以点「+ 手动新增」「传图自动识别入库」，或者开启陪看让她边看边自动收集。'
        : '等待连接 DeepSeek Harness 后自动同步角色与梗库…'
      listEl.replaceChildren(empty)
      return
    }
    const kindText = (k: KnowledgeEntry['kind']) => (k === 'character' ? '人物' : k === 'context' ? '背景' : '梗')
    const nodes = items.map(item => {
      const card = document.createElement('div')
      card.className = 'kb-card' + (item.enabled ? '' : ' disabled')

      const head = document.createElement('div')
      head.className = 'kb-card-head'

      const title = document.createElement('div')
      title.className = 'kb-card-title'
      const kindPill = document.createElement('span')
      kindPill.className = 'kb-pill'
      kindPill.textContent = kindText(item.kind)
      const nameEl = document.createElement('strong')
      nameEl.textContent = item.name
      title.append(kindPill, nameEl)
      if (item.source === 'auto') {
        const autoPill = document.createElement('span')
        autoPill.className = 'kb-pill auto'
        autoPill.textContent = '自动收集'
        title.append(autoPill)
      }
      if (item.pinned) {
        const pinPill = document.createElement('span')
        pinPill.className = 'kb-pill pin'
        pinPill.textContent = '置顶'
        title.append(pinPill)
      }

      const acts = document.createElement('div')
      acts.className = 'kb-actions'
      const toggleBtn = document.createElement('button')
      toggleBtn.type = 'button'
      toggleBtn.className = 'chip-btn'
      toggleBtn.textContent = item.enabled ? '已启用' : '已停用'
      toggleBtn.onclick = () => void this.actions.sendBridgeCommand?.({ action: 'kb-toggle', id: item.id, enabled: !item.enabled })

      const pinBtn = document.createElement('button')
      pinBtn.type = 'button'
      pinBtn.className = 'chip-btn'
      pinBtn.textContent = item.pinned ? '取消置顶' : '置顶'
      pinBtn.onclick = () => void this.actions.sendBridgeCommand?.({ action: 'kb-toggle', id: item.id, pinned: !item.pinned })

      const editBtn = document.createElement('button')
      editBtn.type = 'button'
      editBtn.className = 'chip-btn'
      editBtn.textContent = '编辑'
      editBtn.onclick = () => this.openKbEditor(item)

      const delBtn = document.createElement('button')
      delBtn.type = 'button'
      delBtn.className = 'chip-btn'
      delBtn.textContent = '删除'
      delBtn.onclick = () => void this.actions.sendBridgeCommand?.({ action: 'kb-delete', id: item.id })

      acts.append(toggleBtn, pinBtn, editBtn, delBtn)
      head.append(title, acts)

      const clues = document.createElement('div')
      clues.className = 'kb-meta'
      clues.textContent = `识别线索：${item.clues}`
      card.append(head, clues)
      if (item.reaction) {
        const react = document.createElement('div')
        react.className = 'kb-meta'
        react.textContent = `接话方向：${item.reaction}`
        card.append(react)
      }
      return card
    })
    listEl.replaceChildren(...nodes)
  }

  private renderLocalUsage(snap: LocalUsageSnapshot) {
    this.q('#kpi-tts-val').textContent = `${snap.ttsChars.toLocaleString()} 字`
    this.q('#kpi-tts-sub').textContent = `${snap.ttsCalls} 次（来自 DSH ${snap.ttsFromDshChars.toLocaleString()} 字）`
  }

  private renderDshTelemetry() {
    const t = this.dshTelemetry
    const banner = this.q('#dsh-conn-banner')
    banner.classList.toggle('online', t.connected)
    this.q('#dsh-conn-text').textContent = t.connected
      ? 'DeepSeek Harness 已实时连接（修改开关即时生效）'
      : '等待 DeepSeek Harness 握手连接（打开 DSH 后自动同步）'

    const bal = t.balance
    const balCard = this.q('#kpi-bal-card')
    const threshold = t.config?.lowBalanceThreshold ?? 5
    if (bal && bal.status === 'ready' && typeof bal.total === 'number') {
      const sym = bal.currency === 'USD' ? '$' : '¥'
      const low = bal.total < threshold
      balCard.classList.toggle('low-alert', low)
      this.q('#kpi-bal-val').textContent = `${sym}${bal.total.toFixed(2)}`
      const parts = []
      if (typeof bal.normal === 'number') parts.push(`普通 ${sym}${bal.normal.toFixed(2)}`)
      if (typeof bal.bonus === 'number' && bal.bonus > 0) parts.push(`赠金 ${sym}${bal.bonus.toFixed(2)}`)
      this.q('#kpi-bal-sub').textContent = low ? `低于 ${sym}${threshold}，建议及时续费` : (parts.join(' · ') || '实时账户余额')
    } else {
      balCard.classList.remove('low-alert')
      this.q('#kpi-bal-val').textContent = bal?.status === 'signed-out' ? '未登录' : '--'
      this.q('#kpi-bal-sub').textContent = bal?.status === 'signed-out' ? '请先在 DSH 登录 DeepSeek 账号' : '连上 DSH 后自动读取'
    }

    const u = t.usage
    if (u) {
      const normTotal = u.normal.input + u.normal.output
      const toolTotal = u.petTools.input + u.petTools.output
      const ccTotal = u.chitchat.input + u.chitchat.output
      const extraTotal = toolTotal + ccTotal
      const pct = (normTotal + extraTotal) > 0 ? ((extraTotal / (normTotal + extraTotal)) * 100).toFixed(1) : '0.0'
      this.q('#kpi-norm-val').textContent = fmtTok(normTotal)
      this.q('#kpi-norm-sub').textContent = `${u.normal.steps} 步 · 缓存命中 ${fmtTok(u.normal.cache)}`
      this.q('#kpi-pet-val').textContent = `${fmtTok(extraTotal)} (${pct}%)`
      this.q('#kpi-pet-sub').textContent = `工具 ${fmtTok(toolTotal)} (${u.petTools.calls}次) · 闲聊 ${fmtTok(ccTotal)} (${u.chitchat.count}次)`
    }

    const c = t.config
    if (c) {
      this.input('dsh-allow-say').checked = c.allowSay
      this.input('dsh-allow-emote').checked = c.allowEmote
      this.input('dsh-allow-react').checked = c.allowReact
      this.input('dsh-allow-fisheye').checked = c.allowFisheye
      this.input('dsh-allow-look').checked = c.allowLookScreen ?? true
      this.input('dsh-enable-affect').checked = c.enableAffect
      this.input('dsh-enable-state').checked = c.enableAutoState
      this.input('dsh-greet-tts').checked = c.greetWithTts
      this.input('dsh-force-voice').checked = c.forcePetVoiceReply
      this.input('dsh-full-reply').checked = Boolean(c.fullPetReply)
      this.input('dsh-low-bal').value = String(c.lowBalanceThreshold)
      this.setChitchatModeUi(c.chitchatMode)
      this.input('dsh-cc-interval').value = String(c.chitchatIntervalMin)
      this.q('#cc-interval-val').textContent = `${c.chitchatIntervalMin} 分钟`
      this.input('dsh-cc-limit').value = String(c.chitchatDailyLimit)
      const compSec = Math.max(10, Math.min(40, c.companionIntervalSec ?? 18))
      const compSteady = Math.max(25, Math.min(120, c.companionSteadySec ?? 45))
      const compMax = c.companionMaxMinutes ?? 120
      this.input('dsh-comp-interval').value = String(compSec)
      this.q('#comp-interval-val').textContent = `${compSec} 秒`
      this.input('dsh-comp-steady').value = String(compSteady)
      this.q('#comp-steady-val').textContent = `${compSteady} 秒`
      this.input('dsh-comp-max').value = String(compMax)
      this.selectEl('dsh-comp-genre').value = c.companionGenre || 'auto'
      this.input('dsh-comp-hide-bubble').checked = Boolean(c.companionHideBubble)
      this.input('dsh-comp-reasoning').checked = c.companionLightReasoning !== false
      this.input('dsh-auto-learn').checked = c.enableAutoLearn !== false
    }
    this.renderKnowledgeBase()
    this.renderLocalUsage(localUsage.snapshot())
  }

  open(s: Settings, packs: CharacterPack[], motions: string[], initialTab?: string) {
    this.current = s
    this.library(packs, motions)
    this.error('')
    this.setTestStatus('', '')
    this.switchTab(initialTab || this.activeTab || 'ai')
    this.renderDshTelemetry()

    this.selectEl('character').value = s.character
    this.selectEl('view').value = s.view
    this.selectEl('perf-mode').value = s.performance ?? 'balanced'
    this.input('strength').value = String(s.fisheye.strength)
    this.q('#strength-val').textContent = s.fisheye.strength.toFixed(2) + '×'
    this.input('hold').value = String(s.fisheye.durationMs)
    this.q('#hold-val').textContent = (s.fisheye.durationMs / 1000).toFixed(1) + ' 秒'
    this.input('on-error').checked = s.fisheye.onError

    this.input('llm-url').value = s.llm.endpoint
    this.input('llm-model').value = s.llm.model
    this.input('llm-key').value = s.llm.key
    this.input('llm-key').type = 'password'
    this.q<HTMLButtonElement>('#toggle-key').textContent = '显示'
    const matched = matchPreset(s.llm.endpoint) ?? llmPresetList[0]
    this.applyPreset(matched, false)

    this.input('tts-mode').value = s.tts.mode
    this.input('tts-url').value = s.tts.endpoint
    this.input('tts-model').value = s.tts.model
    this.input('tts-key').value = s.tts.key
    this.input('tts-key').type = 'password'
    this.q<HTMLButtonElement>('#toggle-tts-key').textContent = '显示'
    this.input('voice').value = s.tts.voice
    this.input('voice-remote').value = s.tts.voice
    this.q<HTMLTextAreaElement>('#tts-json').value = s.tts.extraJson
    this.input('hide-bubble').checked = s.tts.hideBubble
    this.setTtsTestStatus('', '')
    this.applyTtsPreset(matchTtsPreset(s.tts), false)

    this.selectEl('asr-mode').value = s.asr.mode
    this.input('asr-url').value = s.asr.endpoint
    this.input('asr-model').value = s.asr.model
    this.input('asr-key').value = s.asr.key
    this.input('language').value = s.asr.language
    this.syncAsrVisibility()

    this.input('bridge-on').checked = s.bridge.enabled
    this.input('port').value = String(s.bridge.port)
    this.q('#bridge-url').textContent = `http://127.0.0.1:${s.bridge.port}/api/event`

    this.renderApiProfiles()

    if (!this.el.open) {
      this.el.show()
      if (!this.positioned) {
        const rect = this.el.getBoundingClientRect()
        const left = Math.max(12, Math.round((window.innerWidth - rect.width) * 0.5))
        const top = Math.max(16, Math.round((window.innerHeight - rect.height) * 0.45))
        this.el.style.left = `${left}px`
        this.el.style.top = `${top}px`
      }
      ;(document.activeElement as HTMLElement | null)?.blur?.()
    }
  }

  private renderApiProfiles() {
    const llmList = this.q('#llm-prof-list')
    const llmProfs = this.current.llmProfiles ?? []
    if (!llmProfs.length) {
      const hint = document.createElement('span')
      hint.className = 'mini-label'
      hint.textContent = '暂无已存方案：填好 API Key 后点右上角「+ 存为方案」，以后多套 API 可一键秒切。'
      llmList.replaceChildren(hint)
    } else {
      const curEp = this.value('llm-url'), curModel = this.selectEl('llm-model-pick').value === '__custom__' ? this.value('llm-model') : this.selectEl('llm-model-pick').value
      llmList.replaceChildren(...llmProfs.map(prof => {
        const chip = document.createElement('span')
        chip.className = 'profile-chip' + (prof.endpoint === curEp && prof.model === curModel ? ' active' : '')
        const label = document.createElement('span')
        label.textContent = prof.name
        label.onclick = () => this.applyLlmProfile(prof)
        const del = document.createElement('button')
        del.type = 'button'
        del.className = 'del-x'
        del.title = '删除此方案'
        del.textContent = '×'
        del.onclick = e => {
          e.stopPropagation()
          void this.deleteLlmProfile(prof.id)
        }
        chip.append(label, del)
        return chip
      }))
    }

    const ttsList = this.q('#tts-prof-list')
    const ttsProfs = this.current.ttsProfiles ?? []
    if (!ttsProfs.length) {
      const hint = document.createElement('span')
      hint.className = 'mini-label'
      hint.textContent = '暂无已存语音方案：配好音色与 Key 后点右上角「+ 存为方案」即可保存多套语音。'
      ttsList.replaceChildren(hint)
    } else {
      const curMode = this.value('tts-mode'), curVoice = this.selectEl('tts-voice-pick').hidden || this.selectEl('tts-voice-pick').value === '__custom__' ? this.value('voice-remote') || this.value('voice') : this.selectEl('tts-voice-pick').value
      ttsList.replaceChildren(...ttsProfs.map(prof => {
        const chip = document.createElement('span')
        chip.className = 'profile-chip' + (prof.mode === curMode && prof.voice === curVoice ? ' active' : '')
        const label = document.createElement('span')
        label.textContent = prof.name
        label.onclick = () => this.applyTtsProfile(prof)
        const del = document.createElement('button')
        del.type = 'button'
        del.className = 'del-x'
        del.title = '删除此语音方案'
        del.textContent = '×'
        del.onclick = e => {
          e.stopPropagation()
          void this.deleteTtsProfile(prof.id)
        }
        chip.append(label, del)
        return chip
      }))
    }
  }

  private async saveCurrentLlmProfile() {
    try {
      const s = this.collectSettings()
      const customName = this.value('llm-prof-name')
      const name = customName || `${this.activePreset.name} · ${s.llm.model.slice(0, 20)}`
      const list: LlmProfile[] = [...(s.llmProfiles ?? [])]
      const idx = list.findIndex(p => p.name === name)
      const entry: LlmProfile = {
        id: idx >= 0 ? list[idx].id : `llm-${Date.now().toString(36)}`,
        name,
        endpoint: s.llm.endpoint,
        model: s.llm.model,
        key: s.llm.key,
      }
      if (idx >= 0) list[idx] = entry
      else list.unshift(entry)
      s.llmProfiles = list
      await this.actions.save(s)
      this.current = s
      this.input('llm-prof-name').value = ''
      this.renderApiProfiles()
      this.setTestStatus(`已保存 AI 方案「${name}」`, 'ok')
    } catch (e) {
      this.setTestStatus(e instanceof Error ? e.message : String(e), 'err')
    }
  }

  private applyLlmProfile(prof: LlmProfile) {
    this.input('llm-url').value = prof.endpoint
    this.input('llm-model').value = prof.model
    this.input('llm-key').value = prof.key
    const matched = matchPreset(prof.endpoint) ?? llmPresetList[0]
    this.applyPreset(matched, false)
    this.renderApiProfiles()
    this.setTestStatus(`已切换至方案「${prof.name}」（点保存或测试连接生效）`, 'ok')
  }

  private async deleteLlmProfile(id: string) {
    const s = structuredClone(this.current)
    s.llmProfiles = (s.llmProfiles ?? []).filter(p => p.id !== id)
    await this.actions.save(s)
    this.current = s
    this.renderApiProfiles()
  }

  private async saveCurrentTtsProfile() {
    try {
      const s = this.collectSettings()
      const customName = this.value('tts-prof-name')
      const name = customName || `${this.activeTtsPreset.name}${s.tts.voice ? ' · ' + s.tts.voice.slice(0, 14) : ''}`
      const list: TtsProfile[] = [...(s.ttsProfiles ?? [])]
      const idx = list.findIndex(p => p.name === name)
      const entry: TtsProfile = {
        id: idx >= 0 ? list[idx].id : `tts-${Date.now().toString(36)}`,
        name,
        mode: s.tts.mode,
        endpoint: s.tts.endpoint,
        model: s.tts.model,
        voice: s.tts.voice,
        key: s.tts.key,
        extraJson: s.tts.extraJson,
      }
      if (idx >= 0) list[idx] = entry
      else list.unshift(entry)
      s.ttsProfiles = list
      await this.actions.save(s)
      this.current = s
      this.input('tts-prof-name').value = ''
      this.renderApiProfiles()
      this.setTtsTestStatus(`已保存语音方案「${name}」`, 'ok')
    } catch (e) {
      this.setTtsTestStatus(e instanceof Error ? e.message : String(e), 'err')
    }
  }

  private applyTtsProfile(prof: TtsProfile) {
    this.input('tts-mode').value = prof.mode
    this.input('tts-url').value = prof.endpoint
    this.input('tts-model').value = prof.model
    this.input('tts-key').value = prof.key
    this.input('voice').value = prof.voice
    this.input('voice-remote').value = prof.voice
    this.q<HTMLTextAreaElement>('#tts-json').value = prof.extraJson
    this.applyTtsPreset(matchTtsPreset({ ...this.current.tts, ...prof }), false)
    this.renderApiProfiles()
    this.setTtsTestStatus(`已切换至语音方案「${prof.name}」（点保存或试听生效）`, 'ok')
  }

  private async deleteTtsProfile(id: string) {
    const s = structuredClone(this.current)
    s.ttsProfiles = (s.ttsProfiles ?? []).filter(p => p.id !== id)
    await this.actions.save(s)
    this.current = s
    this.renderApiProfiles()
  }

  private collectSettings(): Settings {
    const s = structuredClone(this.current)
    s.llm.endpoint = normalizeChatEndpoint(this.value('llm-url') || this.activePreset.endpoint)
    this.input('llm-url').value = s.llm.endpoint
    s.llm.key = this.value('llm-key')
    const pickedModel = this.selectEl('llm-model-pick').value
    s.llm.model = pickedModel === '__custom__' ? this.value('llm-model') : pickedModel
    if (!s.llm.model) throw Error('请填写或选择一个 AI 模型名称')

    const ttsMode = this.value('tts-mode') as Settings['tts']['mode']
    s.tts.mode = ttsMode
    s.tts.hideBubble = this.input('hide-bubble').checked
    const remoteTts = ttsMode !== 'mute' && ttsMode !== 'system'
    if (remoteTts) {
      const pickedVoice = this.selectEl('tts-voice-pick').value
      const pickedTtsModel = this.selectEl('tts-model-pick').value
      s.tts.voice = (!this.selectEl('tts-voice-pick').hidden && pickedVoice !== '__custom__') ? pickedVoice : this.value('voice-remote')
      s.tts.model = (!this.selectEl('tts-model-pick').hidden && pickedTtsModel !== '__custom__') ? pickedTtsModel : this.value('tts-model')
      s.tts.endpoint = normalizeHttpUrl(this.value('tts-url') || this.activeTtsPreset.endpoint, '语音接口')
      this.input('tts-url').value = s.tts.endpoint
      s.tts.key = this.value('tts-key')
      s.tts.extraJson = this.value('tts-json') || '{}'
      if (ttsMode === 'custom') {
        const extra = JSON.parse(s.tts.extraJson)
        if (!extra || typeof extra !== 'object' || Array.isArray(extra)) throw Error('自定义语音参数必须是 JSON 对象')
      }
    } else {
      s.tts.voice = this.value('voice')
    }

    const asrMode = this.selectEl('asr-mode').value as Settings['asr']['mode']
    s.asr.mode = asrMode
    s.asr.language = this.value('language') || 'zh'
    if (asrMode === 'whisper') {
      s.asr.endpoint = normalizeHttpUrl(this.value('asr-url'), '语音识别接口')
      s.asr.model = this.value('asr-model')
      s.asr.key = this.value('asr-key')
    }

    const port = Number(this.value('port'))
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Bridge 端口需为 1 到 65535 的整数')
    s.bridge = { enabled: this.input('bridge-on').checked, port }
    s.fisheye = {
      durationMs: Number(this.value('hold')),
      strength: Number(this.value('strength')),
      onError: this.input('on-error').checked,
    }
    s.view = this.selectEl('view').value as View
    s.performance = (this.selectEl('perf-mode').value as Settings['performance']) || 'balanced'
    s.character = this.selectEl('character').value || s.character
    return s
  }

  private async testConnection() {
    const btn = this.q<HTMLButtonElement>('#test-llm')
    btn.disabled = true
    this.error('')
    this.setTestStatus('正在保存并测试连通性…', 'busy')
    try {
      const saved = await this.commit(false)
      if (!saved) return
      if (this.activePreset.needsKey && !saved.llm.key) {
        throw Error('请先在步骤 2 粘贴 API Key 再测试')
      }
      const t0 = performance.now()
      const llm = new CompatibleLLM(saved.llm, 'DeepSeek 娘')
      const res = await llm.reply('请只回复两个字：正常', [])
      const ms = Math.round(performance.now() - t0)
      this.setTestStatus(`连接成功（${ms}ms · 回复「${res.text.slice(0, 14)}」· 已自动保存）`, 'ok')
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      this.setTestStatus('连接失败：' + msg, 'err')
    } finally {
      btn.disabled = false
    }
  }

  private async commit(closeOnSuccess: boolean): Promise<Settings | null> {
    const submit = this.el.querySelector<HTMLButtonElement>('.primary')!
    submit.disabled = true
    this.error('')
    try {
      const s = this.collectSettings()
      if (s.character !== this.current.character) await this.actions.character(s.character)
      try {
        await this.actions.save(s)
      } catch (error) {
        if (s.character !== this.current.character) await this.actions.character(this.current.character)
        throw error
      }
      this.current = s
      this.actions.view(s.view)
      if (closeOnSuccess) this.el.close()
      return s
    } catch (e) {
      this.error(e)
      return null
    } finally {
      submit.disabled = false
    }
  }
}
