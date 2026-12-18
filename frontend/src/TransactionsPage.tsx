import {t} from './i18n'
import {Link} from 'react-router-dom'
import RecurringRuleDialog from './RecurringRuleDialog'
import {historyPage, selectTransactions, summarizeTransactions, type HistoryFilters} from '@fintrk/transactions/transactionManagement'
import {reportingDate} from '@fintrk/transactions/financialCalculations'
import {formatTransactionDate} from './transactionModel'
import { useCallback, useEffect, useState } from 'react'
import { ArrowDownLeft, ArrowUpRight, Pencil, Plus, Search, Trash2, Wallet } from 'lucide-react'
import Modal from './Modal'
import TransactionDialog from './TransactionDialog'
import { loadDeletedTransactions, restoreTransaction, deleteTransaction, loadTransactions, saveTransaction, subscribeToTransactions, transactionsAreLoading, refreshTransactions, readLocalTransactions, importLocalTransactions } from './transactionStorage'
import { formatINR, categories, paymentMethods, type Transaction } from './transactionModel'

type OpenDialog = { kind: 'entry'; transaction?: Transaction } | { kind: 'delete'; transaction: Transaction } | {kind:'refund';transaction:Transaction} | {kind:'restore';transaction:Transaction} | null

export default function TransactionsPage() {
  const [initial] = useState(() => {
    try { return { transactions: loadTransactions(), error: '' } }
    catch { return { transactions: [] as Transaction[], error: transactionsAreLoading() ? 'Loading transactions…' : 'Unable to load transactions. Check the backend and retry.' } }
  })
  const [transactions, setTransactions] = useState(initial.transactions)
  const [storageError, setStorageError] = useState(initial.error)
  const [recurringSource,setRecurringSource]=useState<Transaction|null>(null)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')
  const [tagFilter,setTagFilter]=useState('')
  const [options,setOptions]=useState<HistoryFilters>({sort:'date',direction:'desc'})
  const [page,setPage]=useState(1)
  const [showDeleted,setShowDeleted]=useState(false)
  const [deleted,setDeleted]=useState<Transaction[]>([])
  const [deletedLoading,setDeletedLoading]=useState(false)
  const [deletedError,setDeletedError]=useState('')
  const [deletedRefresh,setDeletedRefresh]=useState(0)
  const [busy,setBusy]=useState(false)
  const [resolveRefunds,setResolveRefunds]=useState(false)
  const [dialog, setDialog] = useState<OpenDialog>(null)
  const closeDialog = useCallback(() => { setDialog(null); setStorageError('') }, [])

  useEffect(() => subscribeToTransactions(() => {
    try { setTransactions(loadTransactions()); setStorageError('') }
    catch { setStorageError('Unable to refresh transactions. Stored data has not been changed.') }
  }), [])

  async function save(transaction: Transaction) {
    setTransactions(await saveTransaction(transaction))
    closeDialog()
  }

  async function confirmDelete(transaction: Transaction) {
    if(busy)return
    setBusy(true)
    try {
      setTransactions(await deleteTransaction(transaction.id,undefined,resolveRefunds))
      closeDialog()
    } catch(error) {
      setStorageError(`Unable to delete this transaction. ${error instanceof Error?error.message:'Please try again.'}`)
    } finally {setBusy(false)}
  }

  useEffect(()=>{setPage(1)},[search,filter,options])
  useEffect(()=>{
    let current=true
    if(showDeleted){
      setDeletedLoading(true);setDeletedError('')
      void loadDeletedTransactions().then(records=>{if(current)setDeleted(records.sort((a,b)=>Date.parse(b.deletedAt!)-Date.parse(a.deletedAt!)))}).catch(()=>{if(current)setDeletedError('Unable to load recently deleted transactions. Check your connection and retry.')}).finally(()=>{if(current)setDeletedLoading(false)})
    }
    return ()=>{current=false}
  },[showDeleted,transactions,deletedRefresh])
  const filters={...options,search,type:filter}
  let visible:Transaction[]=[],rangeError=''
  try {visible=selectTransactions(transactions,filters)}catch(error){rangeError=(error as Error).message}
  let totals:ReturnType<typeof summarizeTransactions>|undefined
  try {totals=summarizeTransactions(visible)}catch(error){rangeError=(error as Error).message}
  const pagination=rangeError?{items:[],total:0,pages:0}:historyPage(transactions,filters,Math.min(page,Math.max(1,Math.ceil(visible.length/25))))
  const currentPage=Math.min(page,Math.max(1,pagination.pages))
  const groups:[string,Transaction[]][]=[]
  pagination.items.forEach(transaction=>{
    const date=reportingDate(transaction.dateTime)
    const last=groups.at(-1)
    if(last?.[0]===date)last[1].push(transaction);else groups.push([date,[transaction]])
  })
  const dateLabel=(date:string)=>new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',day:'numeric',month:'long',year:'numeric'}).format(new Date(`${date}T12:00:00+05:30`))
  const fieldClass='min-h-12 w-full rounded-control border border-line bg-surface px-3 text-sm'
  const setOption=(key:keyof HistoryFilters,value:string)=>setOptions(previous=>({...previous,[key]:value}))
  const linkedRefunds=dialog?transactions.filter(item=>item.refundOf===dialog.transaction?.id):[]
  async function confirmRestore(transaction:Transaction){
    if(busy)return
    setBusy(true)
    try {setTransactions(await restoreTransaction(transaction.id));setDeleted(records=>records.filter(item=>item.id!==transaction.id));closeDialog()}
    catch(error){setStorageError(error instanceof Error?error.message:'Unable to restore transaction.')}
    finally{setBusy(false)}
  }

  return (
    <main className="py-10 sm:py-14">
      <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="mb-2 text-xs font-semibold uppercase tracking-[0.16em] text-primary">{t("Your everyday money")}</p>
          <h1 className="text-3xl font-semibold tracking-tight">{t("Transactions")}</h1>
          <Link to="/reports" className="mt-3 inline-flex min-h-11 items-center rounded-full border border-line px-4 text-sm font-semibold text-primary">{t("Reports and Export")}</Link>

        </div>
        <button type="button" disabled={Boolean(storageError)} onClick={() => setDialog({ kind: 'entry' })} className="flex min-h-12 items-center justify-center gap-2 rounded-control bg-primary px-5 text-sm font-semibold text-white disabled:opacity-50"><Plus size={18} aria-hidden="true" />{t("Add transaction")}</button>
      </div>
      <div className="my-7 flex flex-col gap-3 sm:flex-row">
        <div className="relative flex-1">
          <Search size={18} aria-hidden="true" className="pointer-events-none absolute left-3 top-3.5 text-muted" />
          <label htmlFor="transaction-search" className="sr-only">{t("Search transactions")}</label>
          <input id="transaction-search" type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder={t("Search description, category or payment method")} className="min-h-12 w-full rounded-control border border-line bg-surface py-3 pl-10 pr-3 text-sm" />
        </div>
        <div>
          <label htmlFor="transaction-filter" className="sr-only">{t("Filter by transaction type")}</label>
          <select id="transaction-filter" value={filter} onChange={event => setFilter(event.target.value)} className="min-h-12 w-full rounded-control border border-line bg-surface px-4 text-sm sm:w-44">
            <option value="all">{t("All transactions")}</option><option value="income">{t("Income")}</option><option value="expense">{t("Expense")}</option><option value="refund">{t("Refunds")}</option>
          </select>
        </div>
      </div>
      <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label className="text-xs font-medium">{t("Category filter")}<select value={options.category || ''} onChange={event=>setOption('category',event.target.value)} className={fieldClass}><option value="">{t("All categories")}</option>{categories.map(value=><option key={value} value={value}>{t(value)}</option>)}</select></label>
        <label className="text-xs font-medium">{t("Payment method filter")}<select value={options.paymentMethod || ''} onChange={event=>setOption('paymentMethod',event.target.value)} className={fieldClass}><option value="">{t("All payment methods")}</option>{paymentMethods.map(value=><option key={value} value={value}>{t(value)}</option>)}</select></label>
        <label className="text-xs font-medium">{t("Filter tags (all, comma-separated)")}<input value={tagFilter} onChange={event=>{setTagFilter(event.target.value);setOptions(previous=>({...previous,tags:event.target.value.split(',').filter(tag=>tag.trim())}))}} className={fieldClass}/></label>
        <label className="text-xs font-medium">{t("From date (India)")}<input type="date" value={options.start || ''} onChange={event=>setOption('start',event.target.value)} className={fieldClass}/></label>
        <label className="text-xs font-medium">{t("To date (India)")}<input type="date" value={options.end || ''} onChange={event=>setOption('end',event.target.value)} className={fieldClass}/></label>
        <label className="text-xs font-medium">{t("Sort transactions")}<select value={`${options.sort}-${options.direction}`} onChange={event=>{const [sort,direction]=event.target.value.split('-');setOptions(previous=>({...previous,sort:sort as HistoryFilters['sort'],direction:direction as HistoryFilters['direction']}))}} className={fieldClass}><option value="date-desc">{t("Date: newest first")}</option><option value="date-asc">{t("Date: oldest first")}</option><option value="amount-desc">{t("Amount: highest first")}</option><option value="amount-asc">{t("Amount: lowest first")}</option><option value="category-asc">{t("Category: A–Z")}</option><option value="category-desc">{t("Category: Z–A")}</option></select></label>
      </div>
      <button type="button" onClick={()=>{setSearch('');setFilter('all');setTagFilter('');setOptions({sort:'date',direction:'desc'})}} className="mb-5 min-h-11 rounded-control border border-line px-4 text-sm">{t("Clear filters")}</button>
      {rangeError?<p role="alert" className="mb-4 text-sm text-error">{rangeError}</p>:totals&&<section aria-label={t("Filtered totals")} className="mb-6 rounded-card border border-line bg-surface p-4"><p className="mb-3 text-sm">{visible.length}{t(" matching transactions · totals across all matching pages")}</p><dl className="grid gap-3 sm:grid-cols-3"><div><dt className="text-xs text-muted">{t("Income")}</dt><dd>{formatINR(totals.incomePaise)}</dd></div><div><dt className="text-xs text-muted">{t("Net expenditure after refunds")}</dt><dd>{formatINR(totals.expenditurePaise)}</dd></div><div><dt className="text-xs text-muted">{t("Net savings")}</dt><dd>{formatINR(totals.netPaise)}</dd></div></dl></section>}
      <LocalTransactionImport />
      {storageError && !dialog && <div className="mb-5"><p role={transactionsAreLoading() ? 'status' : 'alert'} className="text-sm text-error">{storageError}</p><button type="button" onClick={() => void refreshTransactions().catch(() => undefined)} className="mt-2 min-h-11 text-sm font-semibold text-primary">{t("Retry loading transactions")}</button></div>}
      {!storageError && visible.length === 0 && <section className="rounded-card border border-line bg-surface px-6 py-14 text-center">
        <Wallet size={30} aria-hidden="true" className="mx-auto mb-5 text-primary" />
        <h2 className="text-lg font-semibold">{transactions.length === 0 ? t("No transactions yet") : t("No matching transactions")}</h2>
        <p className="mt-2 text-sm leading-6 text-muted">{transactions.length === 0 ? t("Add your first income or expense to get started.") : t("Try a different search or transaction type.")}</p>
      </section>}
      <div className="space-y-6">
        {groups.map(([date, items],groupIndex) => <section key={`${date}-${groupIndex}`} aria-label={dateLabel(date)}>
          <h2 className="mb-3 text-sm font-semibold text-muted">{dateLabel(date)}</h2>
          <ul className="divide-y divide-line rounded-card border border-line bg-surface">
            {items.map(transaction => <li key={transaction.id} className="flex flex-wrap items-center gap-3 p-4 sm:p-5">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-control bg-secondary text-primary">{(transaction.type === 'income' || transaction.refundOf) ? <ArrowDownLeft size={20} aria-hidden="true" /> : <ArrowUpRight size={20} aria-hidden="true" />}</span>
              <div className="min-w-0 flex-1 basis-32">
                <p className="break-words text-sm font-semibold">{transaction.description}</p>
                <p className="mt-1 text-xs leading-5 text-muted">{transaction.category} · {transaction.paymentMethod}</p>
                <p className="text-xs leading-5 text-muted"><span className="capitalize">{transaction.refundOf?t("Refund"):transaction.type}</span> · <time dateTime={transaction.dateTime}>{transaction.timePrecision?formatTransactionDate(transaction):new Date(transaction.dateTime).toLocaleTimeString('en-IN', { timeZone:'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })}</time></p>
              </div>
              <p className={`break-all text-sm font-semibold ${(transaction.type === 'income' || transaction.refundOf) ? 'text-success' : 'text-error'}`}>{(transaction.type === 'income' || transaction.refundOf) ? '+' : '−'}{formatINR(transaction.amountPaise)}</p>
              <div className="basis-full text-xs leading-5 text-muted">
                {transaction.merchant&&<p>{t("Merchant: ")}{transaction.merchant}</p>}{transaction.notes&&<p className="whitespace-pre-wrap break-words">{transaction.notes}</p>}{transaction.tags?.length? <p>{t("Tags: ")}{transaction.tags.join(', ')}</p>:null}
                {transaction.refundOf&&<p>{t("Refund of ")}{transactions.find(item=>item.id===transaction.refundOf)?.description || transaction.refundOf}</p>}
                {transaction.splitGroupId&&<details><summary className="min-h-11 cursor-pointer py-3">{t("Payment breakdown · ")}{formatINR(transactions.filter(item=>item.splitGroupId===transaction.splitGroupId&&!item.refundOf).reduce((sum,item)=>sum+item.amountPaise,0))}</summary><ul>{transactions.filter(item=>item.splitGroupId===transaction.splitGroupId).map(item=><li key={item.id}>{item.paymentMethod}: {formatINR(item.amountPaise)} <button type="button" onClick={()=>setDialog({kind:'entry',transaction:item})} className="min-h-11 px-2 text-primary">{t("Edit ")}{item.paymentMethod}{t(" component")}</button></li>)}</ul></details>}
              </div>
              <div className="ml-auto flex flex-wrap gap-1">
                {transaction.type==='expense'&&!transaction.refundOf&&<button type="button" onClick={()=>setDialog({kind:'refund',transaction})} className="min-h-11 rounded-control px-3 text-xs text-primary">{t("Refund ")}{transaction.description}</button>}
                {!transaction.refundOf&&<button type="button" aria-label={`Make ${transaction.description} recurring`} onClick={()=>setRecurringSource(transaction)} className="min-h-11 rounded-control border border-line px-2 text-xs text-primary">{t("Repeat")}</button>}<button type="button" aria-label={`Edit ${transaction.description}`} onClick={() => setDialog({ kind: 'entry', transaction })} className="flex size-11 items-center justify-center rounded-control text-muted hover:bg-secondary"><Pencil size={17} aria-hidden="true" /></button>
                <button type="button" aria-label={`Delete ${transaction.description}`} onClick={() => {setResolveRefunds(false);setDialog({ kind: 'delete', transaction })}} className="flex size-11 items-center justify-center rounded-control text-error hover:bg-secondary"><Trash2 size={17} aria-hidden="true" /></button>
              </div>
            </li>)}
          </ul>
        </section>)}
      </div>
      {pagination.pages>1&&<nav aria-label={t("Transaction pages")} className="mt-5 flex items-center justify-between gap-3"><button disabled={currentPage<=1} onClick={()=>setPage(currentPage-1)} className="min-h-11 rounded-control border border-line px-4 text-sm disabled:opacity-50">{t("Previous page")}</button><span className="text-sm">{t("Page ")}{currentPage}{t(" of ")}{pagination.pages}</span><button disabled={currentPage>=pagination.pages} onClick={()=>setPage(currentPage+1)} className="min-h-11 rounded-control border border-line px-4 text-sm disabled:opacity-50">{t("Next page")}</button></nav>}
      <section className="mt-7 rounded-card border border-line bg-surface p-5" aria-label={t("Recently deleted")}>
        <button type="button" onClick={()=>setShowDeleted(value=>!value)} aria-expanded={showDeleted} aria-controls="recently-deleted-content" className="min-h-11 text-sm font-semibold">{t("Recently deleted")}</button>
        {showDeleted&&<div id="recently-deleted-content">
          <p className="mb-4 mt-2 text-xs leading-5 text-muted">{t("Recover records within 30 days of deletion. Restore an original expense before its refunds. Refund limits are checked again on restoration.")}</p>
          {deletedLoading&&<p role="status" className="py-3 text-sm text-muted">{t("Loading recently deleted transactions…")}</p>}
          {deletedError&&<div className="py-3"><p role="alert" className="text-sm text-error">{deletedError}</p><button type="button" onClick={()=>setDeletedRefresh(value=>value+1)} className="mt-2 min-h-11 rounded-control border border-line px-3 text-sm">{t("Retry recently deleted")}</button></div>}
          {!deletedLoading&&!deletedError&&deleted.length===0&&<p className="py-3 text-sm text-muted">{t("No recoverable transactions.")}</p>}
          {deleted.length>0&&<ul aria-label={t("Deleted transactions")} className="divide-y divide-line border-t border-line">{deleted.map(item=><li key={item.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-4">
            <div className="min-w-0"><p id={`deleted-transaction-${item.id}`} className="break-words text-sm font-semibold">{item.description}</p><p className="mt-1 text-sm">{item.refundOf?t("Refund"):item.type==='income'?t("Income"):t("Expense")} · {formatINR(item.amountPaise)}</p><p className="mt-1 text-xs text-muted">{t("Deleted ")}<time dateTime={item.deletedAt!}>{new Date(item.deletedAt!).toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata',day:'numeric',month:'short',year:'numeric'})}</time></p></div>
            <button type="button" disabled={busy} aria-describedby={`deleted-transaction-${item.id}`} onClick={()=>setDialog({kind:'restore',transaction:item})} className="min-h-11 rounded-control border border-line px-3 text-sm disabled:opacity-50">{t("Restore")}</button>
          </li>)}</ul>}
        </div>}
      </section>
      <p className="mt-6 text-xs leading-5 text-muted">{t("Saved on the backend for the active guest or signed-in account. Keep guest cookies to retain guest access.")}</p>
      {recurringSource&&<RecurringRuleDialog source={recurringSource} onClose={()=>setRecurringSource(null)}/>}
      {dialog?.kind === 'entry' && <TransactionDialog transaction={dialog.transaction} splitPayments={dialog.transaction?.splitGroupId?transactions.filter(item=>item.splitGroupId===dialog.transaction!.splitGroupId):undefined} onSave={save} onClose={closeDialog} />}
      {dialog?.kind==='refund'&&<TransactionDialog refundOriginal={dialog.transaction} availableRefundPaise={dialog.transaction.amountPaise-linkedRefunds.reduce((sum,item)=>sum+item.amountPaise,0)} onSave={save} onClose={closeDialog}/>}
      {dialog?.kind==='restore'&&<Modal title={t("Restore transaction?")} onClose={closeDialog}><p className="text-sm text-muted">{t("Restore “")}{dialog.transaction.description}{t("” to your active history and financial totals?")}</p>{storageError&&<p role="alert" className="mt-3 text-sm text-error">{storageError}</p>}<div className="mt-5 flex justify-end gap-3"><button disabled={busy} onClick={closeDialog} className="min-h-11 rounded-control border border-line px-4">{t("Cancel")}</button><button disabled={busy} onClick={()=>void confirmRestore(dialog.transaction)} className="min-h-11 rounded-control bg-primary px-4 text-white">{t("Confirm restoration")}</button></div></Modal>}
      {dialog?.kind === 'delete' && <Modal title={t("Delete transaction?")} onClose={closeDialog}>
        <p className="break-words text-sm leading-6 text-muted">{t("Delete “")}{dialog.transaction.description}” ({formatINR(dialog.transaction.amountPaise)}{t(")? It can be recovered from Recently deleted for 30 days.")}</p>
        {linkedRefunds.length>0&&<label className="mt-4 flex items-start gap-3 text-sm"><input type="checkbox" checked={resolveRefunds} onChange={event=>setResolveRefunds(event.target.checked)}/>{t("Also move all ")}{linkedRefunds.length}{t(" linked refunds to Recently deleted. This explicitly resolves their relationship for deletion.")}</label>}
        {storageError && <p role="alert" className="mt-3 text-sm text-error">{storageError}</p>}
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" onClick={closeDialog} className="min-h-11 rounded-control border border-line px-4 text-sm font-medium">{t("Cancel")}</button>
          <button type="button" disabled={busy || (linkedRefunds.length>0&&!resolveRefunds)} onClick={() => confirmDelete(dialog.transaction)} className="min-h-11 rounded-control bg-error px-4 text-sm font-semibold text-white">{t("Delete transaction")}</button>
        </div>
      </Modal>}
    </main>
  )
}

function LocalTransactionImport() {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  let count = 0, invalid = false
  try { count = readLocalTransactions().length } catch { invalid = true }
  const close = useCallback(() => { if (!busy) setOpen(false) }, [busy])
  async function confirm() {
    if (busy) return
    setBusy(true); setError('')
    try { await importLocalTransactions(); setOpen(false); setMessage('Local transactions imported into the active guest or account. The local copy has been removed.') }
    catch { setError('Unable to finish importing. Your local records are preserved. Retry the same import; already imported records will not be duplicated.') }
    finally { setBusy(false) }
  }
  return <>
    {invalid && <p role="alert" className="mb-5 text-sm text-error">{t("Existing local transactions could not be validated. They have not been imported or changed.")}</p>}
    {message && <p role="status" className="mb-5 text-sm text-success">{message}</p>}
    {count > 0 && <section aria-label={t("Local transaction import")} className="mb-6 rounded-card border border-line bg-surface p-5"><h2 className="text-base font-semibold">{t("Transactions from your earlier prototype")}</h2><p className="mt-2 text-sm leading-6 text-muted">{count}{t(" local transactions are available. Import them once into the active guest or account to include them in your dashboard. Nothing is imported automatically.")}</p><button type="button" onClick={() => { setError(''); setOpen(true) }} className="mt-3 min-h-11 rounded-control border border-line px-4 text-sm font-semibold text-primary">{t("Import local transactions")}</button></section>}
    {open && <Modal title={t("Import local transactions?")} onClose={close}><p className="text-sm leading-6 text-muted">{t("Send ")}{count}{t(" local transactions to the backend for the active guest or signed-in account? This import runs once per owner. IDs are preserved to avoid duplicates; the local copy is removed only after success.")}</p>{error && <p role="alert" className="mt-4 text-sm text-error">{error}</p>}<div className="mt-6 flex justify-end gap-3"><button type="button" disabled={busy} onClick={close} className="min-h-11 rounded-control border border-line px-4 text-sm">{t("Cancel")}</button><button type="button" disabled={busy} onClick={confirm} className="min-h-11 rounded-control bg-primary px-4 text-sm font-semibold text-white">{busy ? t("Importing…") : t("Confirm import")}</button></div></Modal>}
  </>
}
