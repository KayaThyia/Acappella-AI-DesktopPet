import type { State, View, Settings } from '../providers/types'

export interface DshBalanceInfo {
  status: 'ready' | 'signed-out' | 'failed' | 'unknown'
  currency: string
  total: number | null
  normal: number | null
  bonus: number | null
  updatedAt?: string
}

export interface DshUsageStats {
  date: string
  normal: { input: number; output: number; cache: number; steps: number }
  petTools: { input: number; output: number; cache: number; calls: number; byTool: Record<string, number> }
  chitchat: { input: number; output: number; count: number; todayCount: number }
}

export interface KnowledgeEntry {
  id: string
  kind: 'character' | 'meme' | 'context'
  name: string
  clues: string
  reaction: string
  source: 'manual' | 'auto'
  enabled: boolean
  pinned?: boolean
  hits?: number
  updatedAt?: string
}

export interface DshPluginConfig {
  allowSay: boolean
  allowEmote: boolean
  allowReact: boolean
  allowFisheye: boolean
  allowLookScreen: boolean
  enableAffect: boolean
  enableAutoState: boolean
  forcePetVoiceReply: boolean
  fullPetReply?: boolean
  greetWithTts: boolean
  lowBalanceThreshold: number
  chitchatMode: 'off' | 'local' | 'text' | 'vision' | 'companion'
  chitchatIntervalMin: number
  chitchatDailyLimit: number
  companionIntervalSec: number
  companionSteadySec: number
  companionMaxMinutes: number
  companionHideBubble: boolean
  companionLightReasoning?: boolean
  companionGenre?: 'auto' | 'history' | 'war' | 'tech' | 'shonen' | 'comedy' | 'suspense' | 'drama' | 'game' | 'music' | 'general'
  enableAutoLearn?: boolean
}

export interface DshTelemetry {
  connected: boolean
  balance?: DshBalanceInfo | null
  usage?: DshUsageStats
  config?: DshPluginConfig
  knowledge?: KnowledgeEntry[]
}

export type PetEvent =
  | {type:'state';state:State} | {type:'expression';name:string;weight?:number;durationMs?:number}
  | {type:'say';text:string;emotion?:string;speak?:boolean;hideBubble?:boolean;fast?:boolean} | {type:'fisheye';durationMs?:number;side?:'left'|'right'}
  | {type:'motion';file:string}
  | {type:'reaction';clip:ReactionClip}
  | {type:'affect';text:string;source?:'user'|'reasoning'|'assistant'}
  | ({type:'telemetry'} & DshTelemetry)
export type IdlePose = 'idle-maid' | 'idle-loop' | 'mv-idle-akimbo' | 'idle-sway' | 'idle-sitting'
export type ReactionClip =
  | 'mv-spin-dance'
  | 'bandai-dance'
  | 'bandai-dance-idol'
  | 'bandai-dance-stage'
  | 'bandai-dance-gentle'
  | 'relax'
  | 'bandai-bow-feminine'
  | 'bandai-bye-feminine'
  | 'bandai-guide-feminine'
  | 'bandai-wave-both'
  | 'bandai-raise-hands'
  | 'blush'
  | 'sleepy'
  | 'cheer'
  | 'look-around'
  | 'thinking'
  | 'clapping'
  | 'jump'
  | 'goodbye'
export type WalkStyle = 'feminine' | 'happy' | 'childish' | 'shy' | 'behind-back'
export interface RoamBounds {
  minX: number; maxX: number; minY: number; floorY: number
  x: number; y: number; width: number; height: number; scale: number
}
export type MenuAction =
  | {type:'notice';text:string} | {type:'view';mode:View} | {type:'motion';file:string} | {type:'character';id:string}
  | {type:'pose';pose:IdlePose} | {type:'reaction';clip:ReactionClip} | {type:'expression';name:string}
  | {type:'walk-now';style?:WalkStyle}
  | {type:'scale';delta:number|'reset'}
  | {type:'toggle-pause';paused?:boolean}
  | {type:'fisheye'|'screen'|'settings'|'quick-input'|'library-changed'|'toggle-roam'|'stop-motion'|'stop-speech'|'reset-position'}
export interface Manifest {
  [key:string]:unknown
  model:string; name:string; emotionMap?:Record<string,string>; mmdMorphMap?:Record<string,string>
}
export interface CharacterPack { id:string; name:string; url:string; model:string; manifest:Manifest }
export interface ProviderRequest {
  provider:'llm'|'tts'|'asr'; url:string; headers:Record<string,string>; body?:string
  form?:{fields:Record<string,string>;file:{field:string;name:string;type:string;data:ArrayBuffer}}
}
interface PetDesktop {
  listCharacters():Promise<CharacterPack[]>
  listMotions():Promise<string[]>
  readMotion(file:string):Promise<ArrayBuffer>
  importMotions():Promise<string[]>
  loadSettings():Promise<Partial<Settings>>
  saveSettings(settings:Settings):Promise<void>
  captureScreen():Promise<string>
  providerRequest(request:ProviderRequest):Promise<{status:number;contentType:string;data:ArrayBuffer}>
  sendBridgeCommand?(command:Record<string,unknown>):Promise<{ok:boolean;sent:number}>
  setCompanionWatcher?(cfg:{enabled:boolean;burstIntervalSec?:number;steadyIntervalSec?:number}):void
  replyStoryboard?(id:number,dataUrl:string|null):void
  setIgnoreMouseEvents(ignore:boolean):void
  dragStart():void; dragMove():void; dragEnd():void; openMenu():void
  getBounds():Promise<RoamBounds>
  moveWindow(x:number,y:number):void
  scaleWindow(delta:number|'reset'):Promise<RoamBounds>
  onEvent(callback:(e:PetEvent)=>void):()=>void
  onAction(callback:(e:MenuAction)=>void):()=>void
  onCursor?(callback:(pt:{x:number;y:number;screen?:boolean})=>void):()=>void
  onComposeStoryboard?(callback:(req:{id:number;frames:string[];layout:'1x1'|'1x2'|'2x2'})=>void):()=>void
  reportStatus(status:{state:State;character:string;ready:boolean;speaking?:boolean}):void
}
declare global {interface Window { petDesktop?: PetDesktop }}
export const desktop = window.petDesktop
export class AgentBridge {
  constructor(private handle:(event:PetEvent)=>void|Promise<void>,private onError:(error:unknown)=>void){}
  dispatch(event:PetEvent) { Promise.resolve().then(()=>this.handle(event)).catch(this.onError) }
  connect() { return desktop?.onEvent(event=>this.dispatch(event)) }
}

