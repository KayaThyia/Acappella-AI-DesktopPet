export class Bubble {
  private timer?:number
  constructor(private element:HTMLElement){}
  show(text:string,ms=5200){
    clearTimeout(this.timer)
    this.element.hidden=false
    this.element.textContent=text
    this.element.classList.remove('fade')
    this.element.scrollTop=0
    if(ms>0)this.timer=window.setTimeout(()=>this.hide(),ms)
  }
  hide(){
    clearTimeout(this.timer)
    this.element.classList.add('fade')
    this.timer=window.setTimeout(()=>{this.element.hidden=true},230)
  }
}
