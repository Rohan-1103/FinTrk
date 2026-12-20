import { goalStateSchema, profileSchema, offlineOperationSchema, type OfflineOperation, transactionSchema } from '@fintrk/transactions'
import type { Transaction } from './transactionModel'
import { guestRequest, GuestRequestError } from './guestApi'

type LocalAccount = { id:string; email:string }
type AccountData = { id:string; deleted?:boolean; locked?:boolean; transactions?:Transaction[]; goals?:unknown; profile?:unknown; operations:OfflineOperation[]; failure?:string }
const identityKey='fintrk.offline-account'
export const offlineChanged='fintrk:offline-changed'
let account:LocalAccount|null=null
let syncing=false
let pending=0
let failure=''
let opening:Promise<IDBDatabase>|undefined
let running:Promise<void>|undefined
const emit=()=>window.dispatchEvent(new Event(offlineChanged))
export const offlineAccount=()=>account
export const offlineStatus=()=>({online:navigator.onLine!==false,syncing,pending,failure})
function database(){
  return opening??=new Promise<IDBDatabase>((resolve,reject)=>{
    const request=indexedDB.open('fintrk-offline',1)
    request.onupgradeneeded=()=>request.result.createObjectStore('accounts',{keyPath:'id'})
    request.onsuccess=()=>resolve(request.result)
    request.onerror=()=>{opening=undefined;reject(new Error('Local storage could not be opened. Keep this draft and retry.'))}
  })
}
// A read/modify/write transaction serializes tabs too; acknowledgement removes
// only its own operation, never a concurrent edit appended by another tab.
async function change<T>(id:string,update:(data:AccountData)=>T,write=true):Promise<T>{
  const db=await database()
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('accounts',write?'readwrite':'readonly',{durability:'strict'}),store=tx.objectStore('accounts')
    const read=store.get(id);let result:T
    read.onsuccess=()=>{try{const data:AccountData=read.result??{id,operations:[]};if(write&&data.deleted)throw new Error('This account was deleted. Local financial data cannot be restored by a delayed request.');result=update(data);if(write)store.put(data)}catch(error){tx.abort();reject(error)}}
    tx.oncomplete=()=>resolve(result)
    tx.onabort=tx.onerror=()=>reject(tx.error??new Error('Local storage failed. Your draft has not been saved.'))
  })
}
async function status(id:string){
  const data=await change(id,data=>({pending:data.operations.length,failure:data.failure??''}),false)
  if(account?.id===id){pending=data.pending;failure=data.failure;emit()}
}
export function setOfflineAccount(user:LocalAccount|null,persist=true){
  account=user;pending=0;failure=''
  try{if(persist){if(user)localStorage.setItem(identityKey,JSON.stringify(user));else localStorage.removeItem(identityKey)}}catch{failure='Browser storage is unavailable. Local account cleanup could not be confirmed.'}
  if(user)void status(user.id).catch(error=>{failure=error.message;emit()})
  emit()
}
export function restoreOfflineAccount():LocalAccount|null{
  try{const value=JSON.parse(localStorage.getItem(identityKey)??'null');if(value&&typeof value.id==='string'&&typeof value.email==='string')return value}catch{/* Invalid local identity is never a session. */}
  return null
}
export async function lockOfflineAccount(id:string,locked=true){await change(id,data=>{data.locked=locked})}
function requireUnlocked(data:AccountData){if(data.locked)throw new Error('Sign in online to the original account before reopening this local cache. Pending changes are preserved.')}
export async function eraseOfflineAccount(id:string,permanent=false){
  const db=await database()
  // A nonfinancial tombstone also prevents another tab's delayed response from
  // restoring deleted financial data after the cleanup transaction commits.
  await new Promise<void>((resolve,reject)=>{const tx=db.transaction('accounts','readwrite',{durability:'strict'}),store=tx.objectStore('accounts');if(permanent)store.put({id,deleted:true,operations:[]});else store.delete(id);tx.oncomplete=()=>resolve();tx.onabort=tx.onerror=()=>reject(tx.error)})
}
export async function cacheAccountValue(key:'transactions'|'goals'|'profile',value:unknown,id=account?.id){
  if(!id)return
  await change(id,data=>{requireUnlocked(data);if(key==='transactions')data.transactions=(value as Transaction[]).map(item=>transactionSchema.parse(item));else data[key]=key==='goals'?goalStateSchema.parse(value):profileSchema.parse(value)})
}
export async function cachedAccountValue(key:'transactions'|'goals'|'profile',id=account?.id):Promise<unknown>{
  if(!id)return undefined
  return change(id,data=>{requireUnlocked(data);return key==='transactions'?project(data):data[key]},false)
}
function project(data:AccountData){
  const records=new Map((data.transactions??[]).map(item=>[item.id,item]))
  for(const op of data.operations){
    if(op.kind==='create')records.set(op.transaction.id,op.transaction)
    else if(op.kind==='delete'){records.delete(op.id);if(op.resolveRefunds)for(const item of records.values())if(item.refundOf===op.id)records.delete(item.id)}
    else {const item=records.get(op.id);if(item)records.set(op.id,transactionSchema.parse({...item,...op.patch}))}
  }
  return [...records.values()]
}
export async function enqueueOperation(input:OfflineOperation){
  const id=account?.id
  if(!id)throw new Error('Offline entry requires a previously verified account.')
  const op=offlineOperationSchema.parse(input)
  const records=await change(id,data=>{requireUnlocked(data);data.operations.push(op);return project(data)})
  await status(id)
  if(account?.id!==id)throw new Error('Account changed. The operation is safely isolated under the original account.')
  if(navigator.onLine!==false)void synchronizeOffline()
  return records
}
export function synchronizeOffline():Promise<void>{
  if(running)return running
  const id=account?.id
  if(!id||navigator.onLine===false)return Promise.resolve()
  syncing=true;emit()
  running=(async()=>{
    try{
      const session=await guestRequest('/auth/session') as {user?:{id:string}}
      if(session.user?.id!==id)throw new Error('Sign in to the original account to sync. Pending changes are preserved.')
      while(account?.id===id&&navigator.onLine!==false){
        const op=await change(id,data=>{requireUnlocked(data);return data.operations[0]},false)
        if(!op)break
        const records=await guestRequest('/transactions/sync',{method:'POST',headers:{'X-FinTrk-Account':id},body:JSON.stringify(op)})
        if(!Array.isArray(records))throw new Error('Invalid synchronization response. Pending changes are preserved.')
        const confirmed=records.map(item=>transactionSchema.parse(item))
        await change(id,data=>{data.transactions=confirmed;data.operations=data.operations.filter(item=>item.operationId!==op.operationId);data.failure='';})
        await status(id)
        if(account?.id===id)window.dispatchEvent(new Event('fintrk:offline-synchronized'))
      }
      // A prior session/network failure can occur even with an empty queue.
      // Clear it only after a successful same-account check and a drained queue;
      // never remove pending operations or hide a different tab's pending work.
      if(account?.id===id&&navigator.onLine!==false)await change(id,data=>{requireUnlocked(data);if(!data.operations.length)data.failure=''})
    }catch(error){
      const message=error instanceof GuestRequestError&&[404,409].includes(error.status)
        ? `Synchronization conflict: ${error.message} The record may have changed or been deleted. Your pending change is preserved; review it before retrying.`
        : `Synchronization failed: ${error instanceof Error?error.message:'Retry when connected.'} Pending changes are preserved.`
      await change(id,data=>{data.failure=message}).catch(()=>undefined)
      if(account?.id===id){failure=message;emit()}
    }finally{syncing=false;running=undefined;await status(id).catch(()=>undefined);emit()}
  })()
  return running
}
export async function pendingOperations(){return account?change(account.id,data=>{requireUnlocked(data);return data.operations.slice()},false):[]}
export async function discardPendingOperation(operationId:string,owner:string){
  if(account?.id!==owner)throw new Error('The active account changed. Nothing was discarded.')
  await change(owner,data=>{data.operations=data.operations.filter(op=>op.operationId!==operationId);data.failure=''})
  await status(owner)
  if(account?.id===owner){window.dispatchEvent(new Event('fintrk:offline-synchronized'));void synchronizeOffline()}
}
export function startOfflineSynchronization(){
  const sync=()=>{emit();void synchronizeOffline()}
  window.addEventListener('online',sync);window.addEventListener('offline',emit)
  const timer=window.setInterval(()=>{if(pending)sync()},30000)
  sync()
  return()=>{window.removeEventListener('online',sync);window.removeEventListener('offline',emit);window.clearInterval(timer)}
}
