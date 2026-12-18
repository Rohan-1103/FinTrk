import {AsyncLocalStorage} from 'node:async_hooks'
import {randomUUID} from 'node:crypto'
import type {Repository} from './repository.ts'
import type {ServerConfig} from './config.ts'

export type AIKind='llm'|'speech'
export type AIEvent={id:string;requestId?:string;owner:string;kind:AIKind;model:string;at:number;tokens:number;seconds:number;audioSeconds?:number;inputTokens?:number;outputTokens?:number;latencyMs?:number;errorStatus?:number;errorCode?:string;status?:'ok'|'failed'|'invalid';remainingRequests?:number;remainingTokens?:number;requestsReset?:number;tokensReset?:number;cooldown?:number}
export type AIState={events:AIEvent[]}
export class AIUnavailable extends Error {
  status=429
  code='application_quota'
  constructor(readonly reason='accounting contention'){super('Free AI capacity is unavailable. Manual entry, analytics and supported local commands remain available. Nothing was saved.')}
}
const execution=new AsyncLocalStorage<{owner:string;usage:AIUsage;requestId:string}>()
export interface ProviderObservation{inputTokens?:number;outputTokens?:number;seconds?:number;headers?:Headers;invalid?:boolean}
function reset(value:string|null,now:number,fallback:number){
  if(!value)return now+fallback
  let milliseconds=0
  for(const match of value.matchAll(/([\d.]+)(ms|s|m|h)/g))milliseconds+=Number(match[1])*({ms:1,s:1000,m:60000,h:3600000}[match[2]]??0)
  return now+(milliseconds||fallback)
}
export class AIUsage{
  constructor(private database:Repository,private config:ServerConfig,private clock:()=>number=Date.now){}
  run<T>(owner:string,action:()=>T,requestId=randomUUID()):T{return execution.run({owner,usage:this,requestId},action)}
  private async change<T>(action:(state:AIState)=>T):Promise<T>{
    for(let attempt=0;attempt<12;attempt++){
      const snapshot=await this.database.readAIUsage()
      const state:AIState={events:snapshot.state.events.filter(item=>item.at>this.clock()-7*86400000)}
      const result=action(state)
      if(await this.database.saveAIUsage(snapshot.revision,state))return result
    }
    throw new AIUnavailable()
  }
  async reserve(owner:string,kind:AIKind,model:string,tokens:number,seconds:number){
    return this.change(state=>{
      const now=this.clock(),day=now-86400000
      const events=state.events.filter(item=>item.kind===kind&&item.at>day),recent=events.filter(item=>item.at>now-60000)
      const owners=new Set([...events.map(item=>item.owner),owner])
      const fair=Math.max(1,Math.min(this.config.AI_USER_REQUESTS_PER_DAY,Math.floor(this.config.AI_REQUESTS_PER_DAY/Math.max(this.config.AI_EXPECTED_ACTIVE_USERS,owners.size))))
      const own=events.filter(item=>item.owner===owner)
      const sum=(items:AIEvent[],key:'tokens'|'seconds')=>items.reduce((total,item)=>total+item[key],0)
      // Budgets are shared across fallback models. Switching models never resets quota.
      if(events.length>=this.config.AI_REQUESTS_PER_DAY||own.length>=fair||recent.length>=10||events.some(item=>(item.cooldown??0)>now))throw new AIUnavailable('request budget or provider cooldown')
      if(kind==='llm'&&(sum(recent,'tokens')+tokens>this.config.AI_TOKENS_PER_MINUTE||sum(events,'tokens')+tokens>this.config.AI_TOKENS_PER_DAY))throw new AIUnavailable('token budget')
      if(kind==='speech'&&(sum(events.filter(item=>item.at>now-3600000),'seconds')+seconds>1800||sum(events,'seconds')+seconds>7200||sum(own,'seconds')+seconds>Math.max(60,Math.floor(7200/Math.max(this.config.AI_EXPECTED_ACTIVE_USERS,owners.size)))))throw new AIUnavailable()
      const observed=state.events.filter(item=>item.model===model&&item.remainingRequests!==undefined).at(-1)
      if(observed){
        const later=state.events.filter(item=>item.model===model&&item.at>=observed.at&&item.id!==observed.id)
        if((observed.requestsReset??0)>now&&(observed.remainingRequests??Infinity)-later.length<=0)throw new AIUnavailable()
        if(kind==='llm'&&(observed.tokensReset??0)>now&&(observed.remainingTokens??Infinity)-sum(later,'tokens')<tokens)throw new AIUnavailable()
      }
      const event:AIEvent={id:randomUUID(),requestId:execution.getStore()?.requestId,owner,kind,model,at:now,tokens,seconds}
      state.events.push(event);return event.id
    })
  }
  async finish(id:string,started:number,observation:ProviderObservation,error?:unknown){
    await this.change(state=>{
      const item=state.events.find(item=>item.id===id)
      if(!item||item.status)return
      const now=this.clock(),headers=observation.headers??(error as {headers?:Headers})?.headers
      const failure=error as {status?:number;code?:string;error?:{error?:{code?:string}}}|undefined
      const code=failure?.code??failure?.error?.error?.code
      if(failure?.status)item.errorStatus=failure.status
      if(code&&/^[a-z_0-9-]{1,64}$/i.test(code))item.errorCode=code
      item.latencyMs=Math.max(0,now-started);item.status=observation.invalid||code==='json_validate_failed'?'invalid':error?'failed':'ok'
      for(const key of ['inputTokens','outputTokens'] as const)if(Number.isFinite(observation[key])&&observation[key]!>=0)item[key]=observation[key]
      if(item.inputTokens!==undefined&&item.outputTokens!==undefined)item.tokens=item.inputTokens+item.outputTokens
      if(Number.isFinite(observation.seconds)&&observation.seconds!>=0){item.audioSeconds=observation.seconds;item.seconds=Math.max(10,observation.seconds!)}
      if((error as {status?:number})?.status===404)item.tokens=0
      if(headers?.get){
        for(const [key,header] of [['remainingRequests','requests'],['remainingTokens','tokens']] as const){const value=headers.get(`x-ratelimit-remaining-${header}`);if(value!==null&&Number.isFinite(Number(value)))item[key]=Math.max(0,Number(value))}
        item.requestsReset=reset(headers.get('x-ratelimit-reset-requests'),now,86400000)
        item.tokensReset=reset(headers.get('x-ratelimit-reset-tokens'),now,60000)
      }
      if((error as {status?:number})?.status===429){const retry=Number(headers?.get?.('retry-after'));item.cooldown=now+(retry>0?retry*1000:60000)}
    })
  }
  async validationFailure(owner:string,requestId:string){await this.change(state=>{const item=state.events.filter(item=>item.owner===owner&&item.requestId===requestId&&item.kind==='llm').at(-1);if(item?.status==='ok')item.status='invalid'})}
  async summary(owner:string){
    const state=(await this.database.readAIUsage()).state,events=state.events.filter(item=>item.at>this.clock()-86400000)
    const summarize=(items:AIEvent[])=>({speechRequests:items.filter(item=>item.kind==='speech').length,audioSeconds:items.reduce((n,item)=>n+(item.audioSeconds??0),0),audioDurationMeasured:items.filter(item=>item.audioSeconds!==undefined).length,reservedAudioSeconds:items.reduce((n,item)=>n+item.seconds,0),llmRequests:items.filter(item=>item.kind==='llm').length,inputTokens:items.reduce((n,item)=>n+(item.inputTokens??0),0),outputTokens:items.reduce((n,item)=>n+(item.outputTokens??0),0),tokenUsageMeasured:items.filter(item=>item.kind==='llm'&&item.inputTokens!==undefined).length,validationFailures:items.filter(item=>item.status==='invalid').length,failures:items.filter(item=>item.status==='failed').length,latencyMs:items.reduce((n,item)=>n+(item.latencyMs??0),0)})
    return {period:'rolling 24 hours',user:summarize(events.filter(item=>item.owner===owner)),global:summarize(events),applicationRemaining:{llm:Math.max(0,this.config.AI_REQUESTS_PER_DAY-events.filter(item=>item.kind==='llm').length),speech:Math.max(0,this.config.AI_REQUESTS_PER_DAY-events.filter(item=>item.kind==='speech').length)},providerRemaining:Object.fromEntries([...new Set(events.map(item=>item.model))].map(model=>{const item=events.filter(item=>item.model===model&&item.remainingRequests!==undefined).at(-1);return [model,item?{requests:item.remainingRequests,tokens:item.remainingTokens,observedAt:item.at,requestsReset:item.requestsReset,tokensReset:item.tokensReset}:null]}))}
  }
}
// Generic execution boundary shared by configurable speech and inference adapters.
// No audio, commands, descriptions or financial history enter the usage ledger.
export async function remoteAttempt<T>(kind:AIKind,model:string,tokens:number,seconds:number,action:(observe:(value:ProviderObservation)=>void)=>Promise<T>):Promise<T>{
  const current=execution.getStore(),started=Date.now()
  const id=current?await current.usage.reserve(current.owner,kind,model,tokens,seconds):null
  let observation:ProviderObservation={}
  try{const result=await action(value=>{observation={...observation,...value}});if(current&&id)await current.usage.finish(id,started,observation);return result}
  catch(error){if(current&&id)await current.usage.finish(id,started,{...observation,invalid:observation.invalid||error instanceof SyntaxError||(error as Error)?.name==='ZodError'},error);throw error}
}
