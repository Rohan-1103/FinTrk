import {readFile,writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import request from 'supertest'
import {createApp} from '../src/app.ts'
import {openDatabase} from '../src/database.ts'
import {readConfig} from '../src/config.ts'
import {createGroqInterpreter} from '../src/groqInterpretation.ts'
import {AIUsage} from '../src/aiUsage.ts'
import type {TransactionProposal} from '@fintrk/transactions'
const label=process.argv[2]??'actual'
if(!/^[a-z0-9-]+$/.test(label))throw new Error('Use a safe evaluation label.')
const configured=readConfig()
const parserOnly=process.argv.includes('--parser')
if(!parserOnly&&!configured.GROQ_API_KEY)throw new Error('Actual Groq evaluation requires the existing backend GROQ_API_KEY; use --parser only for the genuine fallback pipeline.')
const config=readConfig({GROQ_API_KEY:parserOnly?'':configured.GROQ_API_KEY,GROQ_INTERPRETATION_MODEL:configured.GROQ_INTERPRETATION_MODEL})
const dataset=JSON.parse(await readFile(new URL('../evaluation/transaction-logging.json',import.meta.url),'utf8'))
const fingerprint=createHash('sha256')
const sourceFiles=['interpretation.ts','fallbackParser.ts','groqInterpretation.ts','advancedLoggingParser.ts','indianAmounts.ts','loggingLanguage.ts','assistantRoutes.ts','financialQueryInterpretation.ts','aiProviders.ts','aiUsage.ts','assistantContext.ts','config.ts','transcription.ts']
const sourceFilesSha256:Record<string,string>={}
for(const file of sourceFiles){const content=await readFile(new URL(`../src/${file}`,import.meta.url));fingerprint.update(content);sourceFilesSha256[file]=createHash('sha256').update(content).digest('hex')}
const shared=await readFile(new URL('../../shared/index.ts',import.meta.url));fingerprint.update(shared);sourceFilesSha256['shared/index.ts']=createHash('sha256').update(shared).digest('hex')
const datasetSha256=createHash('sha256').update(await readFile(new URL('../evaluation/transaction-logging.json',import.meta.url))).digest('hex')
const db=openDatabase(':memory:')
const actual=createGroqInterpreter(config)
const providerFailures:{status:number|null;code:string|null;retryAfterMs:number|null}[]=[]
let providerCalls=0
const pace=Number(process.argv.find(value=>value.startsWith('--pace-ms='))?.split('=')[1]??(parserOnly?'0':'2500'))
let retriesRemaining=3
let lastFailure:typeof providerFailures[number]|null=null
const pause=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms))
let lastProviderStart=0
const observe:typeof actual=async(...args)=>{if(pace>0)await pause(Math.max(0,pace-(Date.now()-lastProviderStart)));lastProviderStart=Date.now();providerCalls++;try{return await actual(...args)}catch(error){const value=error as {status?:number;code?:string;headers?:Headers;error?:{error?:{code?:string;message?:string}}};const code=value.code??value.error?.error?.code;const retry=Number(value.headers?.get?.('retry-after'));const match=value.error?.error?.message?.match(/try again in ([0-9.]+)(s|ms|m)/i);const retryMs=retry>0?retry*1000:match?Number(match[1])*(match[2]==='ms'?1:match[2]==='m'?60000:1000):null;lastFailure={status:typeof value.status==='number'?value.status:null,code:typeof code==='string'&&/^[a-z_0-9-]{1,64}$/i.test(code)?code:null,retryAfterMs:retryMs};providerFailures.push(lastFailure);throw error}}
const app=createApp(config,undefined,observe,()=>new Date(dataset.now),db)
const results=[]
const started=new Date().toISOString()
try{
 for(const item of dataset.cases){
  const start=Date.now()
  lastFailure=null
  let response=await request(app).post('/api/assistant/interpret').send({text:item.text,source:'voice'})
  if(lastFailure && (lastFailure as {status:number|null}).status===429 && retriesRemaining>0){const failure=lastFailure as {retryAfterMs:number|null};const wait=failure.retryAfterMs??15000;if(wait<=60000){retriesRemaining--;process.stdout.write(`${item.id}: rate limit; respecting ${Math.ceil(wait)} ms before one retry\n`);await pause(wait+100);response=await request(app).post('/api/assistant/interpret').send({text:item.text,source:'voice'})}}
  const expected=item.expected
  const proposals:TransactionProposal[]=response.body.status==='proposals'?response.body.proposals:[]
  const gold=expected.transactions??[]
  const statusCorrect=response.status===200&&response.body.status===expected.status
  const equal=(field:string)=>statusCorrect&&proposals.length===gold.length&&gold.every((value:Record<string,unknown>,index:number)=>proposals[index]?.[field as keyof TransactionProposal]===value[field])
  results.push({...item,httpStatus:response.status,actual:response.body,latencyMs:Date.now()-start,statusCorrect,amountCorrect:equal('amountPaise'),categoryCorrect:equal('category'),paymentCorrect:equal('paymentMethod'),typeCorrect:equal('type'),countCorrect:response.status===200&&proposals.length===gold.length,dateCorrect:statusCorrect&&gold.every((value:{date?:string},index:number)=>!value.date||new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(proposals[index]?.dateTime))===value.date)})
  process.stdout.write(`${item.id}: HTTP ${response.status}, ${response.body.status??'error'}${statusCorrect?'':' (status mismatch)'}\n`)
 }
 const positive=results.filter(item=>item.expected.status==='proposals'),clarify=results.filter(item=>item.expected.status==='clarification'),predicted=results.filter(item=>item.actual.status==='clarification')
 const rate=(matches:number,total:number)=>({correct:matches,total,percent:total?Number((matches/total*100).toFixed(2)):null})
 const summary={usage:await new AIUsage(db,config).summary('evaluation'),label,pipeline:parserOnly?'actual deterministic fallback HTTP pipeline':'actual Groq + validation + HTTP assistant pipeline',model:parserOnly?null:config.GROQ_INTERPRETATION_MODEL,started,finished:new Date().toISOString(),sourceSha256:fingerprint.digest('hex'),sourceFilesSha256,datasetSha256,caseCount:results.length,positiveCases:positive.length,exactAmountAccuracy:rate(positive.filter(item=>item.amountCorrect).length,positive.length),categoryAccuracy:rate(positive.filter(item=>item.categoryCorrect).length,positive.length),paymentMethodAccuracy:rate(positive.filter(item=>item.paymentCorrect).length,positive.length),intentRoutingAccuracy:rate(results.filter(item=>item.statusCorrect).length,results.length),transactionCountAccuracy:rate(results.filter(item=>item.countCorrect).length,results.length),typeAccuracy:rate(positive.filter(item=>item.typeCorrect).length,positive.length),dateAccuracy:rate(positive.filter(item=>item.dateCorrect).length,positive.length),clarificationRecall:rate(clarify.filter(item=>item.statusCorrect&&item.actual.question?.trim()&&!item.actual.proposals).length,clarify.length),clarificationPrecision:rate(predicted.filter(item=>item.expected.status==='clarification').length,predicted.length),falseClarifications:positive.filter(item=>item.actual.status==='clarification').map(item=>item.id),providerCalls,paceMs:pace,serviceErrors:results.filter(item=>item.httpStatus!==200).length,providerFailures,definitions:'Amount/category/payment are exact whole-command ordered vectors including count, over all positive gold cases; errors and false clarification score incorrect. Count includes all cases, including zero expected proposals for clarification/query. Clarification recall/precision measure expected routing plus a nonempty question and no partial proposals; semantic question relevance requires inspecting actual outputs against expected.reason. No mocked outputs, no financial writes.',results}
 await writeFile(new URL(`../evaluation/spec23-${label}.json`,import.meta.url),JSON.stringify(summary,null,2)+'\n')
 const {results:_results,providerFailures:_failures,...metrics}=summary
 console.log(JSON.stringify({...metrics,providerFailureCounts:Object.fromEntries([...new Set(providerFailures.map(item=>`${item.status}:${item.code}`))].map(key=>[key,providerFailures.filter(item=>`${item.status}:${item.code}`===key).length]))},null,2))
}finally{db.close()}
