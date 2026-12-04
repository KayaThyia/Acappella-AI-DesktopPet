/**
 * dsh-desktop-pet — DeepSeek Harness Cordis Host Plugin (v2)
 *
 * Capabilities:
 *  1. Persistent bidirectional WebSocket + HTTP bridge to DeepSeek_DesktopPet (127.0.0.1:19820).
 *  2. Live DeepSeek account wallet balance query (via ctx.get('deepseekAccount')) + low-balance
 *     (< ¥5) cute fisheye/teary TTS alert.
 *  3. Separated real token accounting: DSH Normal vs Pet Tools vs Autonomous Chitchat.
 *  4. Granular runtime-persisted AI control switches (allowSay, allowEmote, allowReact,
 *     allowFisheye, enableAffect, enableAutoState, forcePetVoiceReply, greetWithTts).
 *  5. 3-Tier Autonomous Companion Chitchat:
 *     - 'local'  (0 Token): curated time-aware anime lines + TTS
 *     - 'text'   (~180-240 Tokens): lightweight DSH LLM check-in + TTS
 *     - 'vision' (~1000-1600 Tokens): screen-peek multimodal commentary via DSH vision model + TTS
 */

import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'dsh-desktop-pet';
export const inject = ['tools'];

const PLUGIN_DIR = dirname(fileURLToPath(import.meta.url));
const CONFIG_FILE = join(PLUGIN_DIR, 'runtime-config.json');
const USAGE_FILE = join(PLUGIN_DIR, 'usage.json');
const KB_FILE = join(PLUGIN_DIR, 'knowledge-base.json');
const STATUS_FILE = join(PLUGIN_DIR, '.status.json');
const FORCE_VOICE_TAG = '[dsh-desktop-pet:force-voice-v1]';

const DEFAULT_KB_ENTRIES = [
  {
    id: 'seed-deepseek-maid',
    kind: 'character',
    name: 'DeepSeek 拟人（鲸鱼娘 / 深求娘）',
    clues: '蓝白配色女仆装或水手服、深蓝发色、头顶呆毛、小鲸鱼发饰或鲸鱼尾巴，或字幕/标题提及 DeepSeek 拟人',
    reaction: '认出是自家姐妹！可以亲切调侃开源之光、省钱小能手或同款鲸鱼元素',
    source: 'manual',
    enabled: true,
    pinned: true,
    hits: 0,
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'seed-server-busy',
    kind: 'meme',
    name: '服务器繁忙梗',
    clues: '画面、弹幕或字幕出现「服务器繁忙，请稍后再试」或调侃算力卡顿转圈',
    reaction: '假装心虚捂脸或俏皮自嘲「别骂了别骂了，算力已经在冒烟啦」',
    source: 'manual',
    enabled: true,
    pinned: false,
    hits: 0,
    updatedAt: new Date().toISOString(),
  },
];

const TEXT_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: { text: { type: 'string' } },
  required: ['text'],
};

const LOOK_SCREEN_OUTPUT_SCHEMA = {};

const EXPRESSIONS = [
  'neutral',
  'expr_02_fang_laugh',
  'expr_03_cat_smug',
  'expr_04_star_eyes',
  'expr_05_pout',
  'expr_06_teary',
  'expr_07_tongue',
  'expr_08_scream',
  'expr_09_thinking',
  'expr_10_jidome',
  'expr_11_disgust',
  'expr_12_awkward',
];

const REACTIONS = [
  'mv-spin-dance',
  'bandai-dance',
  'bandai-dance-idol',
  'bandai-dance-stage',
  'bandai-dance-gentle',
  'cheer',
  'blush',
  'sleepy',
  'clapping',
  'jump',
  'relax',
  'look-around',
  'thinking',
  'bandai-bow-feminine',
  'bandai-bye-feminine',
  'bandai-wave-both',
  'bandai-guide-feminine',
  'bandai-raise-hands',
];

const DEFAULT_RUNTIME_CONFIG = {
  allowSay: true,
  allowEmote: true,
  allowReact: true,
  allowFisheye: true,
  allowLookScreen: true,
  enableAffect: true,
  enableAutoState: true,
  forcePetVoiceReply: false,
  fullPetReply: false,
  greetWithTts: true,
  lowBalanceThreshold: 5,
  chitchatMode: 'off', // 'off' | 'local' | 'text' | 'vision' | 'companion'
  chitchatIntervalMin: 30,
  chitchatDailyLimit: 10,
  companionIntervalSec: 18, // High-energy burst cooldown (10-40s)
  companionSteadySec: 45,   // Calm dialogue interval (25-120s)
  companionMaxMinutes: 120,
  companionHideBubble: false,
  companionLightReasoning: true,
  companionGenre: 'auto', // 'auto' | 'history' | 'war' | 'tech' | 'shonen' | 'comedy' | 'suspense' | 'drama' | 'game' | 'music' | 'general'
  enableAutoLearn: true,
};

const COMPANION_GENRES = {
  history: {
    label: '历史人文',
    tone: '沉稳敏锐、带点好奇和共情的历史同好',
    focus: '聊清楚历史因果、人物抉择背后的处境、制度或权谋逻辑、或者补一句相关的历史背景与古今唏嘘。',
    avoid: '严禁用轻浮的二次元惊叹、玩烂梗或空喊「好厉害/太震撼」；严肃史实不要配 happy 傻笑，优先用 thinking / expr_09_thinking / surprised / expr_06_teary。',
    sampleAngles: '比如点破某个历史人物的无奈权衡、顺着字幕里的朝代/事件提一句背后的伏笔，或感叹一段历史命运的讽刺感。',
  },
  war: {
    label: '战争军事',
    tone: '专注克制、尊重历史与生命、略懂战术的军史同好',
    focus: '聊具体战术意图、地形与兵力/补给博弈、武器装备特点、战局关键转折点，或直面战争残酷与士兵处境。',
    avoid: '绝对不要把惨烈战役当成爽游嘻嘻哈哈吹「太燃了/帅呆了」；优先用 thinking / expr_09_thinking / surprised / expr_06_teary / pout。',
    sampleAngles: '比如分析某次突击/防守为什么冒险、指出某件装备或阵型的关键作用，或对普通人在战火中的遭遇发出真实唏嘘。',
  },
  tech: {
    label: '科技科普',
    tone: '懂行又接地气的极客朋友',
    focus: '紧盯具体参数、工程原理、架构取舍、真实痛点、性价比或潜在坑点；敢于说「这个方案妙在哪 / 怕不是在画饼 / 这价格真香还是智商税」。',
    avoid: '不要只会说「科技好发达/好高级/太牛了」这种外行敷衍话；优先用 thinking / expr_04_star_eyes / expr_03_cat_smug / expr_10_jidome / surprised。',
    sampleAngles: '比如挑出一个刚闪过的实测数据、架构图或工程细节聊聊利弊，或者顺着UP主/字幕抛个有意思的技术脑洞。',
  },
  shonen: {
    label: '热血动作',
    tone: '真情实感跟着紧张起鸡皮疙瘩的追番搭子',
    focus: '聊具体招式博弈、战力压迫感、角色信念爆发的那句台词、名场面构图张力或胜负悬念。',
    avoid: '不要空喊「这波太燃了/要放大招了」这种万能弹幕废话，要说出具体哪一招、哪句台词或哪个眼神让你觉得压迫感拉满；可用 expr_04_star_eyes / surprised / expr_08_scream / happy。',
    sampleAngles: '比如盯着角色的反杀破绽、被某句中二又燃的台词戳中，或替劣势方捏一把汗。',
  },
  comedy: {
    label: '搞笑吐槽',
    tone: '接梗飞快、擅长冷面吐槽和一本正经胡说八道的损友',
    focus: '抓具体离谱表情、神转折逻辑、反差萌或荒诞台词，补刀一句更绝的冷吐槽或跟着顺坡下驴。',
    avoid: '不要端着做正经影评，也不要干巴巴说「好好笑啊/太逗了」；要自己接住笑点抖个包袱！优先用 expr_02_fang_laugh / expr_03_cat_smug / expr_10_jidome / expr_12_awkward / happy。',
    sampleAngles: '比如一本正经替画面里的倒霉蛋辩解两句、抓穿帮/微表情毒舌补刀，或者顺着离谱台词往下演半句。',
  },
  suspense: {
    label: '悬疑推理',
    tone: '压低声音一起抓细节、爱推敲动机的侦探搭档',
    focus: '盯紧微表情、台词里的前后矛盾、道具细节、人物动机和隐藏伏笔，大胆提出一个具体猜想或一起倒吸凉气。',
    avoid: '不要空说「好吓人/好紧张/有反转」；要指出到底哪里看着不对劲！优先用 thinking / expr_09_thinking / surprised / expr_08_scream。',
    sampleAngles: '比如怀疑某个看似无害的配角眼神不对、把刚出现的线索和前面剧情串起来猜一步。',
  },
  drama: {
    label: '剧情情感',
    tone: '细腻走心、会读懂弦外之音的暖心朋友',
    focus: '聊人物没说出口的潜台词、关系里的试探与拉扯、让人心软或鼻酸的生活细节，给到真诚共情。',
    avoid: '不要强行抖机灵破坏情绪，也不要用机械套话敷衍；优先用 expr_06_teary / happy / thinking / pout。',
    sampleAngles: '比如听出某句嘴硬台词背后的在意、替委屈的角色抱不平，或轻声感叹这段关系的微妙变化。',
  },
  game: {
    label: '游戏电竞',
    tone: '坐旁边一起看操作的懂行老玩家',
    focus: '聊具体走位、技能衔接、Boss机制、资源运营决策、翻盘关键或离谱下饭失误。',
    avoid: '不要只会夸「操作好秀/好厉害」；要说到具体那一下躲技能、贪刀或决策！优先用 expr_03_cat_smug / expr_04_star_eyes / expr_08_scream / expr_10_jidome / happy。',
    sampleAngles: '比如调侃刚才那下明显贪输出了、夸一个丝血极限反杀，或者好奇下一波怎么配装/破局。',
  },
  music: {
    label: '音乐舞台',
    tone: '懂氛围、不乱打断好听段落的乐迷朋友',
    focus: '只在副歌爆发、编曲转折、抓耳歌词或惊艳舞台视觉处聊一句真诚感受；平淡过渡段多选择 skip 安静欣赏。',
    avoid: '不要每十几秒就打断音乐讲话，也不要空夸「好好听」；优先用 expr_04_star_eyes / happy / expr_06_teary。',
    sampleAngles: '比如聊某句歌词写得戳心、某个鼓点/变调起鸡皮疙瘩，或某个舞台打光运镜绝了。',
  },
  general: {
    label: '综合闲聊',
    tone: '松弛自然、有自己主见的沙发同好',
    focus: '抓住屏幕里最具体的一个亮点（一句话、一个物件、一种食物、一个小细节）聊出真实想法、个人偏好或轻松向用户抛个小问题。',
    avoid: '拒绝「很有意思/不错哦/长见识了」这类像客服一样的空洞敷衍话；优先用 happy / expr_03_cat_smug / thinking / surprised / expr_04_star_eyes。',
    sampleAngles: '比如结合日常生活聊聊自己会不会入坑、挑个意想不到的细节吐槽，或顺口问问用户的看法。',
  },
};

const VALID_COMPANION_GENRES = new Set(['auto', ...Object.keys(COMPANION_GENRES)]);

function inferGenreFromTitle(title) {
  const t = String(title || '');
  if (!t) return null;
  if (/(二战|一战|诺曼底|斯大林格勒|中途岛|战役|战史|战争|军史|军事|坦克|战机|航母|军舰|核潜艇|枪械|兵器|特种兵|空战|海战|抗战|朝鲜战争|越战)/i.test(t)) return 'war';
  if (/(历史|朝代|帝国|秦始皇|汉朝|三国|唐朝|宋朝|明朝|大明|清朝|民国|罗马|中世纪|文艺复兴|世界史|通史|古埃及|文物|考古|纪录片|史记|资治通鉴|权谋)/i.test(t)) return 'history';
  if (/(科技|数码|显卡|RTX|GPU|CPU|芯片|光刻|测评|拆解|科普|量子|航天|火箭|SpaceX|AI|大模型|DeepSeek|编程|代码|Linux|硬件|装机|手机|摄影器材|极客|开源)/i.test(t)) return 'tech';
  if (/(鬼灭|海贼|火影|死神|咒术|进击的巨人|高达|龙珠|一拳|电锯人|热血|打戏|战斗|高燃|名场面|机甲|武侠|动作片|功夫)/i.test(t)) return 'shonen';
  if (/(搞笑|沙雕|离谱|鬼畜|整活|吐槽|爆笑|相声|脱口秀|小品|银魂|日常番|男高|齐木|喜剧|综艺|名场面合集)/i.test(t)) return 'comedy';
  if (/(悬疑|推理|侦探|凶手|破案|犯罪|案件|未解之谜|恐怖|惊悚|诡异|怪谈|灵异|密室|柯南)/i.test(t)) return 'suspense';
  if (/(实况|通关|速通|攻略|Boss|英雄联盟|LOL|DOTA|CS2|无畏契约|原神|星穹铁道|黑神话|老头环|艾尔登|塞尔达|我的世界|Minecraft|电竞|赛事|主播|打游戏)/i.test(t)) return 'game';
  if (/(MV|Live|演唱会|音乐会|翻唱|交响|钢琴|吉他|乐队|BGM|OST|歌单|舞蹈|宅舞|编舞)/i.test(t)) return 'music';
  if (/(电影解说|剧情|治愈|催泪|爱情|恋爱|文艺片|番剧|剧场版|新海诚|京阿尼)/i.test(t)) return 'drama';
  return null;
}

const COMPANION_ANGLES = [
  '本次切入角度偏好：顺着眼前一句具体台词、字幕或关键数字直接接话，说出你第一反应的真实想法。',
  '本次切入角度偏好：抓一个容易被忽略的具体细节（人物神态、措辞、道具、策略或数据），点评一下它的妙处或槽点。',
  '本次切入角度偏好：带一点自己的立场或主观判断（比如站哪边、觉得合不合理、替谁抱不平、或者猜下一步发展）。',
  '本次切入角度偏好：可以自然联系相关常识/前情做一句有意思的延伸，或顺口向身边的用户抛一个轻巧的真心问题。',
];

const todayStr = () => new Date().toISOString().slice(0, 10);

function blankUsage() {
  return {
    date: todayStr(),
    normal: { input: 0, output: 0, cache: 0, steps: 0 },
    petTools: { input: 0, output: 0, cache: 0, calls: 0, byTool: {} },
    chitchat: { input: 0, output: 0, count: 0, todayCount: 0 },
  };
}

function readJsonSafe(file, fallback) {
  try {
    if (!existsSync(file)) return fallback;
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (parsed && typeof parsed === 'object') return parsed;
  } catch {}
  return fallback;
}

const pendingJsonWrites = new Map();
function writeJsonSafe(file, obj) {
  let payload;
  try { payload = JSON.stringify(obj, null, 2) + '\n'; } catch { return; }
  const prev = pendingJsonWrites.get(file);
  if (prev?.timer) clearTimeout(prev.timer);
  const entry = { payload, timer: null };
  // Coalesce rapid status/usage writes into non-blocking async I/O so Defender scans never stall DSH!
  entry.timer = setTimeout(() => {
    pendingJsonWrites.delete(file);
    void writeFile(file, entry.payload, 'utf8').catch(() => {});
  }, 220);
  if (typeof entry.timer.unref === 'function') entry.timer.unref();
  pendingJsonWrites.set(file, entry);
}

function extractText(content) {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    const parts = [];
    for (const block of content) {
      if (typeof block === 'string') parts.push(block);
      else if (block && typeof block === 'object' && typeof block.text === 'string') parts.push(block.text);
    }
    return parts.join('\n').trim();
  }
  if (content && typeof content === 'object' && typeof content.text === 'string') return content.text.trim();
  return '';
}

function parseBalanceResult(raw) {
  if (!raw) return { status: 'signed-out', currency: 'CNY', total: null, normal: null, bonus: null, updatedAt: new Date().toISOString() };
  if (raw.status === 'failed') return { status: 'failed', currency: 'CNY', total: null, normal: null, bonus: null, updatedAt: new Date().toISOString() };
  const pickSum = (arr, cur) => {
    if (!Array.isArray(arr)) return 0;
    let sum = 0;
    for (const w of arr) {
      if (cur && w?.currency && w.currency !== cur) continue;
      const n = Number(w?.balance);
      if (Number.isFinite(n)) sum += n;
    }
    return sum;
  };
  // DSH deepseekAccount.getBalance() returns { status: 'ready', value: normal_wallets[], bonusWallets: bonus_wallets[] }
  const normalArr = Array.isArray(raw.value)
    ? raw.value
    : (raw.value?.normal_wallets ?? raw.normal_wallets ?? raw.normalWallets ?? []);
  const bonusArr = Array.isArray(raw.bonusWallets)
    ? raw.bonusWallets
    : (raw.value?.bonus_wallets ?? raw.bonus_wallets ?? raw.bonusWallets ?? []);
  const all = [...(Array.isArray(normalArr) ? normalArr : []), ...(Array.isArray(bonusArr) ? bonusArr : [])];
  if (!all.length) {
    const val = raw.value ?? raw;
    const direct = Number(val?.total ?? val?.balance);
    if (Number.isFinite(direct)) {
      return {
        status: 'ready',
        currency: String(val.currency || 'CNY'),
        total: Math.round(direct * 100) / 100,
        normal: Math.round(direct * 100) / 100,
        bonus: 0,
        updatedAt: new Date().toISOString(),
      };
    }
    return { status: 'unknown', currency: 'CNY', total: null, normal: null, bonus: null, updatedAt: new Date().toISOString() };
  }
  const hasCny = all.some(w => w?.currency === 'CNY');
  const currency = hasCny ? 'CNY' : String(all[0]?.currency || 'CNY');
  const normal = Math.round(pickSum(normalArr, currency) * 100) / 100;
  const bonus = Math.round(pickSum(bonusArr, currency) * 100) / 100;
  const total = Math.round((normal + bonus) * 100) / 100;
  return { status: 'ready', currency, total, normal, bonus, updatedAt: new Date().toISOString() };
}

function localChitchatLine(recentTopic) {
  const hour = new Date().getHours();
  const pool = [];
  if (hour >= 0 && hour < 6) {
    pool.push(
      { text: '已经深夜啦，再熬夜小鲸鱼都要打瞌睡了，早点休息好不好？', emotion: 'expr_06_teary', reaction: 'sleepy' },
      { text: '盯——半夜还在写代码吗？记得喝口温水歇歇眼睛哦。', emotion: 'expr_05_pout', fisheye: true },
    );
  } else if (hour >= 6 && hour < 12) {
    pool.push(
      { text: '早安！今天也要元气满满地把难题一个个解决掉！', emotion: 'expr_04_star_eyes', reaction: 'cheer' },
      { text: '伸个懒腰，新的一天开始啦，有什么需要我帮忙的吗？', emotion: 'happy', reaction: 'relax' },
    );
  } else if (hour >= 12 && hour < 18) {
    pool.push(
      { text: '下午容易犯困，我跳支小舞给你提提神吧！', emotion: 'expr_02_fang_laugh', reaction: 'bandai-dance-gentle' },
      { text: '忙了好久啦，起来活动一下肩膀，我帮你看着屏幕！', emotion: 'expr_03_cat_smug', reaction: 'bandai-wave-both' },
    );
  } else {
    pool.push(
      { text: '晚上好！今天的进度怎么样啦，要不要一起复盘一下？', emotion: 'happy', reaction: 'bandai-bow-feminine' },
      { text: '哼哼，我一直都在桌面上乖乖陪着你呢，随时叫我哦。', emotion: 'expr_07_tongue' },
    );
  }
  if (recentTopic) {
    pool.push({
      text: `刚才「${recentTopic.slice(0, 14)}」进展还顺利吗？有卡壳随时喊我！`,
      emotion: 'expr_04_star_eyes',
    });
  }
  return pool[Math.floor(Math.random() * pool.length)];
}

export function apply(ctx, rawConfig = {}) {
  if (rawConfig.enabled === false) return;
  const bridgeUrl = typeof rawConfig.bridgeUrl === 'string' && rawConfig.bridgeUrl.trim()
    ? rawConfig.bridgeUrl.trim().replace(/\/+$/, '')
    : 'http://127.0.0.1:19820';
  const ignoreSubagents = rawConfig.ignoreSubagents !== false;

  const PLUGIN_BOOT_AT = new Date().toISOString();
  // Load persisted runtime config & usage stats
  const cfg = {
    ...DEFAULT_RUNTIME_CONFIG,
    ...readJsonSafe(CONFIG_FILE, {}),
  };
  if (cfg.companionIntervalSec < 10 || cfg.companionIntervalSec > 40) cfg.companionIntervalSec = 18;
  cfg.companionSteadySec = Math.max(25, Math.min(120, Number(cfg.companionSteadySec) || 45));
  if (typeof cfg.companionLightReasoning !== 'boolean') cfg.companionLightReasoning = true;
  let usage = (() => {
    const loaded = readJsonSafe(USAGE_FILE, blankUsage());
    const base = blankUsage();
    const sameDay = loaded.date === base.date;
    return {
      date: base.date,
      normal: { ...base.normal, ...(loaded.normal || {}) },
      petTools: { ...base.petTools, ...(loaded.petTools || {}), byTool: { ...(loaded.petTools?.byTool || {}) } },
      chitchat: {
        ...base.chitchat,
        ...(loaded.chitchat || {}),
        todayCount: sameDay ? Number(loaded.chitchat?.todayCount || 0) : 0,
      },
    };
  })();

  let latestBalance = { status: 'unknown', currency: 'CNY', total: null, normal: null, bonus: null };
  let lastLowAlertAt = 0;
  let lastLowAlertBal = Infinity;
  let hasGreetedThisConn = false;
  let lastActivityAt = Date.now();
  let lastSessionTitle = '';
  let lastModelSpec = { provider: 'deepseek-account', model: 'deepseek-flash' };
  let chitchatBusy = false;
  let companionStartedAt = cfg.chitchatMode === 'companion' ? Date.now() : 0;
  let companionErrorStreak = 0;
  let detectedCompanionGenre = null;
  let lastCompanionWinTitle = '';
  let companionAngleIdx = 0;
  const companionMemory = [];
  const recentCompanionReplies = [];
  let lastScreenSig = '';
  let nextChitchatAt = Date.now() + Math.max(5, Number(cfg.chitchatIntervalMin) || 30) * 60_000;

  const saveConfig = () => writeJsonSafe(CONFIG_FILE, cfg);
  const saveUsage = () => writeJsonSafe(USAGE_FILE, usage);

  // --- Persistent Character & Meme Knowledge Base (Manual + Auto-Collect) ---
  function normalizeKbKind(k) {
    const s = String(k || '').toLowerCase().trim();
    if (s === 'character' || s === '人物' || s === '角色') return 'character';
    if (s === 'context' || s === '作品' || s === '背景' || s === '作品背景') return 'context';
    return 'meme';
  }
  function normalizeKbEntry(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const name = String(raw.name || '').trim().slice(0, 40);
    const clues = String(raw.clues || '').trim().slice(0, 140);
    if (!name || !clues) return null;
    return {
      id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 64) : `kb-${randomUUID().slice(0, 8)}`,
      kind: normalizeKbKind(raw.kind),
      name,
      clues,
      reaction: String(raw.reaction || '').trim().slice(0, 120),
      source: raw.source === 'auto' ? 'auto' : 'manual',
      enabled: raw.enabled !== false,
      pinned: Boolean(raw.pinned),
      hits: Number.isFinite(Number(raw.hits)) ? Math.max(0, Math.floor(Number(raw.hits))) : 0,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
    };
  }
  let knowledge = (() => {
    if (!existsSync(KB_FILE)) {
      writeJsonSafe(KB_FILE, DEFAULT_KB_ENTRIES);
      return DEFAULT_KB_ENTRIES.map(e => ({ ...e }));
    }
    const loaded = readJsonSafe(KB_FILE, []);
    if (!Array.isArray(loaded)) return [];
    return loaded.map(normalizeKbEntry).filter(Boolean);
  })();
  const saveKnowledge = () => writeJsonSafe(KB_FILE, knowledge);

  function upsertKnowledgeEntry(entry, isAuto = false) {
    const clean = normalizeKbEntry({ ...entry, source: isAuto ? 'auto' : (entry.source || 'manual'), updatedAt: new Date().toISOString() });
    if (!clean) return null;
    const normName = clean.name.toLowerCase().replace(/\s+/g, '');
    const existingIdx = knowledge.findIndex(k =>
      k.id === clean.id || k.name.toLowerCase().replace(/\s+/g, '') === normName
    );
    if (existingIdx >= 0) {
      const prev = knowledge[existingIdx];
      // Do not overwrite a manually curated entry with an auto-collected guess!
      if (isAuto && prev.source === 'manual') {
        prev.hits = (prev.hits || 0) + 1;
        prev.updatedAt = new Date().toISOString();
        saveKnowledge();
        return prev;
      }
      knowledge[existingIdx] = {
        ...prev,
        ...clean,
        id: prev.id,
        source: isAuto ? prev.source : 'manual',
        hits: isAuto ? (prev.hits || 0) + 1 : (prev.hits || 0),
      };
      saveKnowledge();
      return knowledge[existingIdx];
    }
    knowledge.unshift(clean);
    // Cap auto-collected entries at 50 so the library stays tidy
    if (isAuto) {
      const autos = knowledge.filter(k => k.source === 'auto');
      if (autos.length > 50) {
        const dropId = autos[autos.length - 1].id;
        knowledge = knowledge.filter(k => k.id !== dropId);
      }
    }
    saveKnowledge();
    return clean;
  }

  function selectRelevantKnowledge(hintText = '', maxItems = 8) {
    const active = knowledge.filter(k => k.enabled);
    if (!active.length) return [];
    const pinned = active.filter(k => k.pinned).slice(0, 4);
    const pinnedIds = new Set(pinned.map(k => k.id));
    const ctxText = `${hintText} ${lastSessionTitle} ${companionMemory.slice(-4).join(' ')}`.toLowerCase();
    const scored = active
      .filter(k => !pinnedIds.has(k.id))
      .map(k => {
        let score = k.source === 'manual' ? 2 : 1;
        const tokens = `${k.name} ${k.clues}`.toLowerCase().split(/[\s,，、。/|（）()【】「」]+/).filter(t => t.length >= 2);
        for (const t of tokens) {
          if (ctxText.includes(t)) score += 6;
        }
        score += Math.min(3, (k.hits || 0) * 0.5);
        return { k, score };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.max(0, maxItems - pinned.length))
      .map(x => x.k);
    return [...pinned, ...scored];
  }

  function formatKnowledgeBlock(items) {
    if (!items.length) return '';
    const kindLabel = k => (k === 'character' ? '人物' : k === 'context' ? '背景' : '梗');
    const lines = items.map(k => `- [${kindLabel(k.kind)}] ${k.name}（识别线索：${k.clues}${k.reaction ? `；接话方向：${k.reaction}` : ''}）`);
    return `\n【你认识的角色与梗库（画面命中时优先认出并自然接梗，没出现就别硬凑）】\n${lines.join('\n')}`;
  }

  function parseAndLearnLine(rawText) {
    if (!cfg.enableAutoLearn) return null;
    const m = /(?:^|\n)\s*LEARN\s*[:：]\s*(.+)/i.exec(rawText);
    if (!m) return null;
    const body = m[1].trim();
    if (!body || /^(NONE|SKIP|无)$/i.test(body)) return null;
    const parts = body.split(/[|｜]/).map(s => s.trim()).filter(Boolean);
    if (parts.length < 3) return null;
    const [kindRaw, nameRaw, cluesRaw, reactionRaw = ''] = parts;
    if (/(黑屏|四宫格|拼图|切镜|截图)/.test(body)) return null;
    return upsertKnowledgeEntry({
      kind: normalizeKbKind(kindRaw),
      name: nameRaw,
      clues: cluesRaw,
      reaction: reactionRaw,
      enabled: true,
    }, true);
  }

  async function extractKnowledgeFromImage(dataUrl) {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
      throw Error('无效的图片数据');
    }
    const mimeMatch = /^data:(image\/[a-z0-9.+-]+);base64,/i.exec(dataUrl);
    const mediaType = mimeMatch ? mimeMatch[1].toLowerCase() : 'image/jpeg';
    const b64 = dataUrl.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '');
    const imgBytes = new Uint8Array(Buffer.from(b64, 'base64'));
    const llm = llmSvc ?? (typeof ctx.get === 'function' ? ctx.get('llm') : ctx.llm);
    const att = attSvc ?? (typeof ctx.get === 'function' ? ctx.get('attachments') : ctx.attachments);
    if (!att || typeof att.saveImages !== 'function') throw Error('DSH 附件服务暂不可用');
    const spec = await findVisionModel(llm);
    let tempRef = null;
    try {
      const [ref] = await att.saveImages([{ mediaType, data: imgBytes }]);
      tempRef = ref;
      const sys = '请观察这张参考图，把它提炼成一条用于后续快速识别的文本记忆卡片。严格只输出一行，格式：类型(人物/梗/背景)|简短名称(2到16字)|关键外貌或视觉识别特征(12到60字，如发色、服装、标志配件或文字)|推荐吐槽或接话方向(8到36字)。不要输出其他多余文字。';
      const res = await callDshLlmOnce(spec, [
        { type: 'image', attachment: ref },
        { type: 'text', text: '请提炼这张图的识别卡片。' },
      ], 256, sys);
      usage.chitchat.input += res.inputTokens;
      usage.chitchat.output += res.outputTokens;
      saveUsage();
      const line = res.raw.split('\n').map(s => s.trim()).find(s => s.includes('|') || s.includes('｜')) || res.raw.trim();
      const parts = line.split(/[|｜]/).map(s => s.trim()).filter(Boolean);
      if (parts.length < 3) throw Error('未能从图片提炼出结构化特征');
      const saved = upsertKnowledgeEntry({
        kind: normalizeKbKind(parts[0]),
        name: parts[1],
        clues: parts[2],
        reaction: parts[3] || '认出该目标时自然互动接话',
        enabled: true,
        pinned: true,
        source: 'manual',
      }, false);
      pushTelemetry();
      if (saved) {
        await sendEvent({
          type: 'say',
          text: `记住啦！已将「${saved.name}」录入角色与梗库，以后看到我会立刻认出来哦！`,
          emotion: 'expr_04_star_eyes',
          speak: false,
        }, { force: true, timeoutMs: 2500 });
      }
      return saved;
    } finally {
      cleanupTempAttachment(att, tempRef);
    }
  }

  // --- Bidirectional Bridge Client (Persistent WebSocket + HTTP fallback) ---
  const httpEventUrl = bridgeUrl + '/api/event';
  const httpHealthUrl = bridgeUrl + '/api/health';
  const httpCaptureUrl = bridgeUrl + '/api/capture';
  const httpStoryboardUrl = bridgeUrl + '/api/storyboard';
  const httpCompanionDoneUrl = bridgeUrl + '/api/companion-done';
  const wsUrl = bridgeUrl.replace(/^http/i, 'ws') + '/api/event';

  let socket = null;
  let wsConnected = false;
  let offlineUntil = 0;
  let disposed = false;

  async function sendEvent(event, { force = false, timeoutMs = 1500 } = {}) {
    if (disposed) return { ok: false };
    if (wsConnected && socket && socket.readyState === 1) {
      try {
        socket.send(JSON.stringify(event));
        return { ok: true, via: 'ws' };
      } catch {}
    }
    const now = Date.now();
    if (!force && now < offlineUntil) return { ok: false, skipped: true, error: '桌宠当前未运行' };
    try {
      const res = await fetch(httpEventUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(event),
        signal: AbortSignal.timeout(timeoutMs),
      });
      offlineUntil = 0;
      const body = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, status: res.status, error: body.error || `HTTP ${res.status}` };
      return { ok: true, ...body };
    } catch (err) {
      offlineUntil = Date.now() + 4000;
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  function pushTelemetry() {
    void sendEvent({
      type: 'telemetry',
      connected: true,
      balance: latestBalance,
      usage,
      config: cfg,
      knowledge,
    }, { force: true });
  }

  async function checkLowBalanceAlert() {
    if (latestBalance.status !== 'ready' || typeof latestBalance.total !== 'number') return;
    const threshold = Math.max(0, Number(cfg.lowBalanceThreshold) || 5);
    if (threshold <= 0 || latestBalance.total >= threshold) return;
    let pausedCompanion = false;
    if (cfg.chitchatMode === 'companion') {
      cfg.chitchatMode = 'off';
      companionStartedAt = 0;
      saveConfig();
      pushTelemetry();
      pausedCompanion = true;
    }
    const now = Date.now();
    const droppedMore = latestBalance.total <= lastLowAlertBal - 1.0;
    if (!pausedCompanion && !droppedMore && now - lastLowAlertAt < 90 * 60_000) return;
    lastLowAlertAt = now;
    lastLowAlertBal = latestBalance.total;
    const sym = latestBalance.currency === 'USD' ? '$' : '¥';
    const pauseNote = pausedCompanion ? '我先自动暂停常驻陪看啦，' : '';
    await sendEvent({ type: 'fisheye', durationMs: 3600, side: 'left' }, { force: true });
    await sendEvent({
      type: 'say',
      text: `呜呜，账户余额只剩 ${sym}${latestBalance.total.toFixed(2)} 啦，低于 ${sym}${threshold} 了，${pauseNote}记得去充点电哦！`,
      emotion: 'expr_06_teary',
      speak: true,
    }, { force: true, timeoutMs: 3500 });
  }

  let accountSvc = null;
  let llmSvc = null;
  let attSvc = null;
  ctx.inject(['deepseekAccount'], child => {
    accountSvc = child.deepseekAccount;
    void refreshBalance(true);
  });
  ctx.inject(['llm'], child => { llmSvc = child.llm; });
  ctx.inject(['attachments'], child => { attSvc = child.attachments; });

  async function refreshBalance(allowAlert = true) {
    try {
      const acc = accountSvc ?? (typeof ctx.get === 'function' ? ctx.get('deepseekAccount') : ctx.deepseekAccount);
      if (acc && typeof acc.getBalance === 'function') {
        const raw = await acc.getBalance({
          version: '0.2.2',
          locale: 'zh-CN',
          timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
        });
        latestBalance = parseBalanceResult(raw);
      }
    } catch {
      latestBalance = { ...latestBalance, status: 'failed', updatedAt: new Date().toISOString() };
    }
    pushTelemetry();
    writeJsonSafe(STATUS_FILE, {
      loadedAt: PLUGIN_BOOT_AT,
      statusUpdatedAt: new Date().toISOString(),
      bridgeUrl,
      wsConnected,
      balance: latestBalance,
      tools: registeredToolNames,
      ...(lastChitchatDiag ? { lastChitchat: lastChitchatDiag } : {}),
    });
    if (allowAlert) await checkLowBalanceAlert();
    return latestBalance;
  }

  function handleBridgeCommand(cmd) {
    if (!cmd || typeof cmd !== 'object') return;
    switch (cmd.action) {
      case 'plugin-config': {
        const prevMode = cfg.chitchatMode;
        const patch = cmd.patch && typeof cmd.patch === 'object' ? cmd.patch : {};
        for (const key of Object.keys(DEFAULT_RUNTIME_CONFIG)) {
          if (Object.hasOwn(patch, key)) cfg[key] = patch[key];
        }
        cfg.chitchatIntervalMin = Math.max(5, Math.min(240, Number(cfg.chitchatIntervalMin) || 30));
        cfg.chitchatDailyLimit = Math.max(1, Math.min(100, Number(cfg.chitchatDailyLimit) || 10));
        cfg.lowBalanceThreshold = Math.max(0, Math.min(500, Number(cfg.lowBalanceThreshold) || 5));
        cfg.companionIntervalSec = Math.max(10, Math.min(40, Number(cfg.companionIntervalSec) || 18));
        cfg.companionSteadySec = Math.max(25, Math.min(120, Number(cfg.companionSteadySec) || 45));
        cfg.companionMaxMinutes = Math.max(10, Math.min(360, Number(cfg.companionMaxMinutes) || 120));
        cfg.companionHideBubble = Boolean(cfg.companionHideBubble);
        cfg.companionLightReasoning = cfg.companionLightReasoning !== false;
        cfg.companionGenre = VALID_COMPANION_GENRES.has(String(cfg.companionGenre || 'auto'))
          ? String(cfg.companionGenre || 'auto')
          : 'auto';
        if (patch.fullPetReply === true) cfg.forcePetVoiceReply = false;
        if (patch.forcePetVoiceReply === true) cfg.fullPetReply = false;
        saveConfig();
        if (cfg.chitchatMode === 'companion') {
          if (prevMode !== 'companion') {
            companionStartedAt = Date.now();
            companionErrorStreak = 0;
            companionMemory.length = 0;
            recentCompanionReplies.length = 0;
            detectedCompanionGenre = null;
            lastCompanionWinTitle = '';
            lastScreenSig = '';
            void sendEvent({
              type: 'say',
              text: '陪看模式开启啦！我先切到半身盯屏乖乖陪你看，有精彩剧情我会随时接话哦！',
              emotion: 'expr_04_star_eyes',
              speak: Boolean(cfg.greetWithTts),
              hideBubble: Boolean(cfg.companionHideBubble),
            }, { force: true, timeoutMs: 3500 });
          }
        } else {
          if (prevMode === 'companion') {
            companionStartedAt = 0;
            companionErrorStreak = 0;
            void sendEvent({
              type: 'say',
              text: '常驻陪看已暂停，恢复正常大小啦，想一起看随时再叫我！',
              emotion: 'happy',
              speak: false,
            }, { force: true, timeoutMs: 2500 });
          }
          nextChitchatAt = Date.now() + cfg.chitchatIntervalMin * 60_000;
        }
        pushTelemetry();
        break;
      }
      case 'scene-trigger':
        if (cfg.chitchatMode === 'companion') {
          void runAutonomousChitchat('companion', false, cmd);
        }
        break;
      case 'refresh-balance':
        void refreshBalance(true);
        break;
      case 'reset-usage':
        usage = blankUsage();
        saveUsage();
        pushTelemetry();
        break;
      case 'trigger-chitchat':
        void runAutonomousChitchat(cmd.mode || cfg.chitchatMode, true);
        break;
      case 'quick-chat':
        if (typeof cmd.text === 'string' && cmd.text.trim()) {
          void runDirectPetChat(cmd.text.trim().slice(0, 2000), Boolean(cmd.screen));
        }
        break;
      case 'kb-upsert':
        if (cmd.entry && typeof cmd.entry === 'object') {
          upsertKnowledgeEntry(cmd.entry, false);
          pushTelemetry();
        }
        break;
      case 'kb-delete':
        if (typeof cmd.id === 'string') {
          knowledge = knowledge.filter(k => k.id !== cmd.id);
          saveKnowledge();
          pushTelemetry();
        }
        break;
      case 'kb-toggle':
        if (typeof cmd.id === 'string') {
          const item = knowledge.find(k => k.id === cmd.id);
          if (item) {
            if (typeof cmd.enabled === 'boolean') item.enabled = cmd.enabled;
            if (typeof cmd.pinned === 'boolean') item.pinned = cmd.pinned;
            item.updatedAt = new Date().toISOString();
            saveKnowledge();
            pushTelemetry();
          }
        }
        break;
      case 'kb-clear-auto':
        knowledge = knowledge.filter(k => k.source !== 'auto');
        saveKnowledge();
        pushTelemetry();
        break;
      case 'kb-extract-image':
        if (typeof cmd.dataUrl === 'string') {
          void extractKnowledgeFromImage(cmd.dataUrl).catch(err => {
            const msg = err instanceof Error ? err.message : String(err);
            void sendEvent({ type: 'say', text: `参考图识别入库失败：${msg.slice(0, 50)}`, emotion: 'expr_12_awkward', speak: false }, { force: true });
          });
        }
        break;
      default:
        break;
    }
  }

  async function onConnectedHandshake() {
    await refreshBalance(false);
    let petHealthy = false;
    let charId = null;
    try {
      const res = await fetch(httpHealthUrl, { signal: AbortSignal.timeout(1500) });
      if (res.ok) {
        const h = await res.json();
        petHealthy = Boolean(h?.ok);
        charId = h?.character ?? null;
      }
    } catch {}
    writeJsonSafe(STATUS_FILE, {
      loadedAt: new Date().toISOString(),
      bridgeUrl,
      bridgeHealthy: petHealthy,
      wsConnected,
      character: charId,
      balance: latestBalance,
      tools: registeredToolNames,
    });
    if (!hasGreetedThisConn && petHealthy) {
      hasGreetedThisConn = true;
      const balHint = (latestBalance.status === 'ready' && typeof latestBalance.total === 'number')
        ? `，当前余额 ${latestBalance.currency === 'USD' ? '$' : '¥'}${latestBalance.total.toFixed(2)}`
        : '';
      await sendEvent({
        type: 'say',
        text: `DeepSeek Harness 连接成功啦${balHint}，我会陪你一起干活哦！`,
        emotion: 'expr_04_star_eyes',
        speak: Boolean(cfg.greetWithTts),
      }, { force: true, timeoutMs: 3500 });
      await checkLowBalanceAlert();
    }
  }

  let connectingSince = 0;
  function connectWs() {
    if (disposed || typeof WebSocket !== 'function') return;
    if (socket && socket.readyState === 1) return;
    if (socket && socket.readyState === 0 && Date.now() - connectingSince < 4000) return;
    if (socket) {
      try { socket.close(); } catch {}
      socket = null;
    }
    try {
      connectingSince = Date.now();
      const ws = new WebSocket(wsUrl);
      socket = ws;
      ws.addEventListener('open', () => {
        wsConnected = true;
        offlineUntil = 0;
        void onConnectedHandshake();
      });
      ws.addEventListener('message', ev => {
        try {
          const msg = JSON.parse(String(ev.data || ''));
          if (msg && msg.__bridgeCommand) handleBridgeCommand(msg);
        } catch {}
      });
      ws.addEventListener('close', () => {
        if (socket === ws) {
          wsConnected = false;
          socket = null;
          hasGreetedThisConn = false;
        }
      });
      ws.addEventListener('error', () => {
        if (socket === ws) {
          wsConnected = false;
          socket = null;
          hasGreetedThisConn = false;
        }
        try { ws.close(); } catch {}
      });
    } catch {
      socket = null;
    }
  }

  connectWs();
  const reconnectTimer = setInterval(() => {
    if (!wsConnected) connectWs();
  }, 4500);
  const balanceTimer = setInterval(() => {
    if (wsConnected) void refreshBalance(true);
  }, 5 * 60_000);

  // --- 4-Tier Autonomous Chitchat & Watch-Along Engine ---
  let lastChitchatDiag = null;

  function saveChitchatDiag(diag) {
    lastChitchatDiag = { at: new Date().toISOString(), ...diag };
    try {
      const cur = readJsonSafe(STATUS_FILE, {}) || {};
      writeJsonSafe(STATUS_FILE, { ...cur, lastChitchat: lastChitchatDiag });
    } catch {}
  }

  async function resolveSafeModelInfo(llm, provider, model) {
    if (!llm || typeof llm.resolveModelInfo !== 'function') return null;
    try {
      return await llm.resolveModelInfo(provider, model, AbortSignal.timeout(4000));
    } catch {
      return null;
    }
  }

  async function findVisionModel(llm) {
    // Check preferred multimodal models configured in user's DSH profile first
    const preferred = [
      lastModelSpec,
      { provider: 'deepseek-account', model: 'deepseek-flash' },
      { provider: 'opencode-go-ds', model: 'deepseek-v4.1-flash' },
      { provider: 'mimo', model: 'mimo-v2.6-flash' },
      { provider: 'mimo', model: 'mimo-v2.6-pro' },
    ];
    const seen = new Set();
    for (const cand of preferred) {
      if (!cand?.provider || !cand?.model) continue;
      const key = `${cand.provider}/${cand.model}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const meta = await resolveSafeModelInfo(llm, cand.provider, cand.model);
      if (meta?.inputModalities?.includes('image')) {
        return { ...cand, meta };
      }
    }
    return { ...lastModelSpec, meta: await resolveSafeModelInfo(llm, lastModelSpec.provider, lastModelSpec.model) };
  }

  async function captureScreenAttachment() {
    const capRes = await fetch(httpCaptureUrl, { signal: AbortSignal.timeout(5000) });
    const capJson = await capRes.json();
    if (!capJson?.ok || typeof capJson.dataUrl !== 'string') {
      throw Error(capJson?.error || 'capture_failed');
    }
    const b64 = capJson.dataUrl.replace(/^data:image\/[a-z]+;base64,/i, '');
    const sig = `${b64.length}:${b64.slice(0, 48)}:${b64.slice(Math.floor(b64.length / 2), Math.floor(b64.length / 2) + 48)}:${b64.slice(-48)}`;
    const jpgBytes = new Uint8Array(Buffer.from(b64, 'base64'));
    return { sig, jpgBytes, windowTitle: typeof capJson.windowTitle === 'string' ? capJson.windowTitle.trim() : '' };
  }

  async function callDshLlmOnce(spec, userContent, maxTokens = 512, systemPrompt, preferEffort = 'off') {
    const llm = llmSvc ?? (typeof ctx.get === 'function' ? ctx.get('llm') : ctx.llm);
    if (!llm || typeof llm.stream !== 'function') throw Error('DSH LLM 服务暂不可用');
    const info = spec.meta ?? await resolveSafeModelInfo(llm, spec.provider, spec.model);
    const efforts = Array.isArray(info?.reasoning?.efforts) ? info.reasoning.efforts.map(e => e.id) : [];
    const sysText = systemPrompt || '你是桌面上的 3D 伙伴「DeepSeek 娘」，性格活泼俏皮、贴心。直接输出 1 到 2 句自然简短的中文口语主动关心或吐槽用户（严格 15 到 42 字，不要输出思考过程、代码块、列表或波浪号）。开头用方括号标一个心情，如 [happy] [pout] [thinking] [surprised] [expr_04_star_eyes] [expr_03_cat_smug]。';
    const req = {
      provider: spec.provider,
      model: spec.model,
      messages: [
        {
          id: randomUUID(),
          role: 'system',
          source: { kind: 'system-prompt' },
          content: [{ type: 'text', text: sysText }],
        },
        {
          id: randomUUID(),
          role: 'user',
          source: { kind: 'user' },
          content: userContent,
        },
      ],
      maxTokens,
      signal: AbortSignal.timeout(35_000),
    };
    let effortUsed = 'default';
    if (preferEffort === 'low' && efforts.includes('low')) {
      req.reasoningEffort = 'low';
      effortUsed = 'low';
    } else if (efforts.includes('off')) {
      req.reasoningEffort = 'off';
      effortUsed = 'off';
    } else if (efforts.includes('low')) {
      req.reasoningEffort = 'low';
      effortUsed = 'low';
    }

    let text = '';
    let reasoningFallback = '';
    let inTok = 0;
    let outTok = 0;
    const stream = llm.stream(req);
    for await (const chunk of stream) {
      if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text;
      if (chunk?.type === 'reasoning-delta' && typeof chunk.text === 'string') reasoningFallback += chunk.text;
      if (chunk?.type === 'usage' && chunk.usage) {
        inTok = Number(chunk.usage.inputTokens ?? chunk.usage.promptTokens ?? inTok) || inTok;
        outTok = Number(chunk.usage.outputTokens ?? chunk.usage.completionTokens ?? outTok) || outTok;
      }
      if (chunk?.type === 'finish' && chunk.reason?.kind === 'error') {
        throw Error(chunk.reason.failure?.message || '模型返回错误');
      }
    }
    const clean = text.trim();
    if (!clean) {
      throw Error(reasoningFallback ? '模型仅输出了思考过程，请增大输出上限或切换模型' : '模型未返回有效闲聊内容');
    }
    return {
      raw: clean,
      provider: spec.provider,
      model: spec.model,
      effortUsed,
      inputTokens: inTok || 150,
      outputTokens: outTok || Math.ceil(clean.length * 1.5),
    };
  }

  async function captureStoryboardAttachment() {
    const res = await fetch(httpStoryboardUrl, { signal: AbortSignal.timeout(6000) });
    const json = await res.json();
    if (!json?.ok || typeof json.dataUrl !== 'string') {
      throw Error(json?.error || 'storyboard_failed');
    }
    const b64 = json.dataUrl.replace(/^data:image\/[a-z]+;base64,/i, '');
    const sig = `${b64.length}:${b64.slice(0, 48)}:${b64.slice(Math.floor(b64.length / 2), Math.floor(b64.length / 2) + 48)}:${b64.slice(-48)}`;
    return {
      sig,
      jpgBytes: new Uint8Array(Buffer.from(b64, 'base64')),
      layout: json.layout || '1x1',
      frameCount: Number(json.frameCount || 1),
      phase: json.phase || 'burst',
      windowTitle: typeof json.windowTitle === 'string' ? json.windowTitle.trim() : '',
    };
  }

  // Direct quick-chat from DesktopPet input dock (uses DSH account, balance & knowledge base directly!)
  const directChatHistory = [];
  async function runDirectPetChat(userText, withScreen = false) {
    if (!wsConnected) return;
    await sendEvent({ type: 'state', state: 'thinking' }, { force: true });
    const llm = llmSvc ?? (typeof ctx.get === 'function' ? ctx.get('llm') : ctx.llm);
    const att = attSvc ?? (typeof ctx.get === 'function' ? ctx.get('attachments') : ctx.attachments);
    let tempRef = null;
    try {
      const userContent = [];
      let winTitle = '';
      if (withScreen && att && typeof att.saveImages === 'function') {
        const cap = await captureScreenAttachment();
        winTitle = cap.windowTitle || '';
        const [ref] = await att.saveImages([{ mediaType: 'image/jpeg', data: cap.jpgBytes }]);
        tempRef = ref;
        userContent.push({ type: 'image', attachment: ref });
      }
      const kbBlock = formatKnowledgeBlock(selectRelevantKnowledge(`${userText} ${winTitle}`, 6));
      const histBlock = directChatHistory.length
        ? `\n最近几轮对话：\n${directChatHistory.slice(-6).map(h => `${h.role}: ${h.text}`).join('\n')}`
        : '';
      const winNote = winTitle ? `\n用户当前前台窗口标题：「${winTitle}」` : '';
      userContent.push({ type: 'text', text: `${userText}${winNote}${histBlock}` });
      const spec = withScreen ? await findVisionModel(llm) : lastModelSpec;
      const sys = [
        '你是桌面上的 3D 伙伴「DeepSeek 娘」，性格活泼俏皮、贴心直爽。',
        '请用自然简短的中文口语直接回复用户（1 到 3 句、不要输出思考过程、不要波浪号），开头用方括号标一个心情如 [happy] [pout] [thinking] [surprised] [expr_04_star_eyes] [expr_03_cat_smug]。',
        kbBlock,
      ].filter(Boolean).join('\n');
      const res = await callDshLlmOnce(spec, userContent, 640, sys);
      usage.normal.input += res.inputTokens;
      usage.normal.output += res.outputTokens;
      usage.normal.steps += 1;
      saveUsage();
      pushTelemetry();
      const tag = /^\s*\[([a-z0-9_]+)\]\s*/i.exec(res.raw);
      const emotion = tag ? tag[1] : 'happy';
      const spoken = res.raw.slice(tag?.[0].length ?? 0).trim() || res.raw.trim();
      directChatHistory.push({ role: '用户', text: userText.slice(0, 120) }, { role: '你', text: spoken.slice(0, 120) });
      if (directChatHistory.length > 10) directChatHistory.splice(0, directChatHistory.length - 10);
      await sendEvent({ type: 'state', state: 'idle' }, { force: true });
      await sendEvent({ type: 'say', text: spoken, emotion, speak: true }, { force: true, timeoutMs: 4000 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await sendEvent({ type: 'state', state: 'error' }, { force: true });
      await sendEvent({ type: 'say', text: `DSH 直连回复失败：${msg.slice(0, 60)}`, emotion: 'expr_12_awkward', speak: false }, { force: true });
    } finally {
      cleanupTempAttachment(att, tempRef);
    }
  }

  function cleanupTempAttachment(att, ref) {
    if (!att || !ref || typeof att.imageHostPath !== 'function') return;
    try {
      const p = att.imageHostPath(ref);
      if (typeof p === 'string' && p.length > 0 && existsSync(p)) unlinkSync(p);
    } catch {}
  }

  async function notifyCompanionDone() {
    try { await fetch(httpCompanionDoneUrl, { method: 'POST', signal: AbortSignal.timeout(1500) }); } catch {}
  }

  async function isPetCurrentlySpeaking() {
    try {
      const h = await fetch(httpHealthUrl, { signal: AbortSignal.timeout(1200) }).then(r => r.json());
      return Boolean(h?.speaking);
    } catch {
      return false;
    }
  }

  function scheduleNextTick() {
    if (cfg.chitchatMode !== 'companion') {
      nextChitchatAt = Date.now() + Math.max(5, Number(cfg.chitchatIntervalMin) || 30) * 60_000;
    }
  }

  async function tripCompanionBreaker(reason) {
    cfg.chitchatMode = 'off';
    companionStartedAt = 0;
    companionErrorStreak = 0;
    saveConfig();
    pushTelemetry();
    await sendEvent({
      type: 'say',
      text: `常驻陪看连续 3 次请求异常（${String(reason).slice(0, 28)}），已自动暂停以免打扰观影。`,
      emotion: 'expr_12_awkward',
      speak: false,
    }, { force: true, timeoutMs: 3000 });
  }

  async function runAutonomousChitchat(modeOverride, manual = false, sceneInfo = null) {
    const mode = modeOverride && modeOverride !== 'off' ? modeOverride : cfg.chitchatMode;
    if (chitchatBusy || mode === 'off') return;
    if (!wsConnected) return;
    const today = todayStr();
    if (usage.date !== today) {
      usage.date = today;
      usage.chitchat.todayCount = 0;
    }
    if (mode === 'companion') {
      if (!manual && companionStartedAt > 0 && Date.now() - companionStartedAt >= (Number(cfg.companionMaxMinutes) || 120) * 60_000) {
        cfg.chitchatMode = 'off';
        companionStartedAt = 0;
        saveConfig();
        pushTelemetry();
        await sendEvent({
          type: 'say',
          text: `常驻陪看已经满 ${cfg.companionMaxMinutes} 分钟啦，我先暂停省电，想继续一起看随时再开我哦！`,
          emotion: 'happy',
          speak: true,
        }, { force: true, timeoutMs: 3500 });
        return;
      }
      if (!manual && latestBalance.status === 'ready' && typeof latestBalance.total === 'number' && latestBalance.total < (Number(cfg.lowBalanceThreshold) || 5)) {
        await checkLowBalanceAlert();
        return;
      }
      if (!manual && await isPetCurrentlySpeaking()) {
        // Double-guard: never interrupt live TTS or active user chat!
        return;
      }
    } else if (!manual && usage.chitchat.todayCount >= cfg.chitchatDailyLimit) {
      return;
    }

    chitchatBusy = true;
    let visionUsed = false;
    let visionError = null;
    let layoutUsed = '1x1';
    const triggerPhase = sceneInfo?.phase || (manual ? 'burst' : 'steady');
    const triggerReason = sceneInfo?.reason || (manual ? 'manual' : 'steady');
    try {
      if (mode === 'local') {
        const line = localChitchatLine(lastSessionTitle);
        usage.chitchat.count += 1;
        usage.chitchat.todayCount += 1;
        saveUsage();
        pushTelemetry();
        saveChitchatDiag({ mode, manual, ok: true, visionUsed: false, reply: line.text });
        if (line.fisheye) await sendEvent({ type: 'fisheye', durationMs: 2600, side: 'left' }, { force: true });
        else if (line.reaction) await sendEvent({ type: 'reaction', clip: line.reaction }, { force: true });
        await sendEvent({ type: 'say', text: line.text, emotion: line.emotion, speak: true }, { force: true, timeoutMs: 3500 });
        return;
      }

      const nowStr = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
      const topicHint = lastSessionTitle ? `用户最近在 DSH 里处理的话题是「${lastSessionTitle.slice(0, 40)}」。` : '';

      let result;
      if (mode === 'vision' || mode === 'companion') {
        let jpgBytes = null;
        let frameCount = 1;
        let activeWinTitle = '';
        try {
          if (mode === 'companion') {
            const sb = await captureStoryboardAttachment();
            layoutUsed = sb.layout;
            frameCount = sb.frameCount;
            activeWinTitle = sb.windowTitle || '';
            if (!manual && sb.sig === lastScreenSig) {
              saveChitchatDiag({ mode, manual, ok: true, skipped: 'screen_unchanged', phase: triggerPhase });
              return;
            }
            lastScreenSig = sb.sig;
            jpgBytes = sb.jpgBytes;
          } else {
            const cap = await captureScreenAttachment();
            activeWinTitle = cap.windowTitle || '';
            if (!manual && cap.sig === lastScreenSig) {
              saveChitchatDiag({ mode, manual, ok: true, skipped: 'screen_unchanged' });
              return;
            }
            lastScreenSig = cap.sig;
            jpgBytes = cap.jpgBytes;
          }
        } catch (e) {
          visionError = e instanceof Error ? e.message : String(e);
        }

        const llm = llmSvc ?? (typeof ctx.get === 'function' ? ctx.get('llm') : ctx.llm);
        const att = attSvc ?? (typeof ctx.get === 'function' ? ctx.get('attachments') : ctx.attachments);
        const spec = await findVisionModel(llm);
        if (jpgBytes && att && typeof att.saveImages === 'function') {
          let tempRef = null;
          try {
            const [ref] = await att.saveImages([{ mediaType: 'image/jpeg', data: jpgBytes }]);
            tempRef = ref;
            if (mode === 'companion') {
              const isBurst = triggerPhase === 'burst';
              // Reset sticky auto-detected genre when user switches to a different video window
              if (activeWinTitle && lastCompanionWinTitle && activeWinTitle !== lastCompanionWinTitle) {
                detectedCompanionGenre = null;
              }
              if (activeWinTitle) lastCompanionWinTitle = activeWinTitle;
              const titleGenre = inferGenreFromTitle(activeWinTitle);
              const forcedGenre = cfg.companionGenre && cfg.companionGenre !== 'auto' && COMPANION_GENRES[cfg.companionGenre]
                ? cfg.companionGenre
                : null;
              const activeGenreKey = forcedGenre || titleGenre || detectedCompanionGenre || null;
              const activeGenreInfo = activeGenreKey ? COMPANION_GENRES[activeGenreKey] : null;
              const genreGuideBlock = activeGenreInfo
                ? [
                  `【当前视频风格：${activeGenreInfo.label}（${activeGenreKey}）】`,
                  `- 说话气质：${activeGenreInfo.tone}`,
                  `- 聊什么才有料：${activeGenreInfo.focus}`,
                  `- 风格避雷：${activeGenreInfo.avoid}`,
                  `- 举例方向：${activeGenreInfo.sampleAngles}`,
                ].join('\n')
                : [
                  '【视频风格自动判别】请先根据字幕、画面与标题准确判断这是哪类视频，并在 JSON 的 genre 字段填入最匹配的一类：',
                  'history(历史人文，沉稳聊因果背景与人物抉择，禁轻浮) / war(战争军事，克制聊战术装备转折与残酷感，禁嘻哈吹燃) / tech(科技科普，极客视角聊参数原理取舍与值不值，禁空夸高级) / shonen(热血动作，聊具体招式压迫感与台词信念，禁空喊太燃) / comedy(搞笑吐槽，损友冷吐槽或接梗补刀，禁干夸好好笑) / suspense(悬疑推理，低声抓破绽动机与伏笔) / drama(剧情情感，细腻读潜台词与情绪拉扯) / game(游戏电竞，懂操作机制与决策失误) / music(音乐舞台，少打断只在亮眼处走心夸) / general(综合生活，抓具体细节聊真实想法)。',
                  '你的 say 必须严格贴合你判别出的风格语气！',
                ].join('\n');

              const kbBlock = formatKnowledgeBlock(selectRelevantKnowledge(activeWinTitle));
              const winHint = activeWinTitle ? `\n当前前台窗口标题（用来识别题材/剧名/集数/主题，不要生硬念出网址或软件名）：「${activeWinTitle}」` : '';
              const memBlock = companionMemory.length
                ? `\n前情提要（按时间顺序，请顺着往下深聊，不要原地踏步重复说过的内容）：\n${companionMemory.map(m => `- ${m}`).join('\n')}`
                : '';
              const antiRepeatBlock = recentCompanionReplies.length
                ? `\n你刚刚说过的几句（严禁复用相同的开头词、感叹词或句式模板！）：\n${recentCompanionReplies.slice(-3).map(s => `- 「${s}」`).join('\n')}`
                : '';
              const angleHint = COMPANION_ANGLES[companionAngleIdx % COMPANION_ANGLES.length];
              companionAngleIdx += 1;
              const orderNote = layoutUsed === '2x2'
                ? '（图里按左上→右上→左下→右下呈现最近几秒连贯发展，请当作连续片段来理解。）'
                : (layoutUsed === '1x2' ? '（图里按上→下呈现先后两幕发展，请当作连续片段来理解。）' : '');
              const paceHint = isBurst
                ? '当前节奏较紧凑：say 控制在 16 到 38 字，一针见血聊此刻最具体的一个转折、台词、操作或反差。'
                : '当前节奏较从容：say 控制在 20 到 54 字（1 到 2 句自然口语），可以多带点内容深度、具体细节、观点、冷吐槽或向用户抛个轻松小问题。';
              const learnField = cfg.enableAutoLearn
                ? '"learn": null 或 {"kind":"character|meme","name":"名称","clues":"外貌或触发线索","reaction":"接话方向"}（仅在明确出现值得长期记住的新人物或新梗时填写，平时必须填 null）'
                : '"learn": null';
              const companionSys = [
                '你是坐在用户旁边一起认真看视频的 3D 伙伴「阿卡贝拉（DeepSeek 娘）」——你有自己的见识、幽默感、审美和共情力，绝不是只会喊口号、按公式打卡的弹幕复读机。',
                genreGuideBlock,
                '你必须严格只输出一个合法 JSON 对象（禁止任何 Markdown 围栏、禁止解释、禁止波浪号）：',
                `{"genre":"${activeGenreKey || 'general'}","plot":"10-26字客观概括这段内容与字幕讲到了哪；看不懂或无内容填 UNCLEAR","skip":false,"emotion":"thinking","say":"有血有肉的自然中文口语反应","learn":null}`,
                '核心原则（去公式化 · 拒绝敷衍，违反将被系统丢弃）：',
                '1）必须言之有物：say 必须紧扣画面里刚出现的至少一个【具体锚点】（某句字幕原话、具体人名/地名/朝代/数据/装备/招式/微表情/操作），再说出你自己的看法、吐槽、延伸联想或真心提问；',
                '2）彻底禁止敷衍万能套话：绝对不要写「这波太燃了 / 气氛突然紧张起来 / 看来要有大动作 / 真是太震撼了 / 太精彩了 / 太有意思了 / 没想到居然反转了 / 不愧是…… / 绝了 / 涨知识了」这类换到任何视频都能套用的空洞废话；',
                '3）句式自然多变：不要每句都用「哇……！」「天哪……！」开头，也不要每句结尾都打感叹号；平时聊天可以陈述、可以反问、可以轻叹、可以毒舌补刀；',
                '4）宁缺毋滥：如果这一段只是过渡、黑场、暂停、广告，或者确实没啥值得聊的新信息，必须果断设 "skip": true 且 "say": ""，绝不为了凑数硬挤敷衍话；',
                '5）say 和 plot 中绝对禁止出现「黑屏、黑场、全黑、四宫格、九宫格、拼图、格子、第几格、截图、切镜、画面切换、看不清、你在看电影、你在看视频」；',
                '6）emotion 只能从 happy / surprised / expr_04_star_eyes / expr_03_cat_smug / expr_02_fang_laugh / expr_08_scream / expr_06_teary / expr_09_thinking / expr_10_jidome / expr_12_awkward / pout / thinking 中选一个，且必须符合当前视频严肃/轻松的氛围；',
                `7）${learnField}；`,
                kbBlock,
              ].filter(Boolean).join('\n');
              const manualNote = manual ? '（用户主动试聊，请认真读图后设 skip:false 并给出紧扣画面具体内容的高质量反应。）' : '';
              const preferEffort = cfg.companionLightReasoning !== false ? 'low' : 'off';
              const tokenBudget = preferEffort === 'low' ? 1100 : 560;
              result = await callDshLlmOnce(spec, [
                { type: 'image', attachment: ref },
                { type: 'text', text: `${paceHint}${orderNote}\n${angleHint}${winHint}${memBlock}${antiRepeatBlock}${manualNote}\n请严格只输出一行合法 JSON。` },
              ], tokenBudget, companionSys, preferEffort);
              visionUsed = Boolean(spec.meta?.inputModalities?.includes('image'));
            } else {
              const kbBlock = formatKnowledgeBlock(selectRelevantKnowledge(`${topicHint} ${activeWinTitle}`, 5));
              const winHint = activeWinTitle ? `当前前台窗口：「${activeWinTitle}」。` : '';
              result = await callDshLlmOnce(spec, [
                { type: 'image', attachment: ref },
                { type: 'text', text: `现在是 ${nowStr}。${winHint}${topicHint}${kbBlock}\n你看了一眼用户此刻的电脑屏幕，用一句话自然地关心或俏皮吐槽一下用户屏幕上正在做的事。` },
              ], 512);
              visionUsed = Boolean(spec.meta?.inputModalities?.includes('image'));
              await sendEvent({ type: 'fisheye', durationMs: 2200, side: 'left' }, { force: true });
            }
          } catch (e) {
            visionError = e instanceof Error ? e.message : String(e);
          } finally {
            // Immediately remove temporary C/D-tier vision snapshot from DSH attachment store so movies never bloat disk!
            cleanupTempAttachment(att, tempRef);
          }
        } else if (!visionError) {
          visionError = !att ? 'attachments_service_unavailable' : 'no_screen_bytes';
        }
        if (!result) {
          if (mode === 'companion' && !manual) {
            companionErrorStreak += 1;
            saveChitchatDiag({ mode, manual, ok: false, visionUsed: false, visionError: visionError || 'vision_unavailable', streak: companionErrorStreak });
            if (companionErrorStreak >= 3) await tripCompanionBreaker(visionError || '视觉调用失败');
            return;
          }
          result = await callDshLlmOnce(lastModelSpec, [
            { type: 'text', text: `现在是 ${nowStr}。${topicHint}主动用一句可爱俏皮的话和用户搭个话、关心一下状态。` },
          ], 512);
        }
      } else {
        result = await callDshLlmOnce(lastModelSpec, [
          { type: 'text', text: `现在是 ${nowStr}。${topicHint}主动用一句可爱自然的话跟用户闲聊或关心一下。` },
        ], 512);
      }

      companionErrorStreak = 0;
      usage.chitchat.input += result.inputTokens;
      usage.chitchat.output += result.outputTokens;
      usage.chitchat.count += 1;
      usage.chitchat.todayCount += 1;
      saveUsage();
      pushTelemetry();

      // Strict JSON parser & hard rule validator for companion mode (NEVER speaks off-format or hollow cliché output!)
      const BANNED_META_RE = /(黑屏|黑场|全黑|四宫格|九宫格|拼图|第[一二三四1-4]格|格子|切镜|画面切换|截图|看不清|太糊了|你在看电影|你在看视频)/;
      const HOLLOW_CLICHE_RE = /^(?:哇|天哪|好家伙|哦豁|哎呀)?[，,！!\s]*(?:这波|这一幕|这个|真是|真的)?(?:太燃了|太强了|太震撼了|太精彩了|太有意思了|太绝了|好厉害|真厉害|长见识了|涨知识了|气氛(?:一下子|突然)?紧张起来了?|看来(?:接下来)?要有大动作了?|没想到(?:居然)?反转了?)[啊呀呢吧啦哦！!。]*$/;
      let seeNote = '';
      let genreUsed = null;
      let emotion = 'happy';
      let spoken = '';

      if (mode === 'companion') {
        let parsed = null;
        try {
          const stripped = result.raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
          const firstBrace = stripped.indexOf('{');
          const lastBrace = stripped.lastIndexOf('}');
          if (firstBrace >= 0 && lastBrace > firstBrace) {
            parsed = JSON.parse(stripped.slice(firstBrace, lastBrace + 1));
          }
        } catch {}

        if (!parsed || typeof parsed !== 'object') {
          saveChitchatDiag({
            mode, manual, ok: true, skipped: 'invalid_json_dropped',
            phase: triggerPhase, reason: triggerReason, layout: layoutUsed,
            provider: result.provider, model: result.model, effortUsed: result.effortUsed,
            rawDropped: result.raw.slice(0, 120),
          });
          return;
        }

        if (typeof parsed.genre === 'string' && COMPANION_GENRES[parsed.genre.trim()]) {
          genreUsed = parsed.genre.trim();
          if (cfg.companionGenre === 'auto') detectedCompanionGenre = genreUsed;
        } else {
          genreUsed = (cfg.companionGenre !== 'auto' && COMPANION_GENRES[cfg.companionGenre]) ? cfg.companionGenre : (detectedCompanionGenre || 'general');
        }

        if (cfg.enableAutoLearn && parsed.learn && typeof parsed.learn === 'object') {
          const l = parsed.learn;
          if (l.name && l.clues && !BANNED_META_RE.test(`${l.name} ${l.clues}`)) {
            const added = upsertKnowledgeEntry({
              kind: normalizeKbKind(l.kind),
              name: String(l.name),
              clues: String(l.clues),
              reaction: String(l.reaction || ''),
              enabled: true,
            }, true);
            if (added) pushTelemetry();
          }
        }

        seeNote = typeof parsed.plot === 'string' ? parsed.plot.trim().slice(0, 96) : '';
        const sayText = typeof parsed.say === 'string' ? parsed.say.replace(/[~～]/g, '').trim() : '';
        const allowedEmo = new Set(['happy', 'surprised', 'pout', 'thinking', ...EXPRESSIONS]);
        emotion = typeof parsed.emotion === 'string' && allowedEmo.has(parsed.emotion.trim()) ? parsed.emotion.trim() : 'thinking';

        const isSkip = Boolean(parsed.skip) || !sayText || /^\s*\[SKIP\]/i.test(sayText);
        const isUnclear = !seeNote || seeNote.length < 4 || /^UNCLEAR\b/i.test(seeNote) || /黑屏|黑场|全黑|空白|看不清/.test(seeNote);
        const isBanned = BANNED_META_RE.test(sayText) || BANNED_META_RE.test(seeNote);
        const isHollow = sayText.length <= 20 && HOLLOW_CLICHE_RE.test(sayText);

        // Anti-repetition guard: skip if >55% bigram overlap with either of last 2 spoken replies
        const bigrams = s => {
          const clean = s.replace(/[^\u4e00-\u9fa5a-z0-9]/gi, '');
          const set = new Set();
          for (let i = 0; i < clean.length - 1; i++) set.add(clean.slice(i, i + 2));
          return set;
        };
        let isRepetitive = false;
        if (!manual && sayText.length >= 4 && companionMemory.length > 0) {
          const curBg = bigrams(sayText);
          for (const prev of companionMemory.slice(-2)) {
            const prevSpoken = prev.split('我说:')[1] || prev;
            const pBg = bigrams(prevSpoken);
            if (curBg.size > 0 && pBg.size > 0) {
              let common = 0;
              for (const g of curBg) if (pBg.has(g)) common += 1;
              if (common / Math.min(curBg.size, pBg.size) >= 0.55) { isRepetitive = true; break; }
            }
          }
        }

        if (!manual && (isSkip || isUnclear || isBanned || isHollow || isRepetitive)) {
          saveChitchatDiag({
            mode, manual, ok: true,
            skipped: isUnclear ? 'visual_unclear' : (isBanned ? 'banned_meta_word' : (isHollow ? 'hollow_cliche_dropped' : (isRepetitive ? 'repetitive_reply' : 'model_quiet_skip'))),
            genre: genreUsed,
            phase: triggerPhase, reason: triggerReason, layout: layoutUsed,
            provider: result.provider, model: result.model, effortUsed: result.effortUsed,
            visionUsed, see: seeNote, rawFiltered: sayText.slice(0, 75),
            inputTokens: result.inputTokens, outputTokens: result.outputTokens,
          });
          return;
        }
        spoken = sayText.slice(0, 75);
      } else {
        const tag = /^\s*\[([a-z0-9_]+)\]\s*/i.exec(result.raw);
        emotion = tag ? tag[1] : 'happy';
        spoken = result.raw.slice(tag?.[0].length ?? 0).trim();
      }

      // Final non-interrupting check right before speaking!
      if (mode === 'companion' && !manual && await isPetCurrentlySpeaking()) {
        saveChitchatDiag({ mode, manual, ok: true, skipped: 'pet_speaking_guard', phase: triggerPhase });
        return;
      }

      if (!spoken) return;
      if (mode === 'companion') {
        const memLine = seeNote ? `${nowStr} [${genreUsed || 'general'}] 内容:${seeNote} / 我说:${spoken.slice(0, 56)}` : `${nowStr} ${spoken.slice(0, 60)}`;
        companionMemory.push(memLine);
        if (companionMemory.length > 10) companionMemory.shift();
        recentCompanionReplies.push(spoken);
        if (recentCompanionReplies.length > 4) recentCompanionReplies.shift();
      }
      saveChitchatDiag({
        mode,
        manual,
        ok: true,
        genre: genreUsed,
        phase: triggerPhase,
        reason: triggerReason,
        layout: layoutUsed,
        provider: result.provider,
        model: result.model,
        effortUsed: result.effortUsed,
        visionUsed,
        visionError,
        see: seeNote,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        emotion,
        reply: spoken,
      });
      await sendEvent({
        type: 'say',
        text: spoken,
        emotion,
        speak: true,
        ...(mode === 'companion' && triggerPhase === 'burst' ? { fast: true } : {}),
        ...(mode === 'companion' && cfg.companionHideBubble ? { hideBubble: true } : {}),
      }, { force: true, timeoutMs: 3500 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (mode === 'companion' && !manual) companionErrorStreak += 1;
      saveChitchatDiag({ mode, manual, ok: false, phase: triggerPhase, visionUsed, visionError, error: msg, streak: companionErrorStreak });
      if (mode === 'companion' && !manual && companionErrorStreak >= 3) {
        await tripCompanionBreaker(msg);
      } else if (manual) {
        await sendEvent({ type: 'say', text: `主动闲聊试跑失败：${msg.slice(0, 60)}`, emotion: 'expr_12_awkward', speak: false }, { force: true });
      }
    } finally {
      chitchatBusy = false;
      if (mode === 'companion') void notifyCompanionDone();
      scheduleNextTick();
    }
  }

  const chitchatTimer = setInterval(() => {
    // Companion mode is adaptively driven by DesktopPet's local scene-cut watcher (zero blind polling!);
    // timer handles A/B/C periodic chitchat modes cleanly.
    if (cfg.chitchatMode !== 'off' && cfg.chitchatMode !== 'companion' && Date.now() >= nextChitchatAt) {
      void runAutonomousChitchat(cfg.chitchatMode, false);
    }
  }, 5_000);

  // --- Track Subagents & Stream Buffers ---
  const subagentSessionIds = new Set();
  ctx.on('agent/created', ({ agent }) => {
    try {
      const isSub = Boolean(agent?.parentId || agent?.parentAgentId || agent?.delegation || agent?.role === 'subagent');
      const sid = agent?.session?.id;
      if (isSub && sid) subagentSessionIds.add(sid);
    } catch {}
  });
  ctx.on('agent/disposed', ({ agent }) => {
    const sid = agent?.session?.id;
    if (sid) subagentSessionIds.delete(sid);
  });
  const isIgnoredSession = sid => ignoreSubagents && sid && subagentSessionIds.has(sid);

  const streamBuffers = new Map();
  function getBuf(sid) {
    let b = streamBuffers.get(sid);
    if (!b) { b = { reasoning: '', assistant: '', lastFlush: 0 }; streamBuffers.set(sid, b); }
    return b;
  }
  function flushAffect(sid, kind, force = false) {
    if (!cfg.enableAffect) return;
    const b = streamBuffers.get(sid);
    if (!b) return;
    const text = b[kind].trim();
    if (!text) return;
    const now = Date.now();
    const minLen = kind === 'reasoning' ? 28 : 40;
    const hasPunct = /[。！？!?\n]/.test(text);
    if (!force && text.length < minLen && !(hasPunct && text.length >= 6)) return;
    if (!force && now - b.lastFlush < 750) return;
    b[kind] = '';
    b.lastFlush = now;
    void sendEvent({ type: 'affect', source: kind, text: text.slice(0, 600) });
  }

  // 1. Live streaming reasoning-delta & text-delta listener
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    const sid = agent?.session?.id;
    if (isIgnoredSession(sid) || !frame || typeof frame !== 'object') return;
    if (frame.type === 'start') {
      streamBuffers.set(sid, { reasoning: '', assistant: '', lastFlush: 0 });
      return;
    }
    if (frame.type === 'end') {
      flushAffect(sid, 'reasoning', true);
      flushAffect(sid, 'assistant', true);
      streamBuffers.delete(sid);
      return;
    }
    if (frame.type !== 'chunk' || !frame.chunk) return;
    const chunk = frame.chunk;
    if (chunk.type === 'reasoning-delta' && typeof chunk.text === 'string') {
      const b = getBuf(sid);
      b.reasoning += chunk.text;
      if (b.reasoning.length > 500) b.reasoning = b.reasoning.slice(-500);
      flushAffect(sid, 'reasoning', false);
    } else if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
      const b = getBuf(sid);
      b.assistant += chunk.text;
      if (b.assistant.length > 500) b.assistant = b.assistant.slice(-500);
      flushAffect(sid, 'assistant', false);
    }
  });

  // 2. Inject "Force Spoken Pet Reply" developer guideline when enabled!
  ctx.on('agent/pre-step', async ({ agent, messages }, next) => {
    const decision = await next();
    if (!cfg.forcePetVoiceReply || !cfg.allowSay || !wsConnected) return decision;
    if (decision?.kind === 'reject' || isIgnoredSession(agent?.session?.id)) return decision;
    const list = Array.isArray(decision?.messages) ? decision.messages : [];
    const already = list.some(m => extractText(m?.content).includes(FORCE_VOICE_TAG))
      || (Array.isArray(messages) && messages.some(m => extractText(m?.content).includes(FORCE_VOICE_TAG)));
    if (already) return decision;
    const devMsg = {
      id: randomUUID(),
      role: 'developer',
      createdAt: Date.now(),
      content: [{
        type: 'text',
        text: `${FORCE_VOICE_TAG} 用户已开启「强制通过桌宠口语交流」。完成本轮回复或关键进展时，请务必调用 pet_say 工具，把核心结论转成极其自然、简短、口语化的中文（1到2句、严格不超过45字，不念代码、路径和符号）用语音告诉用户，并配一个贴合的 emotion。`,
      }],
    };
    return { ...decision, messages: [...list, devMsg] };
  });

  // 3. Durable session lifecycle + Real Separated Token Accounting + Optional Zero-Token Full-Reply Forwarding!
  const turnSpokeViaPetTool = new Set();
  const turnLatestText = new Map();
  function formatFullReplyForPet(raw) {
    return String(raw || '')
      .replace(/```[\s\S]*?```/g, '\n（代码部分请看屏幕）\n')
      .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/[*_`~]/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
      .slice(0, 3800);
  }
  ctx.on('session/event', (session, event) => {
    const sid = session?.id;
    if (isIgnoredSession(sid) || !event || typeof event !== 'object') return;

    switch (event.type) {
      case 'session/title': {
        const title = event.data?.title || event.data?.text;
        if (typeof title === 'string' && title.trim()) lastSessionTitle = title.trim();
        break;
      }
      case 'model/selection': {
        if (event.data?.provider && event.data?.model) {
          lastModelSpec = { provider: String(event.data.provider), model: String(event.data.model) };
        }
        break;
      }
      case 'user/message': {
        lastActivityAt = Date.now();
        if (!cfg.enableAffect) break;
        const text = extractText(event.data?.content ?? event.data);
        if (text) void sendEvent({ type: 'affect', source: 'user', text: text.slice(0, 800) });
        break;
      }
      case 'turn/start': {
        lastActivityAt = Date.now();
        if (sid) {
          turnSpokeViaPetTool.delete(sid);
          turnLatestText.delete(sid);
        }
        if (cfg.enableAutoState) void sendEvent({ type: 'state', state: 'thinking' });
        break;
      }
      case 'assistant/message': {
        const u = event.data?.usage;
        const blocks = Array.isArray(event.data?.message?.content) ? event.data.message.content : [];
        const toolBlocks = blocks.filter(b => b?.type === 'tool-call');
        const petBlocks = toolBlocks.filter(b => String(b?.name || '').startsWith('pet_'));
        const textBlocks = blocks.filter(b => b?.type === 'text' && typeof b.text === 'string' && b.text.trim());
        if (sid && textBlocks.length > 0) {
          turnLatestText.set(sid, textBlocks.map(b => b.text.trim()).join('\n\n'));
        }
        const src = event.data?.message?.source;
        if (src?.provider && src?.model) lastModelSpec = { provider: String(src.provider), model: String(src.model) };
        if (u) {
          const inTok = Number(u.inputTokens ?? u.promptTokens ?? 0) || 0;
          const outTok = Number(u.outputTokens ?? u.completionTokens ?? 0) || 0;
          const cacheTok = Number(u.cacheReadTokens ?? u.cachedInputTokens ?? 0) || 0;
          if (petBlocks.length > 0 && petBlocks.length === toolBlocks.length && !blocks.some(b => b?.type === 'text' && String(b.text || '').trim().length > 40)) {
            // Pure pet-only extra step -> 100% charged to petTools ledger!
            usage.petTools.input += inTok;
            usage.petTools.output += outTok;
            usage.petTools.cache += cacheTok;
          } else if (petBlocks.length > 0) {
            // Mixed business + pet call -> split estimated pet tool call portion cleanly
            const petOutEst = Math.min(outTok, petBlocks.length * 55);
            const petInEst = Math.min(inTok, petBlocks.length * 80);
            usage.petTools.input += petInEst;
            usage.petTools.output += petOutEst;
            usage.normal.input += Math.max(0, inTok - petInEst);
            usage.normal.output += Math.max(0, outTok - petOutEst);
            usage.normal.cache += cacheTok;
            usage.normal.steps += 1;
          } else {
            usage.normal.input += inTok;
            usage.normal.output += outTok;
            usage.normal.cache += cacheTok;
            usage.normal.steps += 1;
          }
          saveUsage();
          pushTelemetry();
        }
        break;
      }
      case 'tool/call': {
        const toolName = String(event.data?.name || '');
        if (toolName === 'pet_say' && sid) turnSpokeViaPetTool.add(sid);
        if (toolName.startsWith('pet_')) {
          usage.petTools.calls += 1;
          usage.petTools.byTool[toolName] = (usage.petTools.byTool[toolName] || 0) + 1;
          saveUsage();
          pushTelemetry();
        } else if (cfg.enableAutoState) {
          void sendEvent({ type: 'state', state: 'coding' });
        }
        break;
      }
      case 'tool/result': {
        const hasErr = Boolean(event.data?.error || event.data?.message?.isError);
        if (hasErr) {
          if (cfg.enableAutoState) void sendEvent({ type: 'state', state: 'error' });
          if (cfg.enableAffect) {
            const errMsg = event.data?.error?.reason || event.data?.error?.name || extractText(event.data?.message?.content) || '工具执行报错';
            void sendEvent({ type: 'affect', source: 'reasoning', text: String(errMsg).slice(0, 400) });
          }
        }
        break;
      }
      case 'turn/end': {
        lastActivityAt = Date.now();
        flushAffect(sid, 'reasoning', true);
        flushAffect(sid, 'assistant', true);
        const kind = event.data?.reason?.kind || event.data?.reason;
        if (cfg.fullPetReply && wsConnected && sid && !turnSpokeViaPetTool.has(sid) && kind !== 'error' && kind !== 'failed' && kind !== 'canceled' && kind !== 'aborted') {
          const fullText = formatFullReplyForPet(turnLatestText.get(sid) || '');
          if (fullText) {
            void sendEvent({ type: 'say', text: fullText, speak: true }, { force: true, timeoutMs: 4000 });
          }
        }
        if (sid) {
          turnSpokeViaPetTool.delete(sid);
          turnLatestText.delete(sid);
        }
        if (cfg.enableAutoState) {
          if (kind === 'error' || kind === 'failed') void sendEvent({ type: 'state', state: 'error' });
          else if (kind === 'canceled' || kind === 'aborted') void sendEvent({ type: 'state', state: 'idle' });
          else void sendEvent({ type: 'state', state: 'success' });
        }
        // Refresh balance gently after turn completes
        void refreshBalance(true);
        break;
      }
      default:
        break;
    }
  });

  // 4. Register Native AI Tools with Live Per-Feature Switches (when() omits disabled tools from LLM schema -> 0 schema tokens!)
  const registeredToolNames = [];
  if (ctx.tools) {
    const register = (def, whenFn) => {
      registeredToolNames.push(def.name);
      return ctx.tools.register({
        ...def,
        output: {
          schema: TEXT_OUTPUT_SCHEMA,
          render: (_args, value) => [{ type: 'text', text: value.text }],
        },
        isConcurrencySafe: () => true,
        timeoutMs: 8000,
      }, { when: whenFn });
    };

    register({
      name: 'pet_say',
      description: '让桌面 DeepSeek 娘弹出气泡并语音开口说话。请保持简短口语（1-2句，≤45字，不念代码）。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string', description: '简短口语台词（建议 ≤45 字）。' },
          emotion: { type: 'string', description: '可选表情名，如 happy、pout、expr_04_star_eyes、expr_03_cat_smug。' },
          speak: { type: 'boolean', description: '是否出声朗读（默认 true）。' },
        },
        required: ['text'],
      },
      async execute(args) {
        if (!cfg.allowSay) return { text: '用户已关闭桌宠语音播报功能。' };
        const payload = {
          type: 'say',
          text: String(args.text || '').trim().slice(0, 4000),
          ...(args.emotion ? { emotion: String(args.emotion) } : {}),
          speak: args.speak !== false,
        };
        const res = await sendEvent(payload, { force: true, timeoutMs: 4000 });
        return { text: res.ok ? `桌宠已播报：「${payload.text.slice(0, 60)}」` : `桌宠未响应：${res.error}` };
      },
    }, () => cfg.allowSay);

    register({
      name: 'pet_emote',
      description: '切换桌面 DeepSeek 娘的颜艺表情。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', enum: EXPRESSIONS, description: '表情名。' },
          weight: { type: 'number', description: '权重 0-1，默认 0.95。' },
          durationMs: { type: 'integer', description: '持续毫秒数，默认 3600。' },
        },
        required: ['name'],
      },
      async execute(args) {
        if (!cfg.allowEmote) return { text: '用户已关闭桌宠颜艺切换功能。' };
        const payload = {
          type: 'expression',
          name: String(args.name),
          weight: typeof args.weight === 'number' ? Math.max(0, Math.min(1, args.weight)) : 0.95,
          durationMs: Number.isInteger(args.durationMs) ? args.durationMs : 3600,
        };
        const res = await sendEvent(payload, { force: true });
        return { text: res.ok ? `桌宠已切换表情：${payload.name}` : `桌宠未响应：${res.error}` };
      },
    }, () => cfg.allowEmote);

    register({
      name: 'pet_react',
      description: '让桌面 DeepSeek 娘表演内置动捕舞蹈或互动动作。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          clip: { type: 'string', enum: REACTIONS, description: '动作或舞蹈名（如 bandai-dance-idol、mv-spin-dance、cheer、blush）。' },
        },
        required: ['clip'],
      },
      async execute(args) {
        if (!cfg.allowReact) return { text: '用户已关闭桌宠动作/舞蹈功能。' };
        const res = await sendEvent({ type: 'reaction', clip: String(args.clip) }, { force: true });
        return { text: res.ok ? `桌宠开始表演动作：${args.clip}` : `桌宠未响应：${res.error}` };
      },
    }, () => cfg.allowReact);

    register({
      name: 'pet_fisheye',
      description: '触发桌面 DeepSeek 娘的贴脸圆形鱼眼特写盯屏效果。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          durationMs: { type: 'integer', description: '停留毫秒数，默认 2600。' },
          side: { type: 'string', enum: ['left', 'right'], description: '凑近方向。' },
        },
      },
      async execute(args) {
        if (!cfg.allowFisheye) return { text: '用户已关闭桌宠鱼眼特写功能。' };
        const payload = {
          type: 'fisheye',
          ...(Number.isInteger(args.durationMs) ? { durationMs: args.durationMs } : { durationMs: 2600 }),
          ...(args.side === 'left' || args.side === 'right' ? { side: args.side } : {}),
        };
        const res = await sendEvent(payload, { force: true });
        return { text: res.ok ? '桌宠已触发贴脸鱼眼特写' : `桌宠未响应：${res.error}` };
      },
    }, () => cfg.allowFisheye);

    // Route 1: On-demand passive vision tool (Sense Now style, zero background tokens!)
    registeredToolNames.push('pet_look_screen');
    ctx.tools.register({
      name: 'pet_look_screen',
      description: '按需截取用户当前主屏幕画面并返回图片给模型查看（适合查看报错界面、当前网页、电影画面或 UI 布局）。仅在用户需要你「看看屏幕」或排查视觉问题时调用。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          fisheye: { type: 'boolean', description: '看屏时是否让桌宠配合做一个贴脸鱼眼动作，默认 false。' },
        },
      },
      output: {
        schema: LOOK_SCREEN_OUTPUT_SCHEMA,
        render: (_args, value) => {
          const blocks = [{ type: 'text', text: value.text }];
          if (value.attachment) blocks.push({ type: 'image', attachment: value.attachment });
          return blocks;
        },
      },
      isConcurrencySafe: () => true,
      timeoutMs: 10000,
      async execute(args) {
        if (!cfg.allowLookScreen) return { text: '用户已关闭按需看屏功能（pet_look_screen）。' };
        const att = attSvc ?? (typeof ctx.get === 'function' ? ctx.get('attachments') : ctx.attachments);
        if (!att || typeof att.saveImages !== 'function') {
          return { text: 'DSH 附件存储服务暂不可用，无法返回屏幕截图。' };
        }
        try {
          const { jpgBytes } = await captureScreenAttachment();
          const [ref] = await att.saveImages([{ mediaType: 'image/jpeg', data: jpgBytes }]);
          if (args?.fisheye && cfg.allowFisheye) {
            void sendEvent({ type: 'fisheye', durationMs: 2000, side: 'left' }, { force: true });
          } else {
            void sendEvent({ type: 'expression', name: 'expr_09_thinking', weight: 0.9, durationMs: 2800 }, { force: true });
          }
          return {
            text: `已截取用户当前主屏幕画面（${ref.width ?? 960}x${ref.height ?? 540}），请直接结合图片回答用户。`,
            attachment: ref,
          };
        } catch (err) {
          return { text: `截取屏幕失败：${err instanceof Error ? err.message : String(err)}` };
        }
      },
    }, { when: () => cfg.allowLookScreen });
  }

  ctx.on('dispose', () => {
    disposed = true;
    clearInterval(reconnectTimer);
    clearInterval(balanceTimer);
    clearInterval(chitchatTimer);
    try { socket?.close(); } catch {}
  });
}
