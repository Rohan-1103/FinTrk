import {afterEach,expect,test,vi} from 'vitest'
import request from 'supertest'
import {mkdtempSync,rmSync,rmdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openDatabase} from './database.ts'
import {readConfig} from './config.ts'
import {AIUsage,AIUnavailable,remoteAttempt} from './aiUsage.ts'
import {createGroqInterpreter} from './groqInterpretation.ts'
import {compactModelContext,englishFallbackAllowed,reviewedModel,type LanguageModelProvider} from './aiProviders.ts'
import {createApp} from './app.ts'

const disposables:(()=>void)[]=[]
afterEach(()=>{for(const dispose of disposables.splice(0))dispose()})
function setup(environment:Record<string,string>={}){const config=readConfig({GROQ_API_KEY:'test-only-key',...environment}),db=openDatabase(':memory:');disposables.push(()=>db.close());return {config,db,usage:new AIUsage(db,config)}}
const response=()=>({data:{id:'test',object:'chat.completion',created:0,model:'qwen/qwen3.8-27b',choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content:JSON.stringify({clarification:'Which exact amount?',transactions:[]})}}],usage:{prompt_tokens:100,completion_tokens:20,total_tokens:120}}})
function provider(){return {complete:vi.fn().mockImplementation(async()=>response())} as unknown as LanguageModelProvider&{complete:ReturnType<typeof vi.fn>}}

test('clarification questions do not reroute logging or over-reserve schema bytes as prompt tokens',async()=>{
 const reservations=vi.spyOn(AIUsage.prototype,'reserve');disposables.push(()=>reservations.mockRestore())
 const {config,db}=setup(),model=provider(),agent=request.agent(createApp(config,undefined,createGroqInterpreter(config,model),undefined,db))
 const command='कल मैंने 250 रुपे की सेंड़ुच खई और 20 रुपे का जूस पिया'
 const transaction=(amountPaise:number,amountEvidence:string,description:string,statementEvidence:string)=>({type:'expense',amountPaise,amountEvidence,description,category:'Food & Drink',paymentMethod:null,date:'yesterday',time:null,statementEvidence,paymentEvidence:null,timeOfDay:null,paymentSplit:null,personalShare:null})
 model.complete.mockResolvedValue({data:{...response().data,choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify({clarification:null,transactions:[transaction(25000,'250 रुपे','सेंड़ुच','कल मैंने 250 रुपे की सेंड़ुच खई'),transaction(2000,'20 रुपे','जूस','20 रुपे का जूस पिया')],query:null,correction:null,planning:null,followUp:null,recurring:null})}}]}})
 const initial=await agent.post('/api/assistant/interpret').send({text:command,source:'voice'}).expect(200)
 expect(initial.body.status).toBe('clarification');expect(model.complete).not.toHaveBeenCalled()
 const next=await agent.post('/api/assistant/interpret').send({text:'yesterday',source:'voice',clarification:{command,question:initial.body.question}}).expect(200)
 expect(next.body.status).toBe('proposals');expect(next.body.proposals.map((item:{amountPaise:number})=>item.amountPaise)).toEqual([25000,2000])
 expect((await agent.get('/api/transactions')).body).toEqual([])
 const body=model.complete.mock.calls[0][0]
 const reservedTokens=reservations.mock.calls[0][3]
 expect(reservedTokens).toBeLessThan(5000);expect(reservedTokens).toBeGreaterThan(body.max_completion_tokens)
 expect(body.max_completion_tokens).toBe(1536)
 // A logging clarification containing "how much" is still not a financial query.
 model.complete.mockResolvedValue(response())
 await createGroqInterpreter(config,model)(`Original command and prior user details:\nSpent on tea.\nClarification question (context only, not a transaction): How much did you spend?\nAdditional user details:\n40\nUse these details together to interpret every transaction in the original command.`,new Date(),new AbortController().signal)
 expect(model.complete.mock.calls.at(-1)![0].max_completion_tokens).toBe(1536)
 expect(model.complete.mock.calls.at(-1)![0].response_format.json_schema.schema.properties.planning).toBeDefined()
})

test('unknown-usage malformed responses can retry within the unchanged token ceiling',async()=>{
 const {config,db,usage}=setup(),model=provider()
 model.complete.mockResolvedValueOnce({data:{...response().data,usage:undefined,choices:[{finish_reason:'stop',message:{content:'not JSON'}}]}}).mockResolvedValueOnce(response())
 await expect(usage.run('owner',()=>createGroqInterpreter(config,model)('Please explain my expenses.',new Date(),new AbortController().signal))).resolves.toMatchObject({transactions:[]})
 expect(model.complete).toHaveBeenCalledTimes(2)
 expect(db.readAIUsage().state.events.reduce((sum,event)=>sum+event.tokens,0)).toBeLessThanOrEqual(8000)
})

test('an admission-denied retry preserves the original invalid model response',async()=>{
 const {config,usage}=setup({AI_REQUESTS_PER_DAY:'1',AI_EXPECTED_ACTIVE_USERS:'1'}),model=provider()
 model.complete.mockResolvedValue({data:{...response().data,usage:undefined,choices:[{finish_reason:'stop',message:{content:'not JSON'}}]}})
 await expect(usage.run('owner',()=>createGroqInterpreter(config,model)('Please explain my expenses.',new Date(),new AbortController().signal))).rejects.toBeInstanceOf(SyntaxError)
 expect(model.complete).toHaveBeenCalledTimes(1)
})

test('token admission failures identify interpretation and the real reset time without discarding reservations',async()=>{
 const {config,db}=setup();let now=Date.now();const usage=new AIUsage(db,config,()=>now)
 await usage.reserve('first','llm','qwen/qwen3.8-27b',7000,0);now+=20000
 await expect(usage.reserve('second','llm','qwen/qwen3.8-27b',2000,0)).rejects.toMatchObject({kind:'llm',reason:'token rate limit',retryAfterSeconds:40})
 expect(db.readAIUsage().state.events).toHaveLength(1)
 now+=40001;await expect(usage.reserve('second','llm','qwen/qwen3.8-27b',2000,0)).resolves.toBeTypeOf('string')
})

test('HTTP quota errors identify interpretation and give a retry header while deterministic commands still work',async()=>{
 const {config,db}=setup({AI_REQUESTS_PER_DAY:'1',AI_EXPECTED_ACTIVE_USERS:'1'}),model=provider(),agent=request.agent(createApp(config,undefined,createGroqInterpreter(config,model),undefined,db))
 await agent.post('/api/assistant/interpret').send({text:'Please explain my expenses.'}).expect(200)
 const blocked=await agent.post('/api/assistant/interpret').send({text:'Please explain my expenses.'}).expect(429)
 expect(blocked.body).toMatchObject({stage:'interpretation',code:'application_quota'})
 expect(blocked.body.error).toContain('Command interpretation');expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0)
 await agent.post('/api/assistant/interpret').send({text:'spent 40 on tea'}).expect(200)
})

test('durable accounting survives browser/server retries and database reopen without financial contents',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'fintrk-ai-')),file=join(directory,'quota.sqlite'),config=readConfig({AI_REQUESTS_PER_DAY:'2',AI_EXPECTED_ACTIVE_USERS:'1'}),first=openDatabase(file)
 const usage=new AIUsage(first,config)
 const id=await usage.reserve('owner','llm','qwen/qwen3.8-27b',200,0)
 await usage.finish(id,Date.now(),{inputTokens:20,outputTokens:10});await usage.finish(id,Date.now(),{inputTokens:500,outputTokens:100})
 first.close();const reopened=openDatabase(file)
 try{const restored=new AIUsage(reopened,config);expect((await restored.summary('owner')).user).toMatchObject({llmRequests:1,inputTokens:20,outputTokens:10});await restored.reserve('owner','llm','qwen/qwen3.8-27b',100,0);await expect(restored.reserve('other','llm','openai/gpt-oss-20b',100,0)).rejects.toBeInstanceOf(AIUnavailable);expect(JSON.stringify(reopened.readAIUsage())).not.toMatch(/description|transcript|audioBuffer|command/)}finally{reopened.close();rmSync(file);rmdirSync(directory)}
})
test('parallel reservations cannot overspend the shared database quota',async()=>{
 const {usage}=setup({AI_REQUESTS_PER_DAY:'3',AI_EXPECTED_ACTIVE_USERS:'1'})
 const results=await Promise.allSettled(Array.from({length:8},(_,i)=>usage.reserve(`owner-${i}`,'llm','qwen/qwen3.8-27b',50,0)))
 expect(results.filter(result=>result.status==='fulfilled')).toHaveLength(3)
 expect((await usage.summary('nobody')).global.llmRequests).toBe(3)
})
test('adaptive per-user shares reserve capacity for other active users',async()=>{
 const {usage}=setup({AI_REQUESTS_PER_DAY:'6',AI_EXPECTED_ACTIVE_USERS:'2'})
 for(let i=0;i<3;i++)await usage.reserve('first','llm','qwen/qwen3.8-27b',10,0)
 await expect(usage.reserve('first','llm','qwen/qwen3.8-27b',10,0)).rejects.toBeInstanceOf(AIUnavailable)
 await expect(usage.reserve('second','llm','qwen/qwen3.8-27b',10,0)).resolves.toBeTypeOf('string')
 expect((await usage.summary('second')).user.llmRequests).toBe(1)
})
test('provider quota headers and 429 cooldown survive a new usage instance; no fallback bypass',async()=>{
 const {db,config,usage}=setup()
 await expect(usage.run('owner',()=>remoteAttempt('llm','qwen/qwen3.8-27b',200,0,async()=>{throw Object.assign(new Error('quota'),{status:429,headers:new Headers({'retry-after':'60','x-ratelimit-remaining-requests':'0','x-ratelimit-reset-requests':'1h'})})}))).rejects.toThrow('quota')
 const restored=new AIUsage(db,config)
 await expect(restored.reserve('another','llm','openai/gpt-oss-20b',200,0)).rejects.toBeInstanceOf(AIUnavailable)
 expect((await restored.summary('owner')).providerRemaining['qwen/qwen3.8-27b']).toMatchObject({requests:0})
})
test('rolling budgets recover after their windows and protect audio and token limits',async()=>{
 const {db,config}=setup({AI_TOKENS_PER_MINUTE:'100'});let now=Date.now();const usage=new AIUsage(db,config,()=>now)
 await usage.reserve('a','llm','qwen/qwen3.8-27b',80,0)
 await expect(usage.reserve('b','llm','qwen/qwen3.8-27b',30,0)).rejects.toBeInstanceOf(AIUnavailable)
 now+=60001;await usage.reserve('b','llm','qwen/qwen3.8-27b',30,0)
 await usage.reserve('a','speech','whisper-large-v3-turbo',0,1400)
 await expect(usage.reserve('b','speech','whisper-large-v3',0,500)).rejects.toBeInstanceOf(AIUnavailable)
 now+=86400001;await usage.reserve('b','speech','whisper-large-v3',0,500)
})
test('actual audio duration is distinct from conservative billing reservations',async()=>{
 const {usage}=setup();await usage.run('owner',()=>remoteAttempt('speech','whisper-large-v3-turbo',0,10,async observe=>{observe({seconds:2.5});return 'synthetic'}))
 expect((await usage.summary('owner')).user).toMatchObject({speechRequests:1,audioSeconds:2.5,reservedAudioSeconds:10,audioDurationMeasured:1})
})
test('supported logging, queries and corrections never invoke the language provider',async()=>{
 const {config,db}=setup(),model=provider(),app=createApp(config,undefined,createGroqInterpreter(config,model),undefined,db),agent=request.agent(app)
 for(const text of ['Spent 40 on tea.','How much did I spend this month?','Delete yesterday coffee expense.'])expect((await agent.post('/api/assistant/interpret').send({text,source:'manual'})).status).toBe(200)
 expect(model.complete).not.toHaveBeenCalled();expect((await agent.get('/api/transactions')).body).toEqual([])
})
test('ambiguous multilingual commands reach the provider; measured usage and no financial writes',async()=>{
 const {config,db}=setup(),model=provider(),agent=request.agent(createApp(config,undefined,createGroqInterpreter(config,model),undefined,db))
 const result=await agent.post('/api/assistant/interpret').send({text:'माझ्या प्रवासाच्या खर्चाबद्दल मला मदत करशील का?',source:'manual'})
 expect(result.status).toBe(200);expect(model.complete).toHaveBeenCalledTimes(1)
 const usage=await agent.get('/api/assistant/usage');expect(usage.headers['cache-control']).toBe('no-store');expect(usage.body.user).toMatchObject({llmRequests:1,inputTokens:100,outputTokens:20});expect((await agent.get('/api/transactions')).body).toEqual([])
 const stranger=await request(createApp(config,undefined,undefined,undefined,db)).get('/api/assistant/usage');expect(stranger.body.user.llmRequests).toBe(0);expect(JSON.stringify(stranger.body)).not.toMatch(/owner|requestId|events/)
})
test('all remote capacity exhausted still permits deterministic commands, analytics and manual management',async()=>{
 const {config,db}=setup({AI_REQUESTS_PER_DAY:'1',AI_EXPECTED_ACTIVE_USERS:'1'}),model=provider(),agent=request.agent(createApp(config,undefined,createGroqInterpreter(config,model),undefined,db))
 await agent.post('/api/assistant/interpret').send({text:'Please explain how I should organize my spending?',source:'manual'}).expect(200)
 const exhausted=await agent.post('/api/assistant/interpret').send({text:'Please explain how I should organize my spending?',source:'manual'}).expect(429)
 expect(exhausted.body.error).toMatch(/Manual entry, analytics and supported local commands/)
 await agent.post('/api/assistant/interpret').send({text:'Spent 40 on tea.',source:'manual'}).expect(200)
 await agent.post('/api/assistant/interpret').send({text:'How much did I spend this month?',source:'manual'}).expect(200)
  await agent.post('/api/transactions').send({id:crypto.randomUUID(),type:'expense',amountPaise:4000,description:'Manual tea',category:'Food & Drink',paymentMethod:'Cash',dateTime:new Date().toISOString(),source:'manual'}).expect(201)
  expect((await agent.get('/api/transactions')).body).toHaveLength(1)
 expect(model.complete).toHaveBeenCalledTimes(1)
})
test.each([401,403,429])('does not retry or change models for provider status %s',async status=>{
 const {config}=setup(),model=provider();model.complete.mockRejectedValue(Object.assign(new Error('private provider error'),{status}))
 await expect(createGroqInterpreter(config,model)('Please explain my expenses.',new Date(),new AbortController().signal)).rejects.toThrow()
 expect(model.complete).toHaveBeenCalledTimes(1)
})
test('compatible English fallback is bounded and uses the shared quota ledger',async()=>{
 const {config,usage}=setup(),model=provider();model.complete.mockRejectedValueOnce(Object.assign(new Error('model unavailable'),{status:404})).mockResolvedValueOnce(response())
 await usage.run('owner',()=>createGroqInterpreter(config,model)('Please explain my expenses.',new Date(),new AbortController().signal))
 expect(model.complete.mock.calls.map(call=>call[0].model)).toEqual(['qwen/qwen3.8-27b','openai/gpt-oss-20b'])
 expect((await usage.summary('owner')).user.llmRequests).toBe(2)
})
test('regional failures retry the reviewed multilingual model, never an English-only fallback',async()=>{
 const {config}=setup(),model=provider();model.complete.mockRejectedValueOnce(Object.assign(new Error('temporary'),{status:503})).mockResolvedValueOnce(response())
 await createGroqInterpreter(config,model)('माझ्या प्रवासाच्या खर्चाबद्दल मला मदत करशील का?',new Date(),new AbortController().signal)
 expect(model.complete.mock.calls.map(call=>call[0].model)).toEqual(['qwen/qwen3.8-27b','qwen/qwen3.8-27b'])
 expect(englishFallbackAllowed('Kal ka petrol expense 500 nahi 450 tha.')).toBe(false)
})
test('context is bounded and excludes histories, notes, IDs and unrelated preferences',()=>{
 const compact=compactModelContext({assistantLanguage:'Hindi',history:[{amount:100}],recordId:'private',activeClarification:{command:'duplicate'},proposedTransaction:{id:'private',description:'a'.repeat(500),notes:'private',amountPaise:4000},preferences:{email:'private'}})
 expect(JSON.stringify(compact)).not.toMatch(/private|history|notes|email|duplicate/)
 expect((compact?.proposedTransaction as {description:string}).description).toHaveLength(80)
 expect(()=>reviewedModel('paid-or-unreviewed-model','llm')).toThrow(/not been reviewed/)
})
test('a fresh conversation uses the compact query schema and honors a response-language preference',async()=>{
 const {config}=setup(),model=provider()
 await createGroqInterpreter(config,model)('इस महीने कुल खर्च कितना है?',new Date(),new AbortController().signal,{selectedCount:0,pendingCount:0,previousIntent:null,query:null,assistantLanguage:'Marathi'})
 const body=model.complete.mock.calls[0][0]
 expect(body.response_format.json_schema.schema.properties.planning).toBeUndefined()
 expect(body.messages[0].content).toContain('assistantLanguage overrides')
 expect(body.messages[1].content).toContain('Marathi')
 expect(body.max_completion_tokens).toBe(1024);expect(body.reasoning_effort).toBe('none')
 expect(body.messages[0].content).toContain('expense total=expenditure')
 expect(body.messages[0].content).not.toContain('total_expense')
})
test('orphan category/payment filters ask for context locally without spending inference capacity',async()=>{
 const {config,db}=setup(),model=provider(),agent=request.agent(createApp(config,undefined,createGroqInterpreter(config,model),undefined,db))
 for(const text of ['Only Groceries.','Only Transport','via UPI']){
  const response=await agent.post('/api/assistant/interpret').send({text,source:'manual'}).expect(200)
  expect(response.body).toMatchObject({status:'clarification',mode:'parser'});expect(response.body.question).toMatch(/complete financial command/)
 }
 expect(model.complete).not.toHaveBeenCalled()
})
test('malformed model responses count validation failures and have at most two attempts',async()=>{
 const {config,usage}=setup(),model=provider();model.complete.mockResolvedValue({...response(),data:{...response().data,choices:[{finish_reason:'stop',message:{content:'not JSON'}}]}})
 await expect(usage.run('owner',()=>createGroqInterpreter(config,model)('Please explain my expenses.',new Date(),new AbortController().signal))).rejects.toThrow()
 expect(model.complete).toHaveBeenCalledTimes(2);expect((await usage.summary('owner')).user.validationFailures).toBe(2)
})
test('quota and speech routes reject a forged account before using any provider',async()=>{
 const {db}=setup(),config=readConfig({GROQ_API_KEY:'test-only-key',SUPABASE_URL:'https://test.supabase.co',SUPABASE_ANON_KEY:'sb_publishable_test',SUPABASE_JWT_SECRET:'test-signing-secret-at-least-32-characters',SUPABASE_SERVICE_ROLE_KEY:'sb_secret_test'}),transcribe=vi.fn()
 const app=createApp(config,transcribe,undefined,undefined,db)
 await request(app).get('/api/assistant/usage').set('Cookie','fintrk_account=forged').expect(401)
 await request(app).post('/api/voice/transcribe').set('Cookie','fintrk_account=forged').attach('audio',Buffer.from('unused'),{filename:'audio.webm',contentType:'audio/webm'}).expect(401)
 expect(transcribe).not.toHaveBeenCalled();expect(db.readAIUsage().state.events).toHaveLength(0)
})
test('cross-site audio cannot spend the shared free quota',async()=>{
 const {config,db}=setup(),transcribe=vi.fn(),app=createApp(config,transcribe,undefined,undefined,db)
 await request(app).post('/api/voice/transcribe').set('Origin','https://another-site.example').attach('audio',Buffer.from('unused'),{filename:'audio.webm',contentType:'audio/webm'}).expect(403)
 expect(transcribe).not.toHaveBeenCalled()
})
test('known regional commands route locally while ambiguous old-record wording still requires interpretation',async()=>{
 const {config,db}=setup(),model=provider(),agent=request.agent(createApp(config,undefined,createGroqInterpreter(config,model),undefined,db))
 for(const text of ['मुझे एक लाख रुपये वेतन मिला।','Aaj chai pe chalis rupees spend kiye.','Chai 40, sorry 35 rupees.']){
  const response=await agent.post('/api/assistant/interpret').send({text,source:'voice'}).expect(200)
  expect(response.body.mode).toBe('parser');expect(response.body.status).toBe('proposals')
 }
 expect(model.complete).not.toHaveBeenCalled()
 await agent.post('/api/assistant/interpret').send({text:'chai 40 नहीं 35 था',source:'voice'}).expect(200)
 expect(model.complete).toHaveBeenCalledTimes(1)
})
