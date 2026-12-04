import type { VRMExpressionManager } from '@pixiv/three-vrm'

const vowels=['aa','ih','ou','ee','oh'] as const
export class LipSync {
  private context?:AudioContext
  private analyser?:AnalyserNode
  private bins=new Uint8Array(256)
  private wave=new Float32Array(512)
  private weights=[0,0,0,0,0]
  private source?:AudioBufferSourceNode
  private idleSuspendTimer?: ReturnType<typeof setTimeout>
  systemSpeaking=false

  private clearIdleSuspend() {
    if (this.idleSuspendTimer !== undefined) {
      clearTimeout(this.idleSuspendTimer)
      this.idleSuspendTimer = undefined
    }
  }

  private scheduleIdleSuspend() {
    this.clearIdleSuspend()
    // Automatically suspend WebAudio thread after 15s of silence so it never spins at 48kHz while idle!
    this.idleSuspendTimer = setTimeout(() => {
      this.idleSuspendTimer = undefined
      if (!this.source && this.context && this.context.state === 'running') {
        void this.context.suspend().catch(() => {})
      }
    }, 15_000)
  }

  async unlock(){
    this.clearIdleSuspend()
    this.context??=new AudioContext()
    if(this.context.state==='suspended') await this.context.resume()
    return this.context
  }
  async play(data:ArrayBuffer,signal:AbortSignal) {
    const ctx=await this.unlock()
    const buffer=await ctx.decodeAudioData(data)
    signal.throwIfAborted()
    const source=ctx.createBufferSource()
    const analyser=ctx.createAnalyser()
    analyser.fftSize=512
    source.buffer=buffer
    source.connect(analyser).connect(ctx.destination)
    this.analyser=analyser
    this.source=source
    await new Promise<void>((resolve,reject)=>{
      const cancel=()=>{try{source.stop()}catch{}}
      source.onended=()=>{
        source.disconnect();analyser.disconnect();signal.removeEventListener('abort',cancel)
        if(this.source===source){
          this.source=undefined
          this.analyser=undefined
          this.scheduleIdleSuspend()
        }
        signal.aborted?reject(signal.reason):resolve()
      }
      signal.addEventListener('abort',cancel,{once:true})
      source.start()
    })
  }
  update(dt:number,manager?:VRMExpressionManager|null){
    if(!manager)return
    let targets=[0,0,0,0,0]
    if(this.analyser && this.context){
      this.analyser.getFloatTimeDomainData(this.wave)
      this.analyser.getByteFrequencyData(this.bins)
      const rms=Math.sqrt(this.wave.reduce((sum,v)=>sum+v*v,0)/this.wave.length)
      const gain=Math.min(1,Math.max(0,(rms-0.009)*7))
      const band=(hz1:number,hz2:number)=>{
        const scale=this.analyser!.fftSize/this.context!.sampleRate
        const lo=Math.max(1,Math.round(hz1*scale)),hi=Math.min(this.bins.length-1,Math.max(lo+1,Math.round(hz2*scale)))
        let sum=0
        for(let i=lo;i<=hi;i++)sum+=this.bins[i]/255
        return sum/(hi-lo+1)
      }
      const low=band(200,520),mid=band(520,1050),high=band(1500,3200)
      targets=[mid*1.4,high*high,low*(1-high),high*mid,low*(1-mid)]
      const total=targets.reduce((a,b)=>a+b,0)||1
      targets=targets.map(v=>gain*v/total)
    }else if(this.systemSpeaking) targets[0]=0.12+0.18*(1+Math.sin(performance.now()*0.023))
    for(let i=0;i<vowels.length;i++){
      if(targets[i]===0 && this.weights[i]===0)continue
      this.weights[i]+=(targets[i]-this.weights[i])*(1-Math.exp(-Math.min(dt,.15)*22))
      if(this.weights[i]<0.002)this.weights[i]=0
      manager.setValue(vowels[i],this.weights[i])
    }
  }
}
