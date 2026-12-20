import {afterEach,expect,test,vi} from 'vitest'
import {cacheAccountValue,cachedAccountValue,discardPendingOperation,enqueueOperation,eraseOfflineAccount,lockOfflineAccount,offlineStatus,pendingOperations,restoreOfflineAccount,setOfflineAccount,synchronizeOffline} from './offlineStorage'
import {guestRequest,GuestRequestTimeout} from './guestApi'
import {saveTransaction,deleteTransaction,refreshTransactions,invalidateTransactions,loadTransactions} from './transactionStorage'
import {localFinancialCommand} from './localCommands'
import type {Transaction} from './transactionModel'

const user=()=>({id:crypto.randomUUID(),email:'rohangoswami1134@gmail.com'})
const record=():Transaction=>({id:crypto.randomUUID(),type:'expense',amountPaise:12500,description:'Offline lunch',category:'Food & Drink',paymentMethod:'UPI',dateTime:'2026-12-12T12:00:00.000Z',source:'manual'})
const connection=(online:boolean)=>vi.spyOn(navigator,'onLine','get').mockReturnValue(online)
afterEach(()=>{setOfflineAccount(null);vi.restoreAllMocks()})

test('logout lock hides cached financial data and pending operations until verified online sign-in unlocks them',async()=>{
 const identity=user(),item=record();setOfflineAccount(identity);connection(false)
 await cacheAccountValue('transactions',[]);await enqueueOperation({operationId:crypto.randomUUID(),kind:'create',transaction:item})
 await lockOfflineAccount(identity.id);setOfflineAccount(null)
 // A stale local account selector alone cannot reopen a signed-out cache.
 setOfflineAccount(identity)
 await expect(cachedAccountValue('transactions')).rejects.toThrow('Sign in online')
 await expect(pendingOperations()).rejects.toThrow('Sign in online')
 await expect(cacheAccountValue('transactions',[item],identity.id)).rejects.toThrow('Sign in online')
 await expect(enqueueOperation({operationId:crypto.randomUUID(),kind:'create',transaction:record()})).rejects.toThrow('Sign in online')
 await lockOfflineAccount(identity.id,false)
 expect(await pendingOperations()).toHaveLength(1);expect(await cachedAccountValue('transactions')).toEqual([item])
})

test('offline create, edit and delete are durable before returning and recover after losing memory',async()=>{
 const identity=user(),item=record();setOfflineAccount(identity);connection(false)
 await cacheAccountValue('transactions',[])
 await refreshTransactions()
 expect(await saveTransaction(item)).toEqual([item])
 await saveTransaction({...item,amountPaise:15000})
 expect(await pendingOperations()).toHaveLength(2)
 // A restarted app has no in-memory transaction snapshot; only IndexedDB and
 // the prior account selector remain. The browser reload case is covered in e2e.
 invalidateTransactions();setOfflineAccount(null);setOfflineAccount(identity)
 await refreshTransactions()
 expect(loadTransactions()).toEqual([{...item,amountPaise:15000}])
 expect(localFinancialCommand('total expenses',loadTransactions())).toContain('150')
 await deleteTransaction(item.id)
 expect(await cachedAccountValue('transactions')).toEqual([])
 expect(await pendingOperations()).toHaveLength(3)
})

test('temporary failure retains queue; retry reuses operation ID and acknowledges only committed operations',async()=>{
 const identity=user(),item=record();setOfflineAccount(identity);const online=connection(false)
 await cacheAccountValue('transactions',[])
 const op={operationId:crypto.randomUUID(),kind:'create' as const,transaction:item}
 await enqueueOperation(op)
 let fail=true
 const applied=new Set<string>(),requests:string[]=[]
 vi.stubGlobal('fetch',vi.fn(async(url,options)=>{
   if(String(url).endsWith('/auth/session'))return Response.json({user:identity})
   const body=JSON.parse(options.body);requests.push(body.operationId);applied.add(body.operationId)
   if(fail)throw new TypeError('Response lost after commit')
   return Response.json([item])
 }))
 online.mockReturnValue(true)
 await synchronizeOffline()
 expect(await pendingOperations()).toEqual([op]);expect(offlineStatus().failure).toContain('preserved')
 fail=false;await synchronizeOffline()
 expect(requests).toEqual([op.operationId,op.operationId]);expect(applied.size).toBe(1)
 expect(await pendingOperations()).toEqual([]);expect(await cachedAccountValue('transactions')).toEqual([item])
 expect(offlineStatus().failure).toBe('')
})

test('a successful same-account check clears a stale failure even when no operations are pending',async()=>{
 const identity=user();setOfflineAccount(identity);connection(true)
 vi.stubGlobal('fetch',vi.fn().mockRejectedValueOnce(new DOMException('signal is aborted without reason','AbortError')).mockResolvedValue(Response.json({user:identity})))
 await synchronizeOffline()
 expect(offlineStatus().failure).toContain('Synchronization failed')
 expect(await pendingOperations()).toEqual([])
 await synchronizeOffline()
 expect(offlineStatus()).toMatchObject({failure:'',pending:0,syncing:false})
})

test('account verification has a bounded 45-second deadline and replaces raw abort errors',async()=>{
 const timers=vi.spyOn(window,'setTimeout')
 const fetch=vi.fn((_url,options:RequestInit)=>new Promise<Response>((_resolve,reject)=>options.signal!.addEventListener('abort',()=>reject(options.signal!.reason),{once:true})))
 vi.stubGlobal('fetch',fetch)
 const request=guestRequest('/auth/session').catch(error=>error)
 await vi.waitFor(()=>expect(fetch).toHaveBeenCalledTimes(1))
 const deadline=timers.mock.calls.find(([,delay])=>delay===45_000)
 expect(deadline).toBeDefined()
 ;(deadline![0] as ()=>void)()
 const error=await request
 expect(error).toBeInstanceOf(GuestRequestTimeout)
 if(!(error instanceof GuestRequestTimeout))throw new Error('Expected a request timeout')
 expect(error.message).toContain('Account verification timed out')
 expect(error.message).not.toContain('signal is aborted')
})

test('timed-out sync retains the committed-but-unacknowledged operation and retries its exact ID',async()=>{
 const identity=user(),item=record();setOfflineAccount(identity);const online=connection(false)
 const op={operationId:crypto.randomUUID(),kind:'create' as const,transaction:item}
 await cacheAccountValue('transactions',[]);await enqueueOperation(op)
 const timers=vi.spyOn(window,'setTimeout'),attempts:string[]=[],committed=new Set<string>()
 let fail=true
 vi.stubGlobal('fetch',vi.fn(async(url,options)=>{
  if(String(url).endsWith('/auth/session'))return Response.json({user:identity})
  const operation=JSON.parse(options.body);attempts.push(operation.operationId);committed.add(operation.operationId)
  if(!fail)return Response.json([item])
  return new Promise<Response>((_resolve,reject)=>(options.signal as AbortSignal).addEventListener('abort',()=>reject(options.signal.reason),{once:true}))
 }))
 online.mockReturnValue(true);const first=synchronizeOffline()
 await vi.waitFor(()=>expect(attempts).toHaveLength(1))
 const deadline=timers.mock.calls.find(([,delay])=>delay===60_000)
 expect(deadline).toBeDefined()
 ;(deadline![0] as ()=>void)()
 await first
 expect(offlineStatus().failure).toContain('Transaction synchronization timed out')
 expect(await pendingOperations()).toEqual([op])
 expect(await cachedAccountValue('transactions')).toEqual([item])
 fail=false;await synchronizeOffline()
 expect(attempts).toEqual([op.operationId,op.operationId]);expect(committed.size).toBe(1)
 expect(await pendingOperations()).toEqual([]);expect(offlineStatus().failure).toBe('')
})

test('different authenticated account cannot flush or view another account cache; logout isolates pending data',async()=>{
 const a=user(),b=user(),item=record();setOfflineAccount(a);const online=connection(false)
 await cacheAccountValue('transactions',[item]);await cacheAccountValue('goals',{goals:[],contributions:[]});await cacheAccountValue('profile',{displayName:'Private',voiceLanguage:'Automatic'})
 await enqueueOperation({operationId:crypto.randomUUID(),kind:'update',id:item.id,patch:{amountPaise:9000}})
 setOfflineAccount(null);expect(restoreOfflineAccount()).toBeNull();expect(await pendingOperations()).toEqual([])
 setOfflineAccount(b);expect(await cachedAccountValue('profile')).toBeUndefined();expect(await cachedAccountValue('transactions')).toEqual([])
 setOfflineAccount(a)
 const fetch=vi.fn(async()=>Response.json({user:b}));vi.stubGlobal('fetch',fetch);online.mockReturnValue(true)
 await synchronizeOffline();expect(fetch).toHaveBeenCalledTimes(1);expect(await pendingOperations()).toHaveLength(1)
 expect(offlineStatus().failure).toContain('original account')
 await eraseOfflineAccount(a.id);expect(await cachedAccountValue('profile')).toBeUndefined();expect(await pendingOperations()).toEqual([])
})

test('deleted-record conflict is visible and preserves pending transaction and all later operations',async()=>{
 const identity=user(),item=record();setOfflineAccount(identity);const online=connection(false)
 await cacheAccountValue('transactions',[item])
 await enqueueOperation({operationId:crypto.randomUUID(),kind:'update',id:item.id,patch:{amountPaise:20000}})
 await enqueueOperation({operationId:crypto.randomUUID(),kind:'create',transaction:record()})
 vi.stubGlobal('fetch',vi.fn(async(url)=>String(url).endsWith('/auth/session')?Response.json({user:identity}):Response.json({error:'Record not found.'},{status:404})))
 online.mockReturnValue(true);await synchronizeOffline()
 expect(offlineStatus().failure).toContain('conflict');expect(await pendingOperations()).toHaveLength(2)
 expect((await cachedAccountValue('transactions') as Transaction[])[0].amountPaise).toBe(20000)
})

test('unsupported local commands explain cloud limitations and never fabricate an answer',()=>{
 expect(()=>localFinancialCommand('predict my future spending',[])).toThrow('hosted AI require a connection')
})

test('successful synchronized goals and preferences are cached and account-scoped for offline reads',async()=>{
 const identity=user();setOfflineAccount(identity);const online=connection(true)
 const goals={goals:[],contributions:[]},profile={displayName:'Private profile',voiceLanguage:'Automatic'}
 vi.stubGlobal('fetch',vi.fn(async url=>Response.json(String(url).includes('goals')?goals:profile)))
 expect(await guestRequest('/goals')).toEqual(goals)
 expect(await guestRequest('/profile',{method:'PATCH',body:JSON.stringify(profile)})).toEqual(profile)
 online.mockReturnValue(false)
 expect(await guestRequest('/goals')).toEqual(goals);expect(await guestRequest('/profile')).toEqual(profile)
 setOfflineAccount(user())
 await expect(guestRequest('/profile')).rejects.toThrow('No synchronized local copy')
})

test('explicit conflict resolution discards only the selected operation and rejects a different owner',async()=>{
 const identity=user();setOfflineAccount(identity);connection(false)
 const first={operationId:crypto.randomUUID(),kind:'create' as const,transaction:record()},second={...first,operationId:crypto.randomUUID(),transaction:record()}
 await enqueueOperation(first);await enqueueOperation(second)
 await expect(discardPendingOperation(first.operationId,user().id)).rejects.toThrow('Nothing was discarded')
 expect(await pendingOperations()).toEqual([first,second])
 await discardPendingOperation(first.operationId,identity.id)
 expect(await pendingOperations()).toEqual([second]);expect(await cachedAccountValue('transactions')).toEqual([second.transaction])
})

test('account deletion clears financial data and prevents delayed responses from restoring it',async()=>{
 const identity=user();setOfflineAccount(identity);connection(false)
 await cacheAccountValue('transactions',[record()]);await cacheAccountValue('profile',{displayName:'Private',voiceLanguage:'Automatic'})
 await enqueueOperation({operationId:crypto.randomUUID(),kind:'create',transaction:record()})
 await eraseOfflineAccount(identity.id,true)
 expect(await pendingOperations()).toEqual([]);expect(await cachedAccountValue('profile')).toBeUndefined()
 await expect(cacheAccountValue('transactions',[record()],identity.id)).rejects.toThrow('account was deleted')
 expect(await cachedAccountValue('transactions')).toEqual([])
})
