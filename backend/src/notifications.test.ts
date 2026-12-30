import {afterEach,expect,test} from 'vitest'
import request from 'supertest'
import {randomUUID} from 'node:crypto'
import {defaultNotificationPreferences,notificationPreferencesSchema,evaluateAlerts,mergeAlerts,unreadNotificationCount,financialNotificationSchema,type AlertSource} from '@fintrk/transactions/notifications'
import {type Transaction,type Goal} from '@fintrk/transactions'
import {type RecurringRule,generateRecurring} from '@fintrk/transactions/recurring'
import {openDatabase,type TransactionDatabase,DatabaseNotFound,DatabaseConflict} from './database.ts'
import {createApp} from './app.ts'
import {readConfig} from './config.ts'
const now=new Date('2026-12-10T15:00:00Z')
const expense=(amountPaise=80000,patch:Partial<Transaction>={}):Transaction=>({id:randomUUID(),type:'expense',description:'Food',amountPaise,category:'Food & Drink',paymentMethod:'UPI',dateTime:'2026-12-10T10:00:00Z',source:'manual',...patch})
const budget=(patch:Partial<Goal>={}):Goal=>({id:randomUUID(),name:'Food budget',type:'spending',targetPaise:100000,period:'monthly',startDate:'2026-12-01',endDate:'2026-12-31',category:'Food & Drink',...patch})
const source=(patch:Partial<AlertSource>={}):AlertSource=>({records:[],goals:{goals:[],contributions:[]},recurring:{rules:[],occurrences:[],hasMore:false},preferences:structuredClone(defaultNotificationPreferences),...patch})
const thresholds=(value:AlertSource,date=now)=>evaluateAlerts(value,date).filter(item=>item.type.startsWith('budget'))
const databases:TransactionDatabase[]=[]
afterEach(()=>databases.splice(0).forEach(db=>db.close()))
const database=()=>{const db=openDatabase(':memory:',()=>now.getTime());databases.push(db);db.createGuest('owner');db.createGuest('other');return db}

test('configured exact thresholds and strict exceeded boundary use net saved expenses; deleted and pending records are excluded',()=>{
 const b=budget(),value=source({goals:{goals:[b],contributions:[]},records:[expense(79999)]})
 expect(thresholds(value)).toEqual([])
 value.records=[expense(80000)];expect(thresholds(value).map(item=>item.key)).toEqual([`budget-threshold:${b.id}:2026-12-01:80`])
 value.records=[expense(100000)];expect(thresholds(value).map(item=>item.type)).toEqual(['budget_threshold','budget_threshold'])
 value.records=[expense(100001)];expect(thresholds(value).map(item=>item.type)).toEqual(['budget_threshold','budget_threshold','budget_exceeded'])
 value.preferences.budgetThresholds=[29];value.goals.goals=[{...b,targetPaise:100}];value.records=[expense(29)];expect(thresholds(value)).toHaveLength(1) // Avoid 29/100*100 rounding below 29.
 value.preferences.budgetThresholds=[80,90];value.goals.goals=[b]
 value.records=[expense(200000,{deletedAt:'2026-12-10T11:00:00Z'})];expect(thresholds(value)).toEqual([])
 value.preferences.budgetThresholds=[50];value.records=[expense(50000)];expect(thresholds(value)[0].title).toContain('50%')
})

test('partial refunds, corrections, categories, rollover and period boundaries recompute deterministic eligibility',()=>{
 const item=expense(110000),b=budget(),value=source({records:[item],goals:{goals:[b],contributions:[]}})
 expect(thresholds(value)).toHaveLength(3)
 value.records.push(expense(40000,{refundOf:item.id}));expect(thresholds(value)).toEqual([])
 value.records=[{...item,amountPaise:60000}];expect(thresholds(value)).toEqual([])
 value.records=[expense(100000,{category:'Transport'})];expect(thresholds(value)).toEqual([])
 value.goals.goals=[budget({budget:{repeat:true,rollover:true,activeUntil:null,archivedOn:null},startDate:'2026-11-01',endDate:'2026-11-30'})];value.records=[expense(100000)]
 expect(thresholds(value)).toEqual([]) // Unspent November doubles December's availability.
 expect(thresholds(source({records:[item],goals:{goals:[b],contributions:[]}}),new Date('2026-12-31T18:30:00Z'))).toEqual([])
 expect(thresholds(source({records:[item],goals:{goals:[{...b,archivedOn:'2026-12-10'}],contributions:[]}}))).toEqual([])
})

test('merge deduplicates retries and preserves read/dismiss/claim history across resolution and reactivation',()=>{
 const value=source({records:[expense()],goals:{goals:[budget()],contributions:[]}}),candidates=thresholds(value)
 const first=mergeAlerts([],candidates,now);expect(unreadNotificationCount(first)).toBe(1)
 first[0].state='dismissed';first[0].browserClaimed=true
 const second=mergeAlerts(first,candidates,new Date(now.getTime()+60000));expect(second).toHaveLength(1);expect(second[0]).toEqual(first[0])
 const resolved=mergeAlerts(second,[],now);expect(resolved[0].active).toBe(false);expect(unreadNotificationCount(resolved)).toBe(0)
 const restored=mergeAlerts(resolved,candidates,now);expect(restored[0]).toMatchObject({active:true,state:'dismissed',browserClaimed:true,createdAt:first[0].createdAt})
 expect(financialNotificationSchema.parse(restored[0])).toEqual(restored[0])
})

test('every alert preference gates its type; settings validation and normalization reject invalid times and bounds',()=>{
 const prefs=notificationPreferencesSchema.parse({...defaultNotificationPreferences,budgetThresholds:[90,80,90]});expect(prefs.budgetThresholds).toEqual([80,90])
 for(const patch of [{budgetThresholds:[100]},{dailyTime:'25:00'},{upcomingDays:0},{goalDeadlineDays:91}])expect(notificationPreferencesSchema.safeParse({...prefs,...patch}).success).toBe(false)
 const value=source({records:[expense(120000)],goals:{goals:[budget()],contributions:[]}})
 for(const key of Object.keys(value.preferences.enabled) as (keyof typeof value.preferences.enabled)[])value.preferences.enabled[key]=false
 expect(evaluateAlerts(value,now)).toEqual([])
})

test('recurring upcoming and pending occurrences have distinct stable identities, truthful language and exact navigation',()=>{
 const rule:RecurringRule={id:randomUUID(),description:'Rent',amountPaise:1000000,type:'expense',category:'Bills & Utilities',paymentMethod:'UPI',frequency:'monthly',startDate:'2026-12-10',nextDate:'2026-12-10',endDate:null,status:'active',subscription:true,sourceTransactionId:null}
 const value=source({recurring:{rules:[rule],occurrences:[],hasMore:false}})
 expect(evaluateAlerts(value,now)).toEqual([expect.objectContaining({type:'recurring_upcoming',href:`/goals#recurring-rule-${rule.id}`,body:expect.stringContaining('not a completed')})])
 const generated=generateRecurring(value.recurring,now);value.recurring={rules:generated.changes.map(item=>item.rule),occurrences:generated.occurrences,hasMore:false}
 expect(evaluateAlerts(value,now)).toEqual([expect.objectContaining({type:'recurring_pending',href:'/goals#recurring-plans'})])
 value.recurring.occurrences[0].status='skipped';expect(evaluateAlerts(value,now)).toEqual([])
})

test('goal deadlines include the final day, allocations and withdrawals determine completion without bank balance claims',()=>{
 const goal=budget({type:'savings',period:'custom',name:'Vacation',category:null,endDate:'2026-12-17'}),value=source({goals:{goals:[goal],contributions:[]}})
 expect(evaluateAlerts(value,now)).toEqual([expect.objectContaining({type:'goal_deadline',href:`/goals#goal-${goal.id}`})])
 value.goals.contributions=[{id:randomUUID(),goalId:goal.id,amountPaise:100000,date:'2026-12-10'}]
 const completed=evaluateAlerts(value,now);expect(completed[0]).toMatchObject({type:'goal_completed',body:expect.stringContaining('not a verified bank balance')})
 value.goals.contributions.push({id:randomUUID(),goalId:goal.id,amountPaise:1,date:'2026-12-10',direction:'withdrawal'});expect(evaluateAlerts(value,now)[0].type).toBe('goal_deadline')
 value.goals.goals[0]={...goal,endDate:'2026-12-18'};expect(evaluateAlerts(value,now)).toEqual([])
})

test('weekly/monthly summaries use completed Monday/calendar India periods and actual income/refunds without empty spam',()=>{
 const value=source({records:[expense(90000,{dateTime:'2026-12-06T18:29:59Z'}),expense(100000,{type:'income',category:'Salary',dateTime:'2026-11-30T18:29:59Z'})]})
 const alerts=evaluateAlerts(value,now)
 expect(alerts.map(item=>item.type)).toEqual(['weekly_summary','monthly_summary'])
 expect(alerts[0]).toMatchObject({href:'/insights?start=2026-11-30&end=2026-12-06',body:expect.stringContaining('900.00')})
 expect(alerts[1]).toMatchObject({href:'/insights?start=2026-11-01&end=2026-11-30',body:expect.stringContaining('1,000.00')})
 expect(evaluateAlerts(source(),now)).toEqual([])
})

test('daily reminders use India time, one occurrence per day and do not treat income or refunds as logged expenses',()=>{
 const value=source();value.preferences.enabled.daily_logging=true
 expect(evaluateAlerts(value,new Date('2026-12-10T14:29:59Z'))).toEqual([])
 expect(evaluateAlerts(value,new Date('2026-12-10T14:30:00Z'))[0]).toMatchObject({key:'daily-logging:2026-12-10',href:'/transactions'})
 value.records=[expense(100,{type:'income',category:'Salary'})];expect(evaluateAlerts(value,now)).toHaveLength(1)
 value.records.push(expense());expect(evaluateAlerts(value,now)).toEqual([])
})

test('SQLite persists states and settings, isolates owners, deduplicates delivery, rejects stale preference writes and clears guest data',()=>{
 const db=database(),prefs={...structuredClone(defaultNotificationPreferences),browserDelivery:true},item=expense()
 db.createGoal('owner',budget());db.insertBatch('owner',[item],'notification-fixture')
 let state=db.saveNotificationPreferences('owner',defaultNotificationPreferences,prefs);expect(state.items).toHaveLength(1)
 const key=state.items[0].key
 expect(db.changeNotification('owner',key,'claim').claimed).toBe(true);expect(db.changeNotification('owner',key,'claim').claimed).toBe(false)
 db.changeNotification('owner',key,'read');expect(unreadNotificationCount(db.evaluateNotifications('owner').items)).toBe(0)
 db.changeNotification('owner',key,'unread');expect(unreadNotificationCount(db.notificationState('owner').items)).toBe(1)
 db.changeNotification('owner',key,'dismiss');db.update('owner',item.id,{amountPaise:100});db.evaluateNotifications('owner');db.update('owner',item.id,{amountPaise:80000});state=db.evaluateNotifications('owner')
 expect(state.items).toHaveLength(1);expect(state.items[0]).toMatchObject({state:'dismissed',active:true,browserClaimed:true})
 expect(db.evaluateNotifications('other').items).toEqual([]);expect(()=>db.changeNotification('other',key,'read')).toThrow(DatabaseNotFound)
 expect(()=>db.saveNotificationPreferences('owner',defaultNotificationPreferences,prefs)).toThrow(DatabaseConflict)
 db.resetGuest('owner');expect(db.notificationState('owner')).toEqual({preferences:defaultNotificationPreferences,items:[]})
})

test('HTTP notification routes validate settings, scope cookies, handle states and expose no arbitrary destinations',async()=>{
 const db=database(),app=createApp(readConfig({}),undefined,undefined,()=>now,db),a=request.agent(app),b=request.agent(app)
 expect((await a.get('/api/notifications')).body).toEqual({preferences:defaultNotificationPreferences,items:[]})
 const response=await a.post('/api/notifications/preferences').send({expected:defaultNotificationPreferences,preferences:{...defaultNotificationPreferences,enabled:{...defaultNotificationPreferences.enabled,daily_logging:true},dailyTime:'00:00'}}).expect(200)
 const key=response.body.items[0].key
 await b.post('/api/notifications/state').send({key,action:'read'}).expect(404)
 await a.post('/api/notifications/state').send({key,action:'read'}).expect(200)
 expect((await a.post('/api/notifications/evaluate').send({}).expect(200)).body.items[0].state).toBe('read')
 await a.post('/api/notifications/state').send({key,action:'execute',href:'https://malicious.test'}).expect(400)
 await a.post('/api/notifications/preferences').send({expected:defaultNotificationPreferences,preferences:{}}).expect(400)
})

test('Android claims share a receipt across devices without enabling browser delivery',async()=>{
 const db=database(),app=createApp(readConfig({}),undefined,undefined,()=>now,db),owner=request.agent(app),other=request.agent(app)
 const prefs=structuredClone(defaultNotificationPreferences)
 prefs.enabled.daily_logging=true;prefs.dailyTime='00:00'
 const saved=(await owner.post('/api/notifications/preferences').send({expected:defaultNotificationPreferences,preferences:prefs}).expect(200)).body
 const key=saved.items[0].key
 expect((await owner.post('/api/notifications/state').send({key,action:'claim'})).body.claimed).toBe(false)
 const claims=await Promise.all([1,2].map(()=>owner.post('/api/notifications/state').send({key,action:'claimAndroid'}).expect(200)))
 expect(claims.filter(response=>response.body.claimed)).toHaveLength(1)
 expect(claims[0].body.state.preferences.browserDelivery).toBe(false)
 await other.post('/api/notifications/state').send({key,action:'claimAndroid'}).expect(404)
 await owner.post('/api/notifications/preferences').send({expected:prefs,preferences:{...prefs,browserDelivery:true}}).expect(200)
 expect((await owner.post('/api/notifications/state').send({key,action:'claim'})).body.claimed).toBe(false)
})


test('new budget periods and reminder dates get new keys without generating an unlimited historical backlog',()=>{
 const b=budget({budget:{repeat:true,rollover:false,activeUntil:null,archivedOn:null}}),value=source({records:[expense(),expense(80000,{dateTime:'2027-01-01T12:00:00Z'})],goals:{goals:[b],contributions:[]}})
 const december=thresholds(value),january=thresholds(value,new Date('2027-01-01T18:29:59Z'))
 expect(december[0].key).toContain('2026-12-01:80');expect(january[0].key).toContain('2027-01-01:80')
 const prefs=source();prefs.preferences.enabled.daily_logging=true
 const first=evaluateAlerts(prefs,now),second=evaluateAlerts(prefs,new Date('2026-12-11T15:00Z'))
 expect(first[0].key).not.toBe(second[0].key);expect(second).toHaveLength(1)
 const goal=budget({type:'savings',category:null,period:'custom',endDate:'2026-12-10'}),deadline=source({goals:{goals:[goal],contributions:[]}})
 expect(evaluateAlerts(deadline,now)[0].type).toBe('goal_deadline');expect(evaluateAlerts(deadline,new Date('2026-12-10T18:30Z'))).toEqual([])
})
