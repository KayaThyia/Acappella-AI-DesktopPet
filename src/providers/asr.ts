import { post } from './http'
import type { AsrConfig, AsrProvider } from './types'
interface Recognition {
  lang:string;interimResults:boolean;continuous:boolean
  onresult:((event:{results:ArrayLike<ArrayLike<{transcript:string}>>})=>void)|null
  onerror:((event:{error:string})=>void)|null;onend:(()=>void)|null
  start():void;stop():void;abort():void
}
export class SpeechInput implements AsrProvider {
  private stop?:()=>void
  constructor(private config:AsrConfig){}
  finish(){this.stop?.()}
  async listen(signal:AbortSignal) {
    signal.throwIfAborted()
    return this.config.mode==='whisper'?this.whisper(signal):this.system(signal)
  }
  private system(signal:AbortSignal){
    type ApiWindow=Window & {SpeechRecognition?:new()=>Recognition;webkitSpeechRecognition?:new()=>Recognition}
    const api=window as ApiWindow
    const Constructor=api.SpeechRecognition??api.webkitSpeechRecognition
    if(!Constructor)throw Error('当前系统未提供语音识别，可在设置中选择 Whisper HTTP')
    return new Promise<string>((resolve,reject)=>{
      const recognition=new Constructor()
      recognition.lang=this.config.language==='zh'?'zh-CN':this.config.language
      recognition.interimResults=false
      recognition.continuous=false
      let transcript=''
      const abort=()=>{recognition.abort();reject(signal.reason)}
      this.stop=()=>recognition.stop()
      recognition.onresult=e=>{transcript=Array.from(e.results).map(r=>r[0].transcript).join('')}
      recognition.onerror=e=>reject(Error('系统识别：'+e.error))
      recognition.onend=()=>{signal.removeEventListener('abort',abort);this.stop=undefined;resolve(transcript)}
      signal.addEventListener('abort',abort,{once:true})
      recognition.start()
    })
  }
  private async whisper(signal:AbortSignal){
    const stream=await navigator.mediaDevices.getUserMedia({audio:true})
    try{
      signal.throwIfAborted()
      const preferred=['audio/webm;codecs=opus','audio/webm','audio/mp4'].find(m=>MediaRecorder.isTypeSupported(m))
      const rec=new MediaRecorder(stream,preferred?{mimeType:preferred}:undefined)
      const chunks:Blob[]=[]
      const stop=()=>{if(rec.state!=='inactive')rec.stop()}
      const clip=await new Promise<Blob>((resolve,reject)=>{
        const timer=setTimeout(stop,30000)
        signal.addEventListener('abort',stop,{once:true})
        this.stop=stop
        rec.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)}
        rec.onerror=()=>{clearTimeout(timer);signal.removeEventListener('abort',stop);reject(Error('录音失败'))}
        rec.onstop=()=>{clearTimeout(timer);signal.removeEventListener('abort',stop);resolve(new Blob(chunks,{type:rec.mimeType}))}
        rec.start()
      })
      signal.throwIfAborted()
      stream.getTracks().forEach(track=>track.stop())
      const form=new FormData()
      form.set('model',this.config.model)
      form.set('language',this.config.language)
      form.set('file',clip,'speech.'+(clip.type.includes('mp4')?'m4a':'webm'))
      const result=await (await post('asr',this.config,form,signal)).json()
      if(typeof result.text!=='string')throw Error('识别端点没有返回 text 字段')
      return result.text.trim()
    }finally{this.stop=undefined;stream.getTracks().forEach(track=>track.stop())}
  }
}
