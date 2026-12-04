import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import WebSocket from 'ws'

const port=Number(process.env.PET_BRIDGE_PORT || 19820)
if(!Number.isInteger(port) || port<1 || port>65535)throw Error('PET_BRIDGE_PORT 无效')
const address='127.0.0.1:'+port
async function request(route,options={}){
  const res=await fetch('http://'+address+'/api/'+route,{...options,signal:AbortSignal.timeout(5000)})
  const json=await res.json()
  assert.equal(res.status,200,JSON.stringify(json))
  return json
}
const stateEvent=state=>JSON.stringify({type:'state',state})
async function post(state){
  const result=await request('event',{method:'POST',headers:{'Content-Type':'application/json'},body:stateEvent(state)})
  assert.equal(result.ok,true)
}
async function observed(state){
  for(let i=0;i<50;i++){
    const status=await request('health')
    if(status.ready && status.state===state)return status
    await delay(100)
  }
  throw Error('渲染器没有报告 '+state)
}
const initial=await request('health').catch(e=>{throw Error('请先启动桌宠并启用本地 Bridge。'+e.message)})
assert.ok(initial.ready && initial.character,'角色尚未就绪')
let socket
try{
  await post('thinking')
  console.log('HTTP 200',await observed('thinking'))
  socket=new WebSocket('ws://'+address+'/api/event',{handshakeTimeout:5000})
  const ack=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('WebSocket 没有回复')),5000)
    socket.once('error',error=>{clearTimeout(timer);reject(error)})
    socket.once('message',message=>{clearTimeout(timer);resolve(message.toString())})
    socket.once('open',()=>socket.send(stateEvent('coding')))
  })
  assert.equal(JSON.parse(ack).status,200)
  console.log('WebSocket 200',await observed('coding'))
}finally{
  socket?.terminate()
  await post(initial.state)
  await observed(initial.state)
}

