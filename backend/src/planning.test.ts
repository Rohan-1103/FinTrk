import {afterEach,expect,test,vi} from 'vitest'
import request from 'supertest'
import {parsePlanningCommand,buildPlanningResponse,validatePlanningExtraction} from './planning.ts'
import {planningProgress} from '@fintrk/transactions/planning'
import {type Goal,type Contribution,type PlanningResponse,type PlanMutation} from '@fintrk/transactions'
import {createApp} from './app.ts'
import {readConfig} from './config.ts'
import {openDatabase,type TransactionDatabase} from './database.ts'
const now=new Date('2026-12-05T10:00:00Z')
const goal=(patch:Partial<Goal>={}):Goal=>({id:crypto.randomUUID(),name:'vacation',type:'savings',targetPaise:100000,period:'custom',startDate:'2026-12-01',endDate:'2026-12-10',category:null,...patch})
const allocation=(goalId:string,amountPaise:number,date='2026-12-03',withdraw=false):Contribution=>({id:crypto.randomUUID(),goalId,amountPaise,date,...(withdraw?{direction:'withdrawal' as const}:{})})
const mutation=(plan:PlanningResponse):PlanMutation=>({operation:plan.contribution?(plan.contribution.direction?'withdraw':'allocate'):plan.request.intent.startsWith('ARCHIVE')?'archive':plan.candidates[0].before?'update':'create',before:plan.candidates[0].before,after:plan.candidates[0].after,contribution:plan.contribution,expectedContributions:plan.expectedContributions})
const dbs:TransactionDatabase[]=[]
afterEach(()=>dbs.splice(0).forEach(db=>db.close()))

test.each([
 ['I want to save 50000 for vacation by December','English','vacation',5000000],
 ['मुझे छुट्टी के लिए दिसंबर तक ५०००० रुपये बचाने हैं','Hindi','छुट्टी',5000000],
 ['मला सुट्टीसाठी डिसेंबरपर्यंत पन्नास हजार रुपये वाचवायचे आहेत','Marathi','सुट्टी',5000000],
 ['મારે પ્રવાસ માટે ડિસેમ્બર સુધી 50000 રૂપિયા બચાવવા છે','Gujarati','પ્રવાસ',5000000],
 ['ভ্রমণ জন্য 50000 সঞ্চয় মধ্যে ডিসেম্বর','Bengali','ভ্রমণ',5000000],
 ['Mujhe vacation ke liye 50000 save karna hai by December','Hinglish','vacation',5000000],
])('multilingual goal creation: %s',(text,language,name,target)=>{
 const intent=parsePlanningCommand(text,now)!
 const plan=buildPlanningResponse(intent,{goals:[],contributions:[]},[],now)
 expect(intent.language).toBe(language)
 expect(plan.candidates[0].after).toMatchObject({name,targetPaise:target,startDate:'2026-12-05',endDate:'2026-12-31',type:'savings'})
})

test('linear trajectory, net allocations, integer rounding, India midnight and expiration use deterministic arithmetic',()=>{
 const item=goal(),contributions=[allocation(item.id,60000),allocation(item.id,10000,'2026-12-04',true),allocation(item.id,40000,'2026-12-09')]
 expect(planningProgress(item,contributions,[],now)).toMatchObject({currentPaise:50000,remainingPaise:50000,daysRemaining:6,requiredDailyPaise:8334,trajectoryPaise:50000,trajectoryState:'on_track'})
 expect(planningProgress(item,contributions,[],new Date('2026-12-05T18:30Z')).trajectoryState).toBe('behind')
 expect(planningProgress(item,[],[],new Date('2026-11-30T00:00Z'))).toMatchObject({daysRemaining:10,trajectoryState:'not_started'})
 expect(planningProgress(item,[],[],new Date('2026-12-11T00:00Z'))).toMatchObject({requiredDailyPaise:null,trajectoryState:'expired'})
 const awkward=goal({targetPaise:10001,endDate:'2026-12-03'})
 expect(planningProgress(awkward,[],[],new Date('2026-12-01T00:00Z')).trajectoryPaise).toBe(3334)
})

test('ambiguous plan names require selection; unknown plans and missing deadlines never create fabricated records',()=>{
 const a=goal(),b=goal({endDate:'2026-12-31'})
 const intent=parsePlanningCommand('Add 2000 to my vacation goal',now)!
 expect(buildPlanningResponse(intent,{goals:[a,b],contributions:[]},[],now).candidates).toHaveLength(2)
 expect(buildPlanningResponse(intent,{goals:[a,b],contributions:[]},[],now,b.id).contribution?.goalId).toBe(b.id)
 expect(()=>buildPlanningResponse(intent,{goals:[],contributions:[]},[],now)).toThrow('No matching')
 expect(()=>buildPlanningResponse(parsePlanningCommand('I want to save 50000 for vacation',now)!,{goals:[],contributions:[]},[],now)).toThrow('deadline')
 expect(()=>validatePlanningExtraction({...intent,amountPaise:100,amountEvidence:'2000'},'Add 2000 to my vacation goal')).toThrow('exact')
})

test('setting a budget creates once, increases use the existing budget ID and history, and unspecified periods need clarification',()=>{
 const intent=parsePlanningCommand('Set my monthly food budget to 5000 rupees.',now)!
 const first=buildPlanningResponse(intent,{goals:[],contributions:[]},[],now).candidates[0].after!
 expect(first).toMatchObject({category:'Food & Drink',targetPaise:500000,period:'monthly'})
 const update=buildPlanningResponse(parsePlanningCommand('Increase my food budget to 6000',now)!,{goals:[first],contributions:[]},[],now)
 expect(update.candidates[0].after).toMatchObject({id:first.id,targetPaise:600000})
 expect(()=>buildPlanningResponse(parsePlanningCommand('Set my food budget to 5000',now)!,{goals:[],contributions:[]},[],now)).toThrow('Choose weekly')
 const repeating={...first,startDate:'2026-11-01',endDate:'2026-11-30',budgetPeriods:undefined}
 const dated=buildPlanningResponse(parsePlanningCommand('Increase my food budget to 6000 for 2026-12-01 to 2026-12-31',now)!,{goals:[repeating],contributions:[]},[],now)
 expect(dated.candidates[0].after?.id).toBe(first.id)
 expect(()=>buildPlanningResponse(parsePlanningCommand('Increase my food budget to 6000 for 2026-11-01 to 2026-11-30',now)!,{goals:[repeating],contributions:[]},[],now)).toThrow('Closed period settings')
 const record={id:crypto.randomUUID(),type:'expense' as const,category:'Food & Drink' as const,paymentMethod:'Cash' as const,amountPaise:60000,description:'Old lunch',dateTime:'2026-11-03T12:00:00Z',source:'manual' as const}
 const historical=buildPlanningResponse(parsePlanningCommand('How is my food budget for 2026-11-01 to 2026-11-30?',now)!,{goals:[repeating],contributions:[]},[record],now)
 expect(historical.answer).toMatchObject({currentPaise:60000,remainingPaise:440000,daysRemaining:0})
})

test('deadline edits retain the selected goal identity and dated allocations use the allocation date',()=>{
 const item=goal({name:'Emergency fund',period:'monthly',startDate:'2026-12-01',endDate:'2026-12-31'})
 const updated=buildPlanningResponse(parsePlanningCommand('Change my Emergency fund goal deadline to 2027-01-15',now)!,{goals:[item],contributions:[]},[],now)
 expect(updated.candidates[0].after).toMatchObject({id:item.id,period:'custom',endDate:'2027-01-15'})
 const allocated=buildPlanningResponse(parsePlanningCommand('Add 2000 to my Emergency fund goal on 2026-12-03',now)!,{goals:[item],contributions:[]},[],now)
 expect(allocated.contribution).toMatchObject({goalId:item.id,date:'2026-12-03',amountPaise:200000})
 expect(()=>parsePlanningCommand('Increase my monthly food budget by 500',now)).toThrow('exact final target')
})

test('HTTP planning never saves on interpretation; confirmed edits, allocation, withdrawal and archive are isolated and idempotent',async()=>{
 const db=openDatabase(':memory:',()=>now.getTime());dbs.push(db)
 const app=createApp(readConfig({}),undefined,undefined,()=>now,db),owner=request.agent(app),other=request.agent(app)
 const conversation=crypto.randomUUID()
 const interpret=(text:string,revision?:number)=>owner.post('/api/assistant/interpret').set('X-FinTrk-Conversation',conversation).set(revision===undefined?{}:{'X-FinTrk-Conversation-Revision':String(revision)}).send({text,source:'voice'})
 let result=(await interpret('I want to save 50000 for vacation by December').expect(200)).body
 expect(result.status).toBe('planning');expect((await owner.get('/api/goals')).body.goals).toEqual([])
 const body={confirmation:'CONFIRM_PLAN',requestId:crypto.randomUUID(),conversation:{id:result.conversation.id,revision:result.conversation.revision},mutation:mutation(result.plan)}
 await owner.post('/api/assistant/planning/confirm').send({...body,confirmation:'yes'}).expect(400)
 await other.post('/api/assistant/planning/confirm').send(body).expect(403)
 await owner.post('/api/assistant/planning/confirm').send(body).expect(200)
 await owner.post('/api/assistant/planning/confirm').send(body).expect(200)
 expect((await owner.get('/api/goals')).body.goals).toHaveLength(1)
 result=(await interpret('Add 2000 to my vacation goal',result.conversation.revision).expect(200)).body
 const add={...body,requestId:crypto.randomUUID(),conversation:{id:conversation,revision:result.conversation.revision},mutation:mutation(result.plan)}
 await owner.post('/api/assistant/planning/confirm').send(add).expect(200)
 result=(await interpret('Withdraw 500 from my vacation goal',result.conversation.revision).expect(200)).body
 await owner.post('/api/assistant/planning/confirm').send({...add,requestId:crypto.randomUUID(),conversation:{id:conversation,revision:result.conversation.revision},mutation:mutation(result.plan)}).expect(200)
 const state=(await owner.get('/api/goals')).body
 expect(planningProgress(state.goals[0],state.contributions,[],now).currentPaise).toBe(150000)
 expect((await owner.get('/api/transactions')).body).toEqual([])
 result=(await interpret('Archive my vacation goal',result.conversation.revision).expect(200)).body
 await owner.post('/api/assistant/planning/confirm').send({...add,requestId:crypto.randomUUID(),conversation:{id:conversation,revision:result.conversation.revision},mutation:mutation(result.plan)}).expect(200)
 expect((await owner.get('/api/goals')).body.goals[0].archivedOn).toBe('2026-12-05')
 expect((await other.get('/api/goals')).body.goals).toEqual([])
})

test('cancellation, revised proposals, stale records and excessive withdrawals cannot mutate plans',async()=>{
 const db=openDatabase(':memory:',()=>now.getTime());dbs.push(db);const app=createApp(readConfig({}),undefined,undefined,()=>now,db),owner=request.agent(app)
 const item=goal();await owner.post('/api/goals').send(item).expect(201)
 const id=crypto.randomUUID()
 const first=(await owner.post('/api/assistant/interpret').set('X-FinTrk-Conversation',id).send({text:'Change my vacation goal to 2000'}).expect(200)).body
 await owner.patch(`/api/goals/${item.id}`).send({targetPaise:300000}).expect(200)
 await owner.post('/api/assistant/planning/confirm').send({confirmation:'CONFIRM_PLAN',requestId:crypto.randomUUID(),conversation:{id,revision:first.conversation.revision},mutation:mutation(first.plan)}).expect(409)
 const second=(await owner.post('/api/assistant/interpret').set('X-FinTrk-Conversation',id).set('X-FinTrk-Conversation-Revision',String(first.conversation.revision)).send({text:'Withdraw 500 from my vacation goal'}).expect(200)).body
 expect(second.status).toBe('clarification')
 await owner.post('/api/assistant/planning/confirm').send({confirmation:'CONFIRM_PLAN',requestId:crypto.randomUUID(),conversation:{id,revision:first.conversation.revision},mutation:mutation(first.plan)}).expect(409)
 await owner.delete(`/api/assistant/conversation/${id}`).expect(200)
 expect((await owner.get('/api/goals')).body.goals[0].targetPaise).toBe(300000)
})

test('an ambiguous goal can be selected by voice and a revised response still requires fresh confirmation',async()=>{
 const db=openDatabase(':memory:',()=>now.getTime());dbs.push(db);const owner=request.agent(createApp(readConfig({}),undefined,undefined,()=>now,db))
 const a=goal(),b=goal({endDate:'2026-12-31'})
 await owner.post('/api/goals').send(a).expect(201);await owner.post('/api/goals').send(b).expect(201)
 const id=crypto.randomUUID()
 const first=(await owner.post('/api/assistant/interpret').set('X-FinTrk-Conversation',id).send({text:'Add 2000 to my vacation goal',source:'voice'}).expect(200)).body
 expect(first.plan.candidates).toHaveLength(2)
 const selected=(await owner.post('/api/assistant/interpret').set('X-FinTrk-Conversation',id).set('X-FinTrk-Conversation-Revision',String(first.conversation.revision)).send({text:'The second one',source:'voice'}).expect(200)).body
 expect(selected.plan.contribution.goalId).toBe(b.id)
 expect((await owner.get('/api/goals')).body.contributions).toEqual([])
 await owner.post('/api/assistant/planning/confirm').send({confirmation:'CONFIRM_PLAN',requestId:crypto.randomUUID(),conversation:{id,revision:first.conversation.revision},mutation:mutation(selected.plan)}).expect(409)
 await owner.post('/api/assistant/planning/confirm').send({confirmation:'CONFIRM_PLAN',requestId:crypto.randomUUID(),conversation:{id,revision:selected.conversation.revision},mutation:mutation(selected.plan)}).expect(200)
 expect((await owner.get('/api/goals')).body.contributions[0].goalId).toBe(b.id)
})

test('a voice deadline clarification updates the draft and still does not save the goal',async()=>{
 const db=openDatabase(':memory:',()=>now.getTime());dbs.push(db);const owner=request.agent(createApp(readConfig({}),undefined,undefined,()=>now,db)),id=crypto.randomUUID()
 const first=(await owner.post('/api/assistant/interpret').set('X-FinTrk-Conversation',id).send({text:'I want to save 50000 for vacation',source:'voice'}).expect(200)).body
 expect(first.status).toBe('clarification')
 const reply=(await owner.post('/api/assistant/interpret').set('X-FinTrk-Conversation',id).set('X-FinTrk-Conversation-Revision',String(first.conversation.revision)).send({text:'December 2027',source:'voice'}).expect(200)).body
 expect(reply.plan.candidates[0].after).toMatchObject({name:'vacation',targetPaise:5000000,endDate:'2027-12-31'})
 expect((await owner.get('/api/goals')).body.goals).toEqual([])
})

test('model planning extraction is amount-grounded, receives no financial history and never writes records',async()=>{
 const db=openDatabase(':memory:',()=>now.getTime());dbs.push(db)
 const intent={...parsePlanningCommand('Add 2000 to my emergency fund',now)!}
 const interpret=vi.fn(async()=>({clarification:null,transactions:[],query:null,correction:null,followUp:null,planning:intent}))
 const owner=request.agent(createApp(readConfig({GROQ_API_KEY:'test-only-key'}),undefined,interpret,()=>now,db)),item=goal({name:'emergency fund'})
 await owner.post('/api/goals').send(item).expect(201)
 const response=(await owner.post('/api/assistant/interpret').send({text:'Net savings allocation of 2000 for emergency fund'}).expect(200)).body
 expect(response.status).toBe('planning');expect(response.plan.contribution.amountPaise).toBe(200000)
 expect(interpret).toHaveBeenCalledTimes(1);expect(JSON.stringify(interpret.mock.calls)).not.toContain(item.id)
 intent.amountPaise=900000
 const invalid=(await owner.post('/api/assistant/interpret').send({text:'Net savings allocation of 2000 for emergency fund'}).expect(200)).body
 expect(invalid.status).toBe('clarification')
 expect((await owner.get('/api/goals')).body.contributions).toEqual([])
 expect((await owner.get('/api/transactions')).body).toEqual([])
})
