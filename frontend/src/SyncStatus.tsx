import {t} from './i18n'
import {RefreshCw} from 'lucide-react'
import {useEffect,useState,useId} from 'react'
import {Link} from 'react-router-dom'
import {discardPendingOperation,offlineAccount,offlineChanged,offlineStatus,pendingOperations,startOfflineSynchronization,synchronizeOffline} from './offlineStorage'
import type {OfflineOperation} from '@fintrk/transactions'
import Modal from './Modal'

export default function SyncStatus(){
  const [open,setOpen]=useState(false),descriptionId=useId()
  const [status,setStatus]=useState(offlineStatus)
  const [operations,setOperations]=useState<OfflineOperation[]>([])
  const [discard,setDiscard]=useState<{operationId:string;owner:string}|null>(null)
  const [acknowledged,setAcknowledged]=useState(false)
  const [error,setError]=useState('')
  useEffect(()=>{
    let version=0
    const update=()=>{const current=++version,owner=offlineAccount()?.id;setStatus(offlineStatus());void pendingOperations().then(items=>{if(current===version&&owner===offlineAccount()?.id)setOperations(items)}).catch(()=>undefined)}
    window.addEventListener(offlineChanged,update)
    const stop=startOfflineSynchronization();update()
    return()=>{version++;stop();window.removeEventListener(offlineChanged,update)}
  },[])
  const label=`${status.online?'Online':'Offline'} · ${status.syncing?'Syncing…':status.failure?'Synchronization failed':status.pending?`${status.pending} pending changes`:offlineAccount()?'No pending changes':'Guest mode'}`
  return <>
    <button type="button" aria-label={t("Sync")} aria-describedby={descriptionId} aria-busy={status.syncing} title={`Sync: ${label}`} className="relative flex min-h-11 min-w-11 items-center justify-center rounded-control border border-line text-primary" onClick={()=>{setOpen(true);if(!status.syncing&&status.online)void synchronizeOffline()}}>
      <RefreshCw aria-hidden="true" size={20} data-state={status.syncing?'syncing':'idle'} className={status.syncing?'motion-safe:animate-spin':''}/>
      {(status.pending>0||status.failure||!status.online)&&<span aria-hidden="true" className="absolute -right-2 -top-2 rounded-full bg-primary px-1.5 text-xs font-bold text-white">{status.failure?'!':status.pending>0?status.pending>99?'99+':status.pending:'•'}</span>}
    </button>
    <span id={descriptionId} className="sr-only" aria-live="polite">{t(label)}</span>
    {open&&<Modal title={t("Synchronization")} onClose={()=>setOpen(false)}><section aria-label={t("Synchronization")} className="text-sm">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p aria-live="polite">{status.online?t("Online"):t("Offline")} · {status.syncing?t("Syncing…"):status.failure?t("Synchronization failed"):status.pending?`${status.pending} pending change${status.pending===1?'':t("s")}`:offlineAccount()?t("No pending changes"):t("Guest mode")}</p>
      {offlineAccount()&&<button type="button" className="min-h-11 rounded-control border border-line px-3 font-semibold" disabled={!status.online||status.syncing} onClick={()=>void synchronizeOffline()}>{t("Sync Now")}</button>}
    </div>
    {!status.online&&<p className="mt-2 text-muted">{t("Manual transaction entry, cached goals and local calculations are available for a previously signed-in account. Cloud speech recognition and hosted AI require a connection. Local text commands: balance, total income, total expenses.")}</p>}
    {status.failure&&<p role="alert" className="mt-2 text-error">{status.failure}</p>}
    {status.failure&&operations[0]&&<button type="button" className="mt-2 min-h-11 rounded-control border border-line px-3" onClick={()=>{const owner=offlineAccount()?.id;if(owner){setOpen(false);setDiscard({operationId:operations[0].operationId,owner});setAcknowledged(false);setError('')}}}>{t("Resolve pending change")}</button>}
    {status.pending>0&&<details className="mt-2"><summary>{status.pending}{t(" pending changes · review local data")}</summary><p className="mt-2">{t("Changes remain on this browser until committed. Signing out isolates them for this account. ")}<Link to="/transactions" className="underline">{t("View transactions")}</Link></p><ul className="mt-2 space-y-2">{operations.map(op=><li key={op.operationId} className="break-all">{op.kind} · {op.kind==='create'?op.transaction.description:op.kind==='update'?op.patch.description??op.id:op.expected.description}<pre className="whitespace-pre-wrap text-xs">{JSON.stringify(op,null,2)}</pre></li>)}</ul></details>}
    </section></Modal>}
    {discard&&<Modal title={t("Resolve pending change")} onClose={()=>setDiscard(null)}>
      <p className="text-sm">{t("The pending change remains saved until you explicitly discard it. Review and copy its details below before discarding. A deleted server record cannot be updated; use manual entry with a new ID if you want a new transaction. Discarding stops retries and cannot undo any change already committed on the server.")}</p>
      <pre className="mt-3 whitespace-pre-wrap break-all text-xs">{JSON.stringify(operations.find(op=>op.operationId===discard.operationId),null,2)}</pre>
      <label className="mt-4 flex gap-2 text-sm"><input type="checkbox" checked={acknowledged} onChange={event=>setAcknowledged(event.target.checked)}/>{t("I understand that this removes the selected pending change from this browser.")}</label>
      {error&&<p role="alert">{error}</p>}
      <div className="mt-4 flex flex-wrap gap-3"><button type="button" className="min-h-11 rounded-control border border-line px-3" onClick={()=>setDiscard(null)}>{t("Keep pending change")}</button><button type="button" disabled={!acknowledged||status.syncing} className="min-h-11 rounded-control border border-error px-3 disabled:opacity-50" onClick={()=>{void discardPendingOperation(discard.operationId,discard.owner).then(()=>setDiscard(null)).catch(error=>setError(error.message))}}>{t("Discard pending change")}</button></div>
    </Modal>}
  </>
}
