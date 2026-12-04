import { desktop, type CharacterPack, type Manifest } from './AgentBridge'

const manifests=import.meta.glob<Manifest>('/characters/*/character.json',{import:'default',eager:true})
const models=import.meta.glob<string>('/characters/*/*.[vV][rR][mM]',{query:'?url',import:'default',eager:true})
const motions=import.meta.glob<string>('/motions/*.{vmd,VMD,vpd,VPD}',{query:'?url',import:'default',eager:true})
export async function library(){
  if(desktop){const [packs,files]=await Promise.all([desktop.listCharacters(),desktop.listMotions()]);return {packs,files}}
  const packs:CharacterPack[]=[]
  for(const [key,manifest] of Object.entries(manifests)){
    const folder=key.slice(0,key.lastIndexOf('/')), id=folder.split('/').at(-1)!
    const url=models[folder+'/'+manifest.model]
    if(url)packs.push({id,name:manifest.name||id,model:manifest.model,url,manifest})
  }
  return {packs,files:Object.keys(motions).map(k=>k.slice('/motions/'.length))}
}
export async function motionData(file:string|File){
  if(file instanceof File)return file.arrayBuffer()
  if(desktop)return desktop.readMotion(file)
  const url=motions['/motions/'+file]
  if(!url)throw Error('动作库中没有 '+file)
  const response=await fetch(url)
  if(!response.ok)throw Error('读取动作失败')
  return response.arrayBuffer()
}
