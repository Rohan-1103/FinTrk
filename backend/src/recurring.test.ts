import {afterEach,expect,test} from 'vitest'
import request from 'supertest'
import {type RecurringRule,type RecurringState,type RecurringChange,generateRecurring,nextRecurringDate,changeRecurringDraft,subscriptionSummary,validateRecurringRule} from '@fintrk/transactions/recurring'
import {calculateFinancials} from '@fintrk/transactions/financialCalculations'
import {parseRecurringCommand,recurringResponse} from './recurringInterpretation.ts'
import {createApp} from './app.ts'
import {readConfig} from './config.ts'
import {openDatabase,type TransactionDatabase} from './database.ts'
const now=new Date('2026-03-31T10:00:00Z')
const rule=(patch:Partial<RecurringRule>={}):RecurringRule=>({id:crypto.randomUUID(),description:'Rent',type:'expense',category:'Bills & Utilities',amountPaise:1000000,paymentMethod:'UPI',frequency:'monthly',startDate:'2026-01-31',nextDate:'2026-01-31',endDate:null,status:'active',subscription:false,sourceTransactionId:null,...patch})
const state=(rules:RecurringRule[]):RecurringState=>({rules,occurrences:[],hasMore:false})
const saved=(value:RecurringRule,expected:RecurringRule|null=null):RecurringChange=>({operation:'rule',rule:value,expected,confirmation:'SAVE_RECURRING_RULE',requestId:crypto.randomUUID()})
const databases:TransactionDatabase[]=[]
afterEach(()=>databases.splice(0).forEach(db=>db.close()))

test('monthly last-day clamping retains the original day and yearly leap anchors return on leap years',()=>{
 const monthly=rule();expect(nextRecurringDate(monthly,'2026-02-01')).toBe('2026-02-28');expect(nextRecurringDate(monthly,'2026-03-01')).toBe('2026-03-31')
 const leap=rule({frequency:'yearly',startDate:'2024-02-29',nextDate:'2024-02-29'})
 expect(nextRecurringDate(leap,'2025-01-01')).toBe('2025-02-28');expect(nextRecurringDate(leap,'2028-01-01')).toBe('2028-02-29')
 const end=rule({endDate:'2026-02-28'});expect(nextRecurringDate(end,'2026-03-01')).toBeNull()
})
test('daily and weekly dates, inclusive end dates and India midnight are exact',()=>{
 const daily=rule({frequency:'daily',startDate:'2026-03-30',nextDate:'2026-03-30',endDate:'2026-03-31'})
 expect(generateRecurring(state([daily]),new Date('2026-03-30T18:29:59Z')).occurrences.map(item=>item.dueDate)).toEqual(['2026-03-30'])
 expect(generateRecurring(state([daily]),new Date('2026-03-30T18:30:00Z')).occurrences.map(item=>item.dueDate)).toEqual(['2026-03-30','2026-03-31'])
 expect(generateRecurring(state([daily]),now).changes[0].rule.nextDate).toBeNull()
 const weekly=rule({frequency:'weekly',startDate:'2026-03-01',nextDate:'2026-03-01'})
 expect(generateRecurring(state([weekly]),now).occurrences.map(item=>item.dueDate)).toEqual(['2026-03-01','2026-03-08','2026-03-15','2026-03-22','2026-03-29'])
})
test('missed dates generate pending snapshots, never completed transactions; batching preserves every date',()=>{
 const daily=rule({frequency:'daily',startDate:'2026-01-01',nextDate:'2026-01-01'})
 const first=generateRecurring(state([daily]),now,20)
 expect(first.occurrences).toHaveLength(20);expect(first.hasMore).toBe(true)
 const next=generateRecurring({rules:first.changes.map(item=>item.rule),occurrences:first.occurrences,hasMore:true},now,200)
 expect([...first.occurrences,...next.occurrences]).toHaveLength(90);expect(next.hasMore).toBe(false)
 expect(first.occurrences.every(item=>item.status==='pending'&&item.transactionId===null&&item.draft.timePrecision==='day')).toBe(true)
 const overlap=generateRecurring({rules:[daily],occurrences:first.occurrences,hasMore:true},now,20)
 expect(overlap.occurrences).toEqual([])
})
test('pause/archive stop generation and resume catches missed dates without replacing earlier snapshots',()=>{
 const paused=rule({status:'paused'}),archived=rule({status:'archived'})
 expect(generateRecurring(state([paused,archived]),now).occurrences).toEqual([])
 const active={...paused,status:'active' as const};expect(generateRecurring(state([active]),now).occurrences).toHaveLength(3)
 expect(()=>validateRecurringRule({...active,frequency:'weekly'},active,true)).toThrow('Started schedules')
 expect(()=>validateRecurringRule({...active,nextDate:'2026-02-15'},active,true)).toThrow('anchored')
})
test('draft edits stay pending and skip/cancel remain terminal; explicit completion uses the edited amount',()=>{
 const pending=generateRecurring(state([rule()]),now).occurrences[0]
 const edit=changeRecurringDraft({operation:'edit',requestId:crypto.randomUUID(),confirmation:'CHANGE_RECURRING_DRAFT',expected:pending,draft:{...pending.draft,amountPaise:900000}},now)
 expect(edit).toMatchObject({status:'pending',transactionId:null,draft:{amountPaise:900000}})
 const confirmed=changeRecurringDraft({operation:'confirm',requestId:crypto.randomUUID(),confirmation:'CHANGE_RECURRING_DRAFT',expected:edit},now)
 expect(confirmed).toMatchObject({status:'confirmed',transactionId:pending.draft.id,draft:{amountPaise:900000}})
 for(const operation of ['skip','cancel'] as const)expect(changeRecurringDraft({operation,requestId:crypto.randomUUID(),confirmation:'CHANGE_RECURRING_DRAFT',expected:pending},now).status).toBe(operation==='skip'?'skipped':'cancelled')
 expect(()=>changeRecurringDraft({operation:'confirm',requestId:crypto.randomUUID(),confirmation:'CHANGE_RECURRING_DRAFT',expected:confirmed},now)).toThrow('already resolved')
})
test('subscription summary uses only active explicitly designated expense rules and exact calendar charges',()=>{
 const a=rule({subscription:true,nextDate:'2026-03-31'}),b=rule({type:'income',category:'Salary'}),c=rule({subscription:true,status:'paused'})
 const value=subscriptionSummary([a,b,c,rule()],now)
 expect(value).toMatchObject({amountPaise:1000000,count:1,start:'2026-03-31',end:'2026-04-29'})
 expect(value.subscriptions).toHaveLength(1)
 const generated=generateRecurring(state([a]),now)
 expect(subscriptionSummary(generated.changes.map(item=>item.rule),now,generated.occurrences)).toMatchObject({count:1,amountPaise:1000000})
})
test('SQLite unique occurrences, receipts and actual transaction insertion remain atomic and owner-scoped',()=>{
 const db=openDatabase(':memory:',()=>now.getTime());databases.push(db);db.createGuest('one');db.createGuest('two')
 const a=rule();db.changeRecurring('one',saved(a));const first=db.syncRecurring('one');expect(first.occurrences).toHaveLength(3)
 expect(db.syncRecurring('one').occurrences).toEqual(first.occurrences);expect(db.list('one')).toEqual([])
 const expected=first.occurrences[0],change:RecurringChange={operation:'confirm',requestId:crypto.randomUUID(),confirmation:'CHANGE_RECURRING_DRAFT',expected}
 db.changeRecurring('one',change);db.changeRecurring('one',change)
 expect(db.list('one')).toHaveLength(1)
 expect(()=>db.changeRecurring('one',{...change,requestId:crypto.randomUUID()})).toThrow('changed or was resolved')
 expect(()=>db.changeRecurring('two',change)).toThrow('not found')
 db.remove('one',expected.draft.id);db.syncRecurring('one');expect(db.list('one')).toEqual([])
 expect(db.recurringState('one').occurrences[0].status).toBe('confirmed')
 db.resetGuest('one');expect(db.recurringState('one').rules).toEqual([])
})
test('changing future rule values preserves existing drafts; stale occurrence and rule confirmations fail',()=>{
 const db=openDatabase(':memory:',()=>now.getTime());databases.push(db);db.createGuest('one');const a=rule()
 db.changeRecurring('one',saved(a));const first=db.syncRecurring('one'),before=first.rules[0]
 db.changeRecurring('one',saved({...before,amountPaise:800000},before))
 expect(db.recurringState('one').occurrences[0].draft.amountPaise).toBe(1000000)
 expect(()=>db.changeRecurring('one',saved({...before,description:'New rent'},before))).toThrow('changed')
 const occurrence=first.occurrences[0]
 db.changeRecurring('one',{operation:'edit',confirmation:'CHANGE_RECURRING_DRAFT',requestId:crypto.randomUUID(),expected:occurrence,draft:{...occurrence.draft,amountPaise:700000}})
 expect(()=>db.changeRecurring('one',{operation:'confirm',confirmation:'CHANGE_RECURRING_DRAFT',requestId:crypto.randomUUID(),expected:occurrence})).toThrow('changed')
})
test('HTTP conversion does not duplicate or modify the source transaction, and pending income never enters actual metrics',async()=>{
 const db=openDatabase(':memory:',()=>now.getTime());databases.push(db);const owner=request.agent(createApp(readConfig({}),undefined,undefined,()=>now,db)),other=request.agent(createApp(readConfig({}),undefined,undefined,()=>now,db))
 const source={id:crypto.randomUUID(),type:'income',description:'Salary',category:'Salary',amountPaise:100000,paymentMethod:'Bank Transfer',dateTime:'2026-03-01T12:00:00Z',source:'manual'}
 await owner.post('/api/transactions').send(source).expect(201)
 const a=rule({type:'income',category:'Salary',sourceTransactionId:source.id})
 await owner.post('/api/recurring/change').send({...saved(a),confirmation:'yes'}).expect(400)
 await other.post('/api/recurring/change').send(saved(a)).expect(404)
 await owner.post('/api/recurring/change').send(saved(a)).expect(200)
 const drafts=(await owner.post('/api/recurring/sync').send({}).expect(200)).body
 expect(drafts.occurrences).toHaveLength(3)
 expect((await owner.get('/api/transactions')).body).toEqual([source])
 expect(calculateFinancials((await owner.get('/api/transactions')).body,{start:'2026-03-01',end:'2026-03-31'},now).totalIncomePaise).toBe(100000)
 expect((await other.get('/api/recurring')).body.rules).toEqual([])
})
test('voice creates a reviewable anchored rule, retrieves saved rules and invalidates old confirmation after a revised command',async()=>{
 const db=openDatabase(':memory:',()=>now.getTime());databases.push(db);const owner=request.agent(createApp(readConfig({}),undefined,undefined,()=>now,db)),id=crypto.randomUUID()
 const first=(await owner.post('/api/assistant/interpret').set('X-FinTrk-Conversation',id).send({text:'My rent is 10000 every month on the first.',source:'voice'}).expect(200)).body
 expect(first.status).toBe('recurring');const proposed=first.recurring.proposedRule
 expect(proposed).toMatchObject({description:'rent',amountPaise:1000000,frequency:'monthly',nextDate:'2026-04-01',subscription:false})
 expect((await owner.get('/api/recurring')).body.rules).toEqual([])
 const mutation={...saved(proposed),conversation:{id,revision:first.conversation.revision}}
 await owner.post('/api/recurring/change').send(mutation).expect(200)
 const query=(await owner.post('/api/assistant/interpret').set('X-FinTrk-Conversation',id).set('X-FinTrk-Conversation-Revision',String(first.conversation.revision)).send({text:'Show my recurring rules'}).expect(200)).body
 expect(query.recurring.rules).toHaveLength(1)
 await owner.post('/api/recurring/change').send({...mutation,requestId:crypto.randomUUID()}).expect(409)
 expect((await owner.get('/api/transactions')).body).toEqual([])
})
test('simple recurring income and explicit subscriptions use supported extraction without fabricated methods',()=>{
 const salary=recurringResponse(parseRecurringCommand('My salary is 50000 every month',now)!,[],now).proposedRule!
 expect(salary).toMatchObject({type:'income',amountPaise:5000000,paymentMethod:'Unspecified',subscription:false})
 const subscription=recurringResponse(parseRecurringCommand('My streaming subscription is 500 every month',now)!,[],now).proposedRule!
 expect(subscription.subscription).toBe(true)
 expect(()=>parseRecurringCommand('I paid rent 10000 every month',now)).toThrow('recorded once')
})


test.each([
 ['daily','2026-03-29',['2026-03-29','2026-03-30','2026-03-31']],
 ['weekly','2026-03-15',['2026-03-15','2026-03-22','2026-03-29']],
 ['monthly','2026-01-31',['2026-01-31','2026-02-28','2026-03-31']],
 ['yearly','2024-02-29',['2024-02-29','2025-02-28','2026-02-28']],
] as const)('reviewed %s backfill commits every due historical transaction once and leaves no future entries',(frequency,startDate,dates)=>{
 const db=openDatabase(':memory:',()=>now.getTime());databases.push(db);const owner='a'.repeat(64);db.createGuest(owner)
 const item=rule({frequency,startDate,nextDate:startDate}),input={...saved(item),history:{choice:'backfill' as const,throughDate:'2026-03-31',count:dates.length}}
 const result=db.changeRecurring(owner,input)
 expect(db.list(owner).map(item=>item.dateTime.slice(0,10))).toEqual(dates)
 expect(result.occurrences.every(item=>item.status==='confirmed')).toBe(true)
 expect(result.rules[0].nextDate!>'2026-03-31').toBe(true)
 db.changeRecurring(owner,input);db.syncRecurring(owner)
 expect(db.list(owner)).toHaveLength(dates.length)
 expect(()=>db.changeRecurring(owner,{...input,history:{...input.history,count:1}})).toThrow('Conflicting recurring')
 expect(db.list(owner)).toHaveLength(dates.length)
})

test('backfill excludes the linked original, rejects a changed count atomically, and never selects another owner source',()=>{
 const db=openDatabase(':memory:',()=>now.getTime());databases.push(db);const owner='a'.repeat(64),other='b'.repeat(64);db.createGuest(owner);db.createGuest(other)
 const item=rule({frequency:'daily',startDate:'2026-03-29',nextDate:'2026-03-29'})
 const source={id:crypto.randomUUID(),type:item.type,amountPaise:item.amountPaise,description:item.description,category:item.category,paymentMethod:item.paymentMethod,dateTime:'2026-03-29T12:00:00+05:30',source:'manual' as const}
 db.insertBatch(owner,[source],'original')
 const input={...saved({...item,sourceTransactionId:source.id}),history:{choice:'backfill' as const,throughDate:'2026-03-31',count:3}}
 expect(()=>db.changeRecurring(owner,input)).toThrow('number of previous transactions changed')
 expect(db.recurringState(owner).rules).toEqual([]);expect(db.list(owner)).toEqual([source])
 expect(()=>db.changeRecurring(other,{...input,history:{...input.history,count:2}})).toThrow('Source transaction not found')
 const result=db.changeRecurring(owner,{...input,history:{...input.history,count:2}})
 expect(db.list(owner)).toHaveLength(3);expect(result.occurrences.find(item=>item.dueDate==='2026-03-29')?.transactionId).toBe(source.id)
})

test('only-from-now-on creates no historical transactions; stale-day confirmations and false counts are rejected',()=>{
 const db=openDatabase(':memory:',()=>now.getTime());databases.push(db);const owner='a'.repeat(64);db.createGuest(owner)
 const input={...saved(rule()),history:{choice:'future' as const,throughDate:'2026-03-31',count:0}}
 expect(()=>db.changeRecurring(owner,{...input,history:{...input.history,throughDate:'2026-03-30'}})).toThrow('date changed')
 expect(()=>db.changeRecurring(owner,{...input,history:{...input.history,count:3}})).toThrow('number of previous transactions changed')
 const result=db.changeRecurring(owner,input)
 expect(db.list(owner)).toEqual([]);expect(result.occurrences).toEqual([]);expect(result.rules[0].nextDate).toBe('2026-03-31')
 expect(db.syncRecurring(owner).occurrences.map(item=>item.dueDate)).toEqual(['2026-03-31']);expect(db.list(owner)).toEqual([])
})

test('an ended historical rule can be backfilled without generating future drafts',()=>{
 const db=openDatabase(':memory:',()=>now.getTime());databases.push(db);db.createGuest('ended')
 const input={...saved(rule({frequency:'daily',startDate:'2026-03-01',endDate:'2026-03-03',nextDate:null})),history:{choice:'backfill' as const,throughDate:'2026-03-31',count:3}}
 const state=db.changeRecurring('ended',input)
 expect(state.rules[0].nextDate).toBeNull();expect(db.list('ended')).toHaveLength(3)
 expect(db.syncRecurring('ended').occurrences).toHaveLength(3)
})

test('oversized backfills fail visibly and leave the rule and transactions untouched',()=>{
 const db=openDatabase(':memory:',()=>now.getTime());databases.push(db);db.createGuest('limit')
 const input={...saved(rule({frequency:'daily',startDate:'2000-01-01',nextDate:'2000-01-01'})),history:{choice:'backfill' as const,throughDate:'2026-03-31',count:5000}}
 expect(()=>db.changeRecurring('limit',input)).toThrow('5,000')
 expect(db.list('limit')).toEqual([]);expect(db.recurringState('limit').rules).toEqual([])
})
