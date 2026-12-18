import {t} from './i18n'
import type { FinancialAnswer, FinancialQuery } from '@fintrk/transactions'
import ExpenseChart from './ExpenseChart'
import {allocationNotices} from '@fintrk/transactions/planning'

const metrics: Record<FinancialQuery['language'], string[]> = {
  English: ['Total income', 'Total expenditure', 'Net savings', 'Savings rate', 'Transaction count', 'Category-wise expenditure', 'Payment method-wise expenditure', 'Highest expense', 'Average daily expenditure', 'Remaining budget', 'Savings goal progress'],
  Hindi: ['कुल आय', 'कुल खर्च', 'शुद्ध बचत', 'बचत दर', 'लेनदेन की संख्या', 'श्रेणी के अनुसार खर्च', 'भुगतान विधि के अनुसार खर्च', 'सबसे बड़ा खर्च', 'औसत दैनिक खर्च', 'शेष बजट', 'बचत लक्ष्य की प्रगति'],
  Hinglish: ['Kul income', 'Kul kharcha', 'Net bachat', 'Bachat rate', 'Transactions ki ginti', 'Category ke hisaab se kharcha', 'Payment method ke hisaab se kharcha', 'Sabse bada kharcha', 'Roz ka ausat kharcha', 'Bacha hua budget', 'Savings goal ki progress'],
  Marathi: ['एकूण उत्पन्न', 'एकूण खर्च', 'निव्वळ बचत', 'बचतीचा दर', 'व्यवहारांची संख्या', 'श्रेणीनुसार खर्च', 'देयक पद्धतीनुसार खर्च', 'सर्वात मोठा खर्च', 'सरासरी दैनिक खर्च', 'शिल्लक बजेट', 'बचत ध्येयाची प्रगती'],
  Gujarati: ['કુલ આવક', 'કુલ ખર્ચ', 'ચોખ્ખી બચત', 'બચત દર', 'વ્યવહારોની સંખ્યા', 'શ્રેણી મુજબ ખર્ચ', 'ચુકવણી પદ્ધતિ મુજબ ખર્ચ', 'સૌથી મોટો ખર્ચ', 'સરેરાશ દૈનિક ખર્ચ', 'બાકી બજેટ', 'બચત લક્ષ્યની પ્રગતિ'],
  Bengali: ['মোট আয়', 'মোট ব্যয়', 'নিট সঞ্চয়', 'সঞ্চয়ের হার', 'লেনদেনের সংখ্যা', 'বিভাগ অনুযায়ী ব্যয়', 'পেমেন্ট পদ্ধতি অনুযায়ী ব্যয়', 'সর্বোচ্চ ব্যয়', 'দৈনিক গড় ব্যয়', 'অবশিষ্ট বাজেট', 'সঞ্চয় লক্ষ্যের অগ্রগতি'],
}
const copy: Record<FinancialQuery['language'], string[]> = {
  English: ['For this period', 'No matching transactions in this period.', 'No matching goal is available for this period.', 'Several goals match. Please ask again with the exact goal name.', 'Not available', 'Previous period', 'Change', 'View contributing transactions', 'No contributing transactions.', 'Goal contributions', 'Progress uses the full configured goal period.', 'No income; savings rate is undefined.', 'No percentage comparison is available from a zero baseline.', 'Average uses every calendar day in the period.', 'Budget exceeded by', 'Percentage points'],
  Hindi: ['इस अवधि में', 'इस अवधि में कोई संबंधित लेनदेन नहीं है।', 'इस अवधि के लिए कोई संबंधित लक्ष्य उपलब्ध नहीं है।', 'कई लक्ष्य मिले। कृपया लक्ष्य का सही नाम देकर फिर पूछें।', 'उपलब्ध नहीं', 'पिछली अवधि', 'बदलाव', 'संबंधित लेनदेन देखें', 'कोई संबंधित लेनदेन नहीं।', 'लक्ष्य में योगदान', 'प्रगति लक्ष्य की पूरी निर्धारित अवधि के लिए है।', 'आय नहीं है; बचत दर निर्धारित नहीं है।', 'पिछला मान शून्य होने से प्रतिशत तुलना उपलब्ध नहीं है।', 'औसत में अवधि का हर दिन शामिल है।', 'बजट से अधिक खर्च', 'प्रतिशत अंक'],
  Hinglish: ['Is period mein', 'Is period mein koi matching transaction nahi hai.', 'Is period ke liye matching goal nahi mila.', 'Kai goals mile. Exact goal name ke saath phir poochhein.', 'Available nahi', 'Pichhla period', 'Badlav', 'Related transactions dekhein', 'Koi related transaction nahi.', 'Goal contributions', 'Progress goal ke poore configured period ki hai.', 'Income nahi hai; savings rate available nahi.', 'Zero baseline se percentage comparison available nahi hai.', 'Average mein period ka har calendar day shaamil hai.', 'Budget se zyada kharcha', 'Percentage points'],
  Marathi: ['या कालावधीत', 'या कालावधीत संबंधित व्यवहार नाहीत.', 'या कालावधीसाठी संबंधित ध्येय उपलब्ध नाही.', 'अनेक ध्येये सापडली. ध्येयाचे अचूक नाव देऊन पुन्हा विचारा.', 'उपलब्ध नाही', 'मागील कालावधी', 'बदल', 'संबंधित व्यवहार पहा', 'संबंधित व्यवहार नाहीत.', 'ध्येयातील योगदान', 'प्रगती ध्येयाच्या संपूर्ण निर्धारित कालावधीसाठी आहे.', 'उत्पन्न नाही; बचतीचा दर निश्चित नाही.', 'मागील मूल्य शून्य असल्याने टक्केवारी तुलना उपलब्ध नाही.', 'सरासरीत कालावधीतील प्रत्येक दिवस समाविष्ट आहे.', 'बजेटपेक्षा जास्त खर्च', 'टक्केवारी गुण'],
  Gujarati: ['આ સમયગાળામાં', 'આ સમયગાળામાં સંબંધિત વ્યવહારો નથી.', 'આ સમયગાળા માટે સંબંધિત લક્ષ્ય ઉપલબ્ધ નથી.', 'ઘણાં લક્ષ્યો મળ્યાં. લક્ષ્યના ચોક્કસ નામ સાથે ફરી પૂછો.', 'ઉપલબ્ધ નથી', 'અગાઉનો સમયગાળો', 'ફેરફાર', 'સંબંધિત વ્યવહારો જુઓ', 'સંબંધિત વ્યવહારો નથી.', 'લક્ષ્યમાં યોગદાન', 'પ્રગતિ લક્ષ્યના સંપૂર્ણ નિર્ધારિત સમયગાળાની છે.', 'આવક નથી; બચત દર નિર્ધારિત નથી.', 'અગાઉનું મૂલ્ય શૂન્ય હોવાથી ટકાવારી સરખામણી ઉપલબ્ધ નથી.', 'સરેરાશમાં સમયગાળાનો દરેક દિવસ સામેલ છે.', 'બજેટથી વધુ ખર્ચ', 'ટકાવારી પોઇન્ટ'],
  Bengali: ['এই সময়কালে', 'এই সময়কালে সংশ্লিষ্ট লেনদেন নেই।', 'এই সময়কালের জন্য সংশ্লিষ্ট লক্ষ্য উপলব্ধ নেই।', 'একাধিক লক্ষ্য পাওয়া গেছে। সঠিক লক্ষ্যের নাম দিয়ে আবার জিজ্ঞাসা করুন।', 'উপলব্ধ নেই', 'পূর্ববর্তী সময়কাল', 'পরিবর্তন', 'সংশ্লিষ্ট লেনদেন দেখুন', 'সংশ্লিষ্ট লেনদেন নেই।', 'লক্ষ্যে অবদান', 'অগ্রগতি লক্ষ্যের সম্পূর্ণ নির্ধারিত সময়কালের জন্য।', 'আয় নেই; সঞ্চয়ের হার নির্ধারিত নয়।', 'পূর্ববর্তী মান শূন্য হওয়ায় শতাংশ তুলনা উপলব্ধ নেই।', 'গড়ে সময়কালের প্রতিটি দিন অন্তর্ভুক্ত।', 'বাজেটের অতিরিক্ত ব্যয়', 'শতাংশ পয়েন্ট'],
}
const keys = ['income', 'expenditure', 'net_savings', 'savings_rate', 'transaction_count', 'category_expenditure', 'payment_expenditure', 'highest_expense', 'average_daily_expenditure', 'remaining_budget', 'goal_progress']
const locales = { English: 'en-IN', Hindi: 'hi-IN', Hinglish: 'en-IN', Marathi: 'mr-IN', Gujarati: 'gu-IN', Bengali: 'bn-IN' }
export default function FinancialResponse({ answer }: { answer: FinancialAnswer }) {
  const { query, current, previous } = answer
  const words = copy[query.language]
  const title = metrics[query.language][keys.indexOf(query.metric)]
  const locale = locales[query.language]
  const money = (value: number) => new Intl.NumberFormat(locale, { style: 'currency', currency: 'INR' }).format(value / 100)
  const number = (value: number) => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value)
  const format = (value: number | null) => value === null ? words[4] : current.unit === 'paise' ? money(value) : `${number(value)}${current.unit === 'percent' ? '%' : ''}`
  const range = (value: { start: string; end: string }) => `${value.start} → ${value.end}`
  const records = (result: FinancialAnswer['current']) => <details className="mt-4"><summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">{words[7]} ({result.transactions.length})</summary>{!result.transactions.length ? <p>{words[8]}</p> : <ul tabIndex={0} aria-label={words[7]} className="max-h-64 overflow-auto divide-y divide-line">{result.transactions.map(item => <li key={item.id} className="py-2 text-sm"><p>{item.description} · {money(item.amountPaise * (item.refundOf ? -1 : 1))}</p><p className="text-xs text-muted">{new Intl.DateTimeFormat(locale, { timeZone: 'Asia/Kolkata', dateStyle: 'medium' }).format(new Date(item.dateTime))} · {item.category} · {item.paymentMethod}</p></li>)}</ul>}</details>
  return <div lang={locale} className="mt-3 text-sm">
    {query.metric==='goal_progress'&&<p className="mb-3 text-xs text-muted">{allocationNotices[query.language]}</p>}
    <p>{answer.message === 'unavailable_goal' ? words[2] : answer.message === 'ambiguous_goal' ? words[3] : `${words[0]}: ${title} — ${format(current.value)}.`}</p>
    <p className="mt-2 text-xs text-muted">{range(answer.range)}{t(" · Asia/Kolkata")}{query.category && ` · ${query.category}`}{query.paymentMethod && ` · ${query.paymentMethod}`}</p>
    {['unavailable_goal', 'ambiguous_goal'].includes(answer.message) ? null : <>
      {answer.message === 'empty' && <p className="mt-2">{words[1]}</p>}
      <section aria-label={title} className="mt-3 rounded-card border border-line bg-secondary p-4"><h4>{title}</h4><p className="mt-2 break-words text-2xl font-semibold text-primary">{format(current.value)}</p>
        {query.metric === 'savings_rate' && current.value === null && <p className="mt-2">{words[11]}</p>}
        {query.metric === 'average_daily_expenditure' && <p className="mt-2 text-xs">{words[13]}</p>}
        {current.progress && <><p className="mt-3">{current.progress.name} · {money(current.progress.currentPaise)} / {money(current.progress.targetPaise)} · {number(current.progress.percentage)}%</p><progress aria-label={title} max={100} value={Math.min(100, Math.max(0, current.progress.percentage))} className="mt-2 w-full accent-primary" /><p className="mt-2 text-xs">{words[10]}</p>{current.progress.excessPaise > 0 && query.metric === 'remaining_budget' && <p>{words[14]}: {money(current.progress.excessPaise)}</p>}</>}
      </section>
      {current.breakdown.length > 0 && <><ExpenseChart data={current.breakdown} label={title} /><dl>{current.breakdown.map(item => <div key={item.label} className="flex justify-between gap-3 py-1"><dt>{item.label}</dt><dd>{money(item.amountPaise)}</dd></div>)}</dl></>}
      {records(current)}
      {!!current.contributions.length && <details><summary className="cursor-pointer py-3">{words[9]} ({current.contributions.length})</summary><ul>{current.contributions.map(item => <li key={item.id}>{item.date} · {money(item.amountPaise)}</li>)}</ul></details>}
    </>}
    {previous && <section aria-label={words[5]} className="mt-4 border-t border-line pt-4"><h4 className="font-semibold">{words[5]}</h4><p className="mt-1 text-xs">{range(previous.range)}</p><p className="mt-2">{format(previous.result.value)}</p><p>{words[6]}: {previous.difference === null ? words[4] : current.unit === 'percent' ? `${number(previous.difference)} ${words[15]}` : format(previous.difference)}{current.unit !== 'percent' && previous.changePercent !== null && ` (${number(previous.changePercent)}%)`}</p>{previous.changePercent === null && previous.result.value === 0 && <p className="mt-2 text-xs">{words[12]}</p>}{records(previous.result)}</section>}
  </div>
}
