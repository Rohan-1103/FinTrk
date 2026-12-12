import {reportingDate,calculateFinancials} from './financialCalculations'
import {formatINR,type Transaction} from './transactionModel'

export function localFinancialCommand(command:string,records:Transaction[]){
  const key=command.trim().toLowerCase().replace(/[?.!]$/,'')
  if(!['balance','total income','total expenses'].includes(key))throw new Error('Offline commands: balance, total income, total expenses. Use manual entry to add or edit transactions. Cloud speech recognition and hosted AI require a connection.')
  const dates=records.map(item=>reportingDate(item.dateTime)).sort()
  const today=new Date().toISOString().slice(0,10)
  const totals=calculateFinancials(records,{start:dates[0]??today,end:dates.at(-1)??today},new Date())
  const value=key==='balance'?totals.netSavingsPaise:key==='total income'?totals.totalIncomePaise:totals.totalExpensesPaise
  return `${key}: ${formatINR(value)}. Based on this account’s cached records, including pending changes; cloud records may differ.`
}
