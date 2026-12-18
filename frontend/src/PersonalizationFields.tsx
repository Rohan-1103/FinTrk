import {defaultPersonalization,paymentMethods,categories,type Personalization} from '@fintrk/transactions'
import {t} from './i18n'
const control='mt-2 min-h-11 w-full min-w-0 rounded-control border border-line bg-surface px-3 py-2 text-sm'
export default function PersonalizationFields({value=defaultPersonalization,onChange,disabled}:{value?:Personalization;onChange:(value:Personalization)=>void;disabled:boolean}){
 const set=<K extends keyof Personalization>(key:K,next:Personalization[K])=>onChange({...value,[key]:next})
 const select=<K extends keyof Personalization>(key:K,label:string,options:readonly (readonly [string,string])[])=><label className="block text-sm font-medium">{t(label)}<select disabled={disabled} className={control} value={String(value[key])} onChange={event=>set(key,(key==='weekStart'?Number(event.target.value):event.target.value) as Personalization[K])}>{options.map(([id,name])=><option key={id} value={id}>{t(name)}</option>)}</select></label>
 const alias=(index:number,patch:Partial<Personalization['aliases'][number]>)=>set('aliases',value.aliases.map((item,i)=>i===index?{...item,...patch}:item))
 return <fieldset disabled={disabled} className="min-w-0 space-y-5">
  <legend className="sr-only">{t('Personalization and accessibility')}</legend>
  {select('interfaceLanguage','Interface language',[['en','English'],['hi','हिन्दी'],['mr','मराठी']])}
  {select('assistantLanguage','Assistant response language',['Automatic','English','Hindi','Hinglish','Marathi','Gujarati','Bengali'].map(language=>[language,language]))}
  {select('dashboardPeriod','Default dashboard reporting period',[['today','Today'],['week','This Week'],['month','This Month'],['year','This Year']])}
  {select('preferredPaymentMethod','Preferred payment method',paymentMethods.map(method=>[method,method]))}
  {select('weekStart','Financial week starts on',[['1','Monday'],['0','Sunday'],['6','Saturday']])}
  <p className="text-xs leading-5 text-muted">{t('Week start applies to dashboard reporting. Existing budget start dates, end dates and rollover periods stay as saved.')}</p>
  {select('textSize','Text size',[['standard','Standard'],['large','Large'],['extra-large','Extra large']])}
  {(['highContrast','simplifiedDashboard'] as const).map(key=><label key={key} className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" checked={value[key]} onChange={event=>set(key,event.target.checked)}/>{t(key==='highContrast'?'Higher contrast':'Simplified dashboard')}</label>)}
  <label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" checked={value.reducedMotion==='reduce'} onChange={event=>set('reducedMotion',event.target.checked?'reduce':'system')}/>{t('Reduce motion')}</label>
  <p className="text-xs leading-5 text-muted">{t('Your device’s reduced-motion setting is always respected.')}</p>
  <fieldset className="min-w-0 space-y-4 border-t border-line pt-4"><legend className="text-sm font-semibold">{t('Common descriptions and merchant aliases')}</legend>
   <p className="text-xs leading-5 text-muted">{t('Match an exact description, such as Office chai or Daily auto. Aliases fill proposal defaults only; stated amounts and payment methods take priority. Review before saving.')}</p>
   {value.aliases.map((item,index)=><fieldset key={index} className="min-w-0 space-y-3 rounded-control border border-line p-3"><legend className="px-1 text-xs">{t('Alias')} {index+1}</legend>
    <label className="block text-sm">{t('Alias phrase')}<input className={control} maxLength={80} value={item.phrase} onChange={event=>alias(index,{phrase:event.target.value})}/></label>
    <label className="block text-sm">{t('Transaction description')}<input className={control} maxLength={200} value={item.description} onChange={event=>alias(index,{description:event.target.value})}/></label>
    <label className="block text-sm">{t('Merchant')}<input className={control} maxLength={120} value={item.merchant??''} onChange={event=>alias(index,{merchant:event.target.value})}/></label>
    <label className="block text-sm">{t('Category (optional)')}<select className={control} value={item.category??''} onChange={event=>{const {category:_old,...rest}=item;set('aliases',value.aliases.map((entry,i)=>i===index?event.target.value?{...rest,category:event.target.value as typeof item.category}:rest:entry))}}><option value="">{t('No override')}</option>{categories.filter(category=>category!=='Salary').map(category=><option key={category} value={category}>{t(category)}</option>)}</select></label>
    <label className="block text-sm">{t('Payment method (optional)')}<select className={control} value={item.paymentMethod??'Unspecified'} onChange={event=>alias(index,{paymentMethod:event.target.value as typeof item.paymentMethod})}>{paymentMethods.map(method=><option key={method} value={method}>{t(method)}</option>)}</select></label>
    <button type="button" className="min-h-11 rounded-control border border-line px-3 text-sm" onClick={()=>set('aliases',value.aliases.filter((_,i)=>i!==index))}>{t('Remove alias')}</button>
   </fieldset>)}
   <button type="button" disabled={value.aliases.length>=30} className="min-h-11 rounded-control border border-line px-3 text-sm disabled:opacity-50" onClick={()=>set('aliases',[...value.aliases,{phrase:'',description:''}])}>{t('Add alias')}</button>
  </fieldset>
 </fieldset>
}
