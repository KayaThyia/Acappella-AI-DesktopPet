import { post } from './http'
import { localUsage } from './usage'
import type { Credentials, Emotion, LlmProvider, Turn } from './types'
export function parseReply(content:string) {
  const tag=/^\s*\[(happy|pout|thinking|surprised)\]\s*/i.exec(content)
  return {text:content.slice(tag?.[0].length ?? 0).trim(),emotion:tag?.[1].toLowerCase() as Emotion|undefined}
}
export class CompatibleLLM implements LlmProvider {
  constructor(private config:Credentials, private character:string){}
  async reply(text:string,history:Turn[],image?:string,signal?:AbortSignal) {
    const content=image ? [{type:'text',text},{type:'image_url',image_url:{url:image}}] : text
    const messages=[{role:'system',content:'你是桌面伙伴「'+this.character+'」。用用户的语言简短回答。可在开头使用 [happy] [pout] [thinking] [surprised] 表达心情。'},...history.slice(-12),{role:'user',content}]
    const response=await post('llm',this.config,{model:this.config.model,messages,stream:false},signal)
    const result=await response.json()
    const answer=result?.choices?.[0]?.message?.content
    if(typeof answer!=='string' || !answer.trim()) throw Error('模型返回了空回复')
    const u = result?.usage
    const estIn = Math.ceil(text.length * 1.5) + (image ? 1100 : 80)
    const estOut = Math.ceil(answer.length * 1.5)
    localUsage.recordLocalLlm(Number(u?.prompt_tokens) || estIn, Number(u?.completion_tokens) || estOut)
    return parseReply(answer)
  }
}
