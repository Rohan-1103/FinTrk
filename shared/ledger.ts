import { z } from 'zod'

// SIX ISO 4217 List One, 2026-09-17. Entries without a numeric minor unit are excluded.
const currencyGroups = [
  'BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF',
  '',
  'AED AFN ALL AMD AOA ARS AUD AWG AZN BAM BBD BDT BMD BND BOB BOV BRL BSD BTN BWP BYN BZD CAD CDF CHE CHF CHW CNY COP COU CRC CUP CVE CZK DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GTQ GYD HKD HNL HTG HUF IDR ILS INR IRR JMD KES KGS KHR KPW KYD KZT LAK LBP LKR LRD LSL MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MXV MYR MZN NAD NGN NIO NOK NPR NZD PAB PEN PGK PHP PKR PLN QAR RON RSD RUB SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TOP TRY TTD TWD TZS UAH USD USN UYU UZS VED VES WST XAD XCD XCG YER ZAR ZMW ZWG',
  'BHD IQD JOD KWD LYD OMR TND',
  'CLF UYW',
]
const digitsByCurrency = new Map(currencyGroups.flatMap((group,minorUnitDigits) =>
  group.split(' ').filter(Boolean).map(currency=>[currency,minorUnitDigits] as const)))
export const ledgerCurrencies = [...digitsByCurrency].sort(([a],[b])=>a.localeCompare(b))
  .map(([currency,minorUnitDigits])=>({currency,minorUnitDigits}))

export const legacyLedger = { currency:'INR',minorUnitDigits:2,reportingTimeZone:'Asia/Kolkata' } as const
export const ledgerSettingsSchema = z.object({
  currency:z.string().regex(/^[A-Z]{3}$/),
  minorUnitDigits:z.number().int().min(0).max(4),
  reportingTimeZone:z.string(),
}).strict()
export type LedgerSettings = z.infer<typeof ledgerSettingsSchema>

export function canonicalReportingTimeZone(value:string):string {
  if (value === 'UTC' || value === 'Etc/UTC' || value === 'Etc/GMT') return 'UTC'
  if (value.length>96 || !/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)+$/.test(value)) {
    throw new RangeError('Choose an IANA reporting time zone.')
  }
  const resolved = new Intl.DateTimeFormat('en',{timeZone:value}).resolvedOptions().timeZone
  return resolved === 'Asia/Calcutta' ? legacyLedger.reportingTimeZone : resolved
}

export function ledgerTimeZones():string[] {
  return [...new Set(['UTC',...Intl.supportedValuesOf('timeZone')].map(canonicalReportingTimeZone))].sort()
}

export function ledgerSetup(value:{currency:string;reportingTimeZone:string}):LedgerSettings {
  const minorUnitDigits = digitsByCurrency.get(value.currency)
  if (minorUnitDigits === undefined) throw new RangeError('Choose a supported ISO 4217 currency.')
  return {currency:value.currency,minorUnitDigits,reportingTimeZone:canonicalReportingTimeZone(value.reportingTimeZone)}
}

export function isLegacyLedger(settings:LedgerSettings) {
  return settings.currency===legacyLedger.currency && settings.minorUnitDigits===legacyLedger.minorUnitDigits &&
    settings.reportingTimeZone===legacyLedger.reportingTimeZone
}

export function parseMinorUnits(value:string,digits:number):number {
  if (!Number.isInteger(digits)||digits<0||digits>4) throw new RangeError('Invalid minor-unit precision.')
  const decimal = /^([0-9]+)(?:\.([0-9]+))?$/.exec(value.trim())
  if (!decimal || (decimal[2]?.length??0)>digits) {
    throw new RangeError('Amount exceeds the currency’s decimal precision.')
  }
  const whole = decimal[1].replace(/^0+(?=[0-9])/,'')
  if (whole.length>16) throw new RangeError('Amount is outside the supported range.')
  const amount = BigInt(whole+(decimal[2]??'').padEnd(digits,'0'))
  if (amount<=0n || amount>BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('Amount is outside the supported range.')
  return Number(amount)
}

const instantFormatters = new Map<string,Intl.DateTimeFormat>()
export function instantReportingDate(value:Date|string,timeZone:string=legacyLedger.reportingTimeZone):string {
  let formatter = instantFormatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'})
    instantFormatters.set(timeZone,formatter)
  }
  const parts = formatter.formatToParts(new Date(value))
  const field = (name:string)=>parts.find(part=>part.type===name)!.value
  return `${field('year')}-${field('month')}-${field('day')}`
}

const approximatePeriods = z.enum(['morning','afternoon','evening','night'])
export const ledgerTimeSchema = z.discriminatedUnion('kind',[
  z.object({kind:z.literal('instant'),instant:z.string().datetime({offset:true})}).strict(),
  z.object({kind:z.literal('day'),date:z.iso.date()}).strict(),
  z.object({kind:z.literal('approximate'),date:z.iso.date(),period:approximatePeriods}).strict(),
])
export type LedgerTime = z.infer<typeof ledgerTimeSchema>

export function legacyLedgerTime(value:{dateTime:string;timePrecision?:'day'|z.infer<typeof approximatePeriods>|null}):LedgerTime {
  if (!value.timePrecision) return {kind:'instant',instant:value.dateTime}
  const date=instantReportingDate(value.dateTime)
  return value.timePrecision==='day' ? {kind:'day',date} : {kind:'approximate',date,period:value.timePrecision}
}

export function ledgerReportingDate(time:LedgerTime,reportingTimeZone:string):string {
  return time.kind==='instant' ? instantReportingDate(time.instant,reportingTimeZone) : time.date
}
