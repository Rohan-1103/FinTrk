// Real provider calls on checked-in, synthetic-only recordings; never production data.
import {readFile,writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import Groq,{toFile} from 'groq-sdk'
import {readConfig} from '../src/config.ts'
import {createGroqTranscriber} from '../src/transcription.ts'
import {parseSimpleCommand} from '../src/fallbackParser.ts'
import {normalizeInterpretation} from '../src/interpretation.ts'
import {parseFinancialQuery} from '../src/financialQueryInterpretation.ts'
import {AIUsage} from '../src/aiUsage.ts'
import {openDatabase} from '../src/database.ts'
import type {Profile} from '@fintrk/transactions'

const config=readConfig(),label=process.argv[2]??'actual'
if(!/^[a-z0-9-]+$/.test(label)||!config.GROQ_API_KEY)throw new Error('Use a safe report label and the approved Free project key.')
const root=new URL('../evaluation/spec35-audio/',import.meta.url),manifest=JSON.parse(await readFile(new URL('manifest.json',root),'utf8'))
const client=new Groq({apiKey:config.GROQ_API_KEY,timeout:30000,maxRetries:0,logLevel:'off'}),current=createGroqTranscriber(config)
const db=openDatabase(':memory:'),usage=new AIUsage(db,config),results:object[]=[]
const codes:Record<string,string>={English:'en',Hindi:'hi',Marathi:'mr',Gujarati:'gu',Bengali:'bn'}
let lastStart=0
const pace=Number(process.argv.find(item=>item.startsWith('--pace-ms='))?.split('=')[1]??'6500')
const pause=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms))
const now=new Date('2026-12-04T10:00:00.000Z')
const started=new Date().toISOString()
try{
 for(const item of manifest.cases){
  const audio=await readFile(new URL(item.file,root))
  if(createHash('sha256').update(audio).digest('hex')!==item.sha256)throw new Error('Audio fixture fingerprint mismatch')
  for(const pipeline of ['baseline','optimized']){
   await pause(Math.max(0,pace-(Date.now()-lastStart)));lastStart=Date.now()
   const start=Date.now();let text:string|null=null,errorStatus:number|null=null,errorCode:string|null=null,headers:Headers|undefined
   try{
    if(pipeline==='baseline'){
     // Exact pre-SPEC35 request settings: json, temperature0, optional language hint,
     // 30s timeout, no retry/fallback; withResponse observes headers only.
     const value=await client.audio.transcriptions.create({file:await toFile(audio,item.file,{type:'audio/wav'}),model:config.GROQ_TRANSCRIPTION_MODEL,response_format:'json',temperature:0,...(codes[item.language]?{language:codes[item.language]}:{})},{signal:AbortSignal.timeout(30000)}).withResponse()
     text=value.data.text;headers=value.response.headers
    }else text=await usage.run('synthetic-evaluation',()=>current(audio,'audio/wav','wav',AbortSignal.timeout(30000),item.language as Profile['voiceLanguage']))
   }catch(error){const value=error as {status?:number;code?:string};errorStatus=value.status??502;errorCode=value.code??null}
   let actual:unknown=null
   if(text)try{{const query=parseFinancialQuery(text);actual=query&&'query' in query?query:normalizeInterpretation(parseSimpleCommand(text),text,'voice',now,'parser')}}catch{actual={status:'invalid'}}
   const value=actual as {status?:string;proposals?:{amountPaise:number;category:string}[];query?:unknown}|null
   const proposals=value?.proposals??[],gold=item.expected.transactions
   const amounts=gold.length>0&&proposals.length===gold.length&&gold.every((entry:{amountPaise:number},index:number)=>entry.amountPaise===proposals[index].amountPaise)
   const category=gold.length>0&&proposals.length===gold.length&&gold.every((entry:{category:string},index:number)=>entry.category===proposals[index].category)
   results.push({id:item.id,pipeline,language:item.language,noise:item.noise,text,actual,latencyMs:Date.now()-start,errorStatus,errorCode,exactAmount:amounts,categoryCorrect:category,expectedStatus:item.expected.status,routeCorrect:item.expected.status==='financial'?Boolean(value?.query):value?.status==='proposals',remainingRequests:headers?.get('x-ratelimit-remaining-requests')??null})
   console.log(`${pipeline} ${item.id}: ${errorStatus??'ok'}`)
   // A real provider 429 ends the experiment. No model/key rotation or retry loop.
   if(errorStatus===429&&errorCode!=='application_quota')throw new Error('Provider quota exhausted; saved partial measurements. Resume only after the documented reset.')
  }
 }
}finally{
 await writeFile(new URL(`../evaluation/spec35-audio-${label}.json`,import.meta.url),JSON.stringify({started,finished:new Date().toISOString(),model:config.GROQ_TRANSCRIPTION_MODEL,definitions:'Actual STT calls, followed by the same current deterministic parser/validator for both arms. Does not measure an old-versus-new end-to-end LLM pipeline. Audio is synthetic; regional TTS voices do not represent human accent accuracy. Report failures and query routing separately.',manifestSha256:createHash('sha256').update(await readFile(new URL('manifest.json',root))).digest('hex'),usage:await usage.summary('synthetic-evaluation'),results},null,2)+'\n')
 db.close()
}
