import { desktop, type ProviderRequest } from '../bridge/AgentBridge'
import type { Credentials } from './types'

export async function post(provider:ProviderRequest['provider'], config:Credentials, payload:object | FormData, signal?:AbortSignal, extraHeaders?:Record<string,string>) {
  const url=new URL(config.endpoint)
  if(!['https:','http:'].includes(url.protocol) || url.username || url.password) throw Error('服务地址需要使用 HTTP 或 HTTPS')
  const headers:Record<string,string>={...(extraHeaders ?? {})}
  if(config.key) headers.Authorization='Bearer '+config.key
  const req:ProviderRequest={provider,url:url.href,headers}
  let body:BodyInit
  if(payload instanceof FormData){
    body=payload
    const file=payload.get('file')
    if(!(file instanceof File)) throw Error('缺少录音文件')
    req.form={fields:Object.fromEntries([...payload.entries()].filter((pair):pair is [string,string]=>typeof pair[1]==='string')),file:{field:'file',name:file.name,type:file.type,data:await file.arrayBuffer()}}
  }else{
    headers['Content-Type']='application/json'
    body=req.body=JSON.stringify(payload)
  }
  const lifetime=AbortSignal.timeout(90000)
  const active=signal ? AbortSignal.any([signal,lifetime]) : lifetime
  active.throwIfAborted()
  let response:Response
  if(desktop){
    const result=await desktop.providerRequest(req)
    active.throwIfAborted()
    response=new Response(result.data,{status:result.status,headers:{'Content-Type':result.contentType}})
  }else response=await fetch(url,{method:'POST',headers,body,signal:active,redirect:'error',credentials:'omit'})
  if(!response.ok){
    const hints:Record<number,string>={
      401:'API Key 无效或未填写（HTTP 401），请核对密钥',
      402:'账户余额不足（HTTP 402），请先充值或更换密钥',
      403:'无权访问该接口或模型（HTTP 403）',
      404:'接口地址或模型名称不存在（HTTP 404），请检查模型名',
      429:'请求过于频繁或额度已满（HTTP 429），请稍后再试',
    }
    throw Error(hints[response.status] ?? ('服务返回 HTTP '+response.status+'，请检查接口地址、模型名称及 API Key'))
  }
  return response
}
