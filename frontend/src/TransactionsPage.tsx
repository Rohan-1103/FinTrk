import { useCallback, useEffect, useState } from 'react'
import { ArrowDownLeft, ArrowUpRight, Pencil, Plus, Search, Trash2, Wallet } from 'lucide-react'
import Modal from './Modal'
import TransactionDialog from './TransactionDialog'
import { deleteTransaction, loadTransactions, saveTransaction, subscribeToTransactions, transactionsAreLoading, refreshTransactions, readLocalTransactions, importLocalTransactions } from './transactionStorage'
import { formatINR, localDateTime, type Transaction } from './transactionModel'

type OpenDialog = { kind: 'entry'; transaction?: Transaction } | { kind: 'delete'; transaction: Transaction } | null

export default function TransactionsPage() {
  const [initial] = useState(() => {
    try { return { transactions: loadTransactions(), error: '' } }
    catch { return { transactions: [] as Transaction[], error: transactionsAreLoading() ? 'Loading transactions…' : 'Unable to load transactions. Check the backend and retry.' } }
  })
  const [transactions, setTransactions] = useState(initial.transactions)
  const [storageError, setStorageError] = useState(initial.error)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')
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
    try {
      setTransactions(await deleteTransaction(transaction.id))
      closeDialog()
    } catch {
      setStorageError('Unable to delete this transaction. It has not been removed. Please try again.')
    }
  }

  const query = search.trim().toLocaleLowerCase('en-IN')
  // Storage keeps insertion order. Reverse the filtered copy so stable date sorting
  // shows the latest addition first when transactions share the same timestamp.
  const visible = transactions.filter(transaction =>
    (filter === 'all' || transaction.type === filter) &&
    `${transaction.description} ${transaction.category} ${transaction.paymentMethod}`.toLocaleLowerCase('en-IN').includes(query),
  ).reverse().sort((a, b) => Date.parse(b.dateTime) - Date.parse(a.dateTime))
  const groups = new Map<string, Transaction[]>()
  visible.forEach(transaction => {
    const date = localDateTime(new Date(transaction.dateTime)).split('T')[0]
    groups.set(date, [...(groups.get(date) ?? []), transaction])
  })

  return (
    <main className="py-10 sm:py-14">
      <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="mb-2 text-xs font-semibold uppercase tracking-[0.16em] text-primary">Your everyday money</p>
          <h1 className="text-3xl font-semibold tracking-tight">Transactions</h1>
          <p className="mt-3 text-sm leading-6 text-muted">Keep a record of what comes in and what goes out.</p>
        </div>
        <button type="button" disabled={Boolean(storageError)} onClick={() => setDialog({ kind: 'entry' })} className="flex min-h-12 items-center justify-center gap-2 rounded-control bg-primary px-5 text-sm font-semibold text-white disabled:opacity-50"><Plus size={18} aria-hidden="true" />Add transaction</button>
      </div>
      <div className="my-7 flex flex-col gap-3 sm:flex-row">
        <div className="relative flex-1">
          <Search size={18} aria-hidden="true" className="pointer-events-none absolute left-3 top-3.5 text-muted" />
          <label htmlFor="transaction-search" className="sr-only">Search transactions</label>
          <input id="transaction-search" type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search description, category or payment method" className="min-h-12 w-full rounded-control border border-line bg-surface py-3 pl-10 pr-3 text-sm" />
        </div>
        <div>
          <label htmlFor="transaction-filter" className="sr-only">Filter by transaction type</label>
          <select id="transaction-filter" value={filter} onChange={event => setFilter(event.target.value)} className="min-h-12 w-full rounded-control border border-line bg-surface px-4 text-sm sm:w-44">
            <option value="all">All transactions</option><option value="income">Income</option><option value="expense">Expense</option>
          </select>
        </div>
      </div>
      <LocalTransactionImport />
      {storageError && !dialog && <div className="mb-5"><p role={transactionsAreLoading() ? 'status' : 'alert'} className="text-sm text-error">{storageError}</p><button type="button" onClick={() => void refreshTransactions().catch(() => undefined)} className="mt-2 min-h-11 text-sm font-semibold text-primary">Retry loading transactions</button></div>}
      {!storageError && visible.length === 0 && <section className="rounded-card border border-line bg-surface px-6 py-14 text-center">
        <Wallet size={30} aria-hidden="true" className="mx-auto mb-5 text-primary" />
        <h2 className="text-lg font-semibold">{transactions.length === 0 ? 'No transactions yet' : 'No matching transactions'}</h2>
        <p className="mt-2 text-sm leading-6 text-muted">{transactions.length === 0 ? 'Add your first income or expense to get started.' : 'Try a different search or transaction type.'}</p>
      </section>}
      <div className="space-y-6">
        {Array.from(groups, ([date, items]) => <section key={date} aria-label={new Date(items[0].dateTime).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}>
          <h2 className="mb-3 text-sm font-semibold text-muted">{new Date(items[0].dateTime).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}</h2>
          <ul className="divide-y divide-line rounded-card border border-line bg-surface">
            {items.map(transaction => <li key={transaction.id} className="flex flex-wrap items-center gap-3 p-4 sm:p-5">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-control bg-secondary text-primary">{transaction.type === 'income' ? <ArrowDownLeft size={20} aria-hidden="true" /> : <ArrowUpRight size={20} aria-hidden="true" />}</span>
              <div className="min-w-0 flex-1 basis-32">
                <p className="break-words text-sm font-semibold">{transaction.description}</p>
                <p className="mt-1 text-xs leading-5 text-muted">{transaction.category} · {transaction.paymentMethod}</p>
                <p className="text-xs leading-5 text-muted"><span className="capitalize">{transaction.type}</span> · <time dateTime={transaction.dateTime}>{new Date(transaction.dateTime).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</time></p>
              </div>
              <p className={`break-all text-sm font-semibold ${transaction.type === 'income' ? 'text-success' : 'text-error'}`}>{transaction.type === 'income' ? '+' : '−'}{formatINR(transaction.amountPaise)}</p>
              <div className="ml-auto flex gap-1">
                <button type="button" aria-label={`Edit ${transaction.description}`} onClick={() => setDialog({ kind: 'entry', transaction })} className="flex size-11 items-center justify-center rounded-control text-muted hover:bg-secondary"><Pencil size={17} aria-hidden="true" /></button>
                <button type="button" aria-label={`Delete ${transaction.description}`} onClick={() => setDialog({ kind: 'delete', transaction })} className="flex size-11 items-center justify-center rounded-control text-error hover:bg-secondary"><Trash2 size={17} aria-hidden="true" /></button>
              </div>
            </li>)}
          </ul>
        </section>)}
      </div>
      <p className="mt-6 text-xs leading-5 text-muted">Saved on the backend for the active guest or signed-in account. Keep guest cookies to retain guest access.</p>
      {dialog?.kind === 'entry' && <TransactionDialog transaction={dialog.transaction} onSave={save} onClose={closeDialog} />}
      {dialog?.kind === 'delete' && <Modal title="Delete transaction?" onClose={closeDialog}>
        <p className="break-words text-sm leading-6 text-muted">Delete “{dialog.transaction.description}” ({formatINR(dialog.transaction.amountPaise)})? This cannot be undone.</p>
        {storageError && <p role="alert" className="mt-3 text-sm text-error">{storageError}</p>}
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" onClick={closeDialog} className="min-h-11 rounded-control border border-line px-4 text-sm font-medium">Cancel</button>
          <button type="button" onClick={() => confirmDelete(dialog.transaction)} className="min-h-11 rounded-control bg-error px-4 text-sm font-semibold text-white">Delete transaction</button>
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
    {invalid && <p role="alert" className="mb-5 text-sm text-error">Existing local transactions could not be validated. They have not been imported or changed.</p>}
    {message && <p role="status" className="mb-5 text-sm text-success">{message}</p>}
    {count > 0 && <section aria-label="Local transaction import" className="mb-6 rounded-card border border-line bg-surface p-5"><h2 className="text-base font-semibold">Transactions from your earlier prototype</h2><p className="mt-2 text-sm leading-6 text-muted">{count} local transactions are available. Import them once into the active guest or account to include them in your dashboard. Nothing is imported automatically.</p><button type="button" onClick={() => { setError(''); setOpen(true) }} className="mt-3 min-h-11 rounded-control border border-line px-4 text-sm font-semibold text-primary">Import local transactions</button></section>}
    {open && <Modal title="Import local transactions?" onClose={close}><p className="text-sm leading-6 text-muted">Send {count} local transactions to the backend for the active guest or signed-in account? This import runs once per owner. IDs are preserved to avoid duplicates; the local copy is removed only after success.</p>{error && <p role="alert" className="mt-4 text-sm text-error">{error}</p>}<div className="mt-6 flex justify-end gap-3"><button type="button" disabled={busy} onClick={close} className="min-h-11 rounded-control border border-line px-4 text-sm">Cancel</button><button type="button" disabled={busy} onClick={confirm} className="min-h-11 rounded-control bg-primary px-4 text-sm font-semibold text-white">{busy ? 'Importing…' : 'Confirm import'}</button></div></Modal>}
  </>
}
