import {z} from 'zod'
import {transactionSchema,type Transaction} from './index.ts'
import {filterTransactions,reportingDate,validateRange} from './financialCalculations.ts'
import {summarizeTransactions} from './transactionManagement.ts'

export const reportPeriodSchema=z.discriminatedUnion('type',[
 z.object({type:z.literal('monthly'),month:z.string().regex(/^(?!0000)\d{4}-(?:0[1-9]|1[0-2])$/)}).strict(),
 z.object({type:z.literal('yearly'),year:z.number().int().min(1).max(9999)}).strict(),
 z.object({type:z.literal('custom'),start:z.string(),end:z.string()}).strict(),
])
export type ReportPeriod=z.infer<typeof reportPeriodSchema>
export function reportRange(input:ReportPeriod){
 const period=reportPeriodSchema.parse(input)
 if(period.type==='custom')return validateRange({start:period.start,end:period.end})
 if(period.type==='yearly'){const year=String(period.year).padStart(4,'0');return {start:`${year}-01-01`,end:`${year}-12-31`}}
 const next=new Date(`${period.month}-01T00:00:00Z`);next.setUTCMonth(next.getUTCMonth()+1);next.setUTCDate(0)
 return validateRange({start:`${period.month}-01`,end:next.toISOString().slice(0,10)})
}
const paise=z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER)
export const reportTotalsSchema=z.object({incomePaise:paise,grossExpenditurePaise:paise,refundsPaise:paise,netExpenditurePaise:paise,netSavingsPaise:paise,transactionCount:z.number().int().nonnegative(),incomeCount:z.number().int().nonnegative(),expenseCount:z.number().int().nonnegative(),refundCount:z.number().int().nonnegative()}).strict()
export const financialReportSchema=z.object({period:reportPeriodSchema,range:z.object({start:z.string(),end:z.string()}).strict(),generatedAt:z.string().datetime(),totals:reportTotalsSchema,categories:z.array(z.object({category:z.string(),totals:reportTotalsSchema}).strict()),records:z.array(transactionSchema)}).strict()
export type FinancialReport=z.infer<typeof financialReportSchema>
function totals(records:readonly Transaction[]){
 const summary=summarizeTransactions(records),expenses=records.filter(item=>item.type==='expense'&&!item.refundOf),refunds=records.filter(item=>!!item.refundOf)
 return {incomePaise:summary.incomePaise,grossExpenditurePaise:summarizeTransactions(expenses).expenditurePaise,refundsPaise:Math.abs(summarizeTransactions(refunds).expenditurePaise),netExpenditurePaise:summary.expenditurePaise,netSavingsPaise:summary.netPaise,transactionCount:records.length,incomeCount:records.filter(item=>item.type==='income'&&!item.refundOf).length,expenseCount:expenses.length,refundCount:refunds.length}
}
export function createFinancialReport(records:readonly Transaction[],input:ReportPeriod,now:Date):FinancialReport{
 const period=reportPeriodSchema.parse(input),range=reportRange(period),selected=filterTransactions(records,range).sort((a,b)=>Date.parse(a.dateTime)-Date.parse(b.dateTime)||a.id.localeCompare(b.id))
 const categories=[...new Set(selected.map(item=>item.category))].sort().map(category=>({category,totals:totals(selected.filter(item=>item.category===category))}))
 return financialReportSchema.parse({period,range,generatedAt:now.toISOString(),totals:totals(selected),categories,records:selected})
}
export function reportFilename(period:ReportPeriod){const range=reportRange(period);return `FinTrk_Transactions_${period.type==='monthly'?period.month:period.type==='yearly'?String(period.year).padStart(4,'0'):`${range.start}_to_${range.end}`}.csv`}
export function inrDecimal(amountPaise:number){
 if(!Number.isSafeInteger(amountPaise))throw new RangeError('Invalid monetary amount.')
 const value=BigInt(amountPaise),absolute=value<0n?-value:value
 return `${value<0n?'-':''}${absolute/100n}.${String(absolute%100n).padStart(2,'0')}`
}
export function csvCell(value:string){
 // Quote every cell, and neutralize formula prefixes even behind invisible whitespace.
 const leading=value.replace(/^[\s\u0000-\u001f\u007f\u200b-\u200f\u2060\ufeff]+/u,'')
 const safe=/^[=+\-@]/u.test(leading)||/^[\t\r\n]/u.test(value)?`'${value}`:value
 return `"${safe.replaceAll('"','""')}"`
}
// TODO: Remove or replace the Transaction ID export column in a future export-format revision.
export const transactionExportHeaders=['Transaction ID','Date (Asia/Kolkata)','Time (Asia/Kolkata)','Description','Type','Amount (INR)','Category','Payment method','Merchant','Notes','Time precision','Refund of transaction ID']
export function transactionExportRows(records:readonly Transaction[]){
 const clock=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'})
 return records.map(item=>[item.id,reportingDate(item.dateTime),item.timePrecision?'':clock.format(new Date(item.dateTime)),item.description,item.refundOf?'Refund':item.type==='income'?'Income':'Expense',inrDecimal(item.amountPaise),item.category,item.paymentMethod,item.merchant??'',item.notes??'',item.timePrecision??'exact',item.refundOf??''])
}
export function reportCsv(report:FinancialReport){
 return '\ufeff'+[transactionExportHeaders,...transactionExportRows(report.records)].map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n'
}
