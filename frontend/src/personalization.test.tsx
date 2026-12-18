import {act,render,screen,within,waitFor} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {MemoryRouter} from 'react-router-dom'
import {afterEach,expect,test,vi} from 'vitest'
import {defaultPersonalization,voiceLanguages} from '@fintrk/transactions'
import {ApplicationRoutes} from './App'
import {translate} from './i18n'
import {savePreferences,refreshPreferences,loadPreferences,invalidatePreferences,defaultPreferences,getPersonalization} from './preferences'
import {guestDataApi} from './test/transactionApi'
import {getReportingRange} from './financialCalculations'
const profile=()=>render(<MemoryRouter initialEntries={['/profile']}><ApplicationRoutes/></MemoryRouter>)
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals()})

test('Hindi and Marathi catalogs preserve English fallback, interpolation and spacing',()=>{
 expect(translate('Transactions','hi')).toBe('लेन-देन')
 expect(translate('Transactions','mr')).toBe('व्यवहार')
 expect(translate('  Profile ','hi')).toBe('  प्रोफ़ाइल ')
 expect(translate('Untranslated {name}','mr',{name:'Rohan'})).toBe('Untranslated Rohan')
 expect(translate('Transactions','unsupported')).toBe('Transactions')
 expect(translate('constructor','hi')).toBe('constructor')
 expect(translate('Transactions','toString')).toBe('Transactions')
})
test('an earlier browser-local profile draft retains the server personalization settings',async()=>{
 await savePreferences({...defaultPreferences,personalization:{...defaultPersonalization,textSize:'large',aliases:[{phrase:'Daily auto',description:'Commute'}]}})
 localStorage.setItem('fintrk.preferences',JSON.stringify({...defaultPreferences,displayName:'Legacy draft'}))
 expect(loadPreferences()).toMatchObject({displayName:'Legacy draft',personalization:{textSize:'large',aliases:[{phrase:'Daily auto',description:'Commute'}]}})
})
test('all existing voice modes and new personalization persist through a fresh profile load',async()=>{
 const value={...defaultPersonalization,interfaceLanguage:'mr' as const,assistantLanguage:'Hindi' as const,preferredPaymentMethod:'UPI' as const,weekStart:0 as const,textSize:'large' as const,simplifiedDashboard:true,aliases:[{phrase:'Office chai',description:'Office tea'}]}
 for(const language of voiceLanguages){
  await savePreferences({...defaultPreferences,displayName:'Rohan',voiceLanguage:language,personalization:value})
  invalidatePreferences();await refreshPreferences()
  expect(loadPreferences()).toMatchObject({displayName:'Rohan',voiceLanguage:language,personalization:value})
 }
 expect(guestDataApi.profile.personalization).toEqual(value)
})
test('settings save Hindi interface text without changing canonical option values or stored descriptions',async()=>{
 const user=userEvent.setup();profile()
 await user.selectOptions(screen.getByRole('combobox',{name:'Interface language'}),'hi')
 await user.selectOptions(screen.getByRole('combobox',{name:'Preferred payment method'}),'UPI')
 await user.click(screen.getByRole('button',{name:'Add alias'}))
 await user.type(screen.getByLabelText('Alias phrase'),'Office chai')
 await user.type(screen.getByLabelText('Transaction description'),'Office tea')
 await user.click(screen.getByRole('button',{name:'Save preferences'}))
 await screen.findByRole('heading',{name:'प्रोफ़ाइल'})
 expect(screen.getByText('प्राथमिकताएँ सहेजी गईं।')).toBeInTheDocument()
 expect(document.documentElement.lang).toBe('hi')
 expect(screen.getByRole('combobox',{name:'पसंदीदा भुगतान विधि'})).toHaveValue('UPI')
 expect(screen.getByDisplayValue('Office tea')).toBeInTheDocument()
 expect(guestDataApi.profile.personalization?.aliases[0]).toMatchObject({phrase:'Office chai',description:'Office tea'})
 await user.click(screen.getByRole('link',{name:'लेन-देन'}))
 await screen.findByRole('button',{name:'लेन-देन जोड़ें'})
})
test('larger text, high contrast and reduced motion apply globally with system theme switching',async()=>{
 let dark=false;const events=new EventTarget()
 vi.stubGlobal('matchMedia',()=>({get matches(){return dark},addEventListener:events.addEventListener.bind(events),removeEventListener:events.removeEventListener.bind(events)}))
 const user=userEvent.setup();profile()
 await user.selectOptions(screen.getByLabelText('Text size'),'extra-large')
 await user.click(screen.getByLabelText('Higher contrast'));await user.click(screen.getByLabelText('Reduce motion'))
 await user.click(screen.getByRole('button',{name:'Save preferences'}))
 expect(document.documentElement.style.fontSize).toBe('125%')
 expect(document.documentElement.dataset.motion).toBe('reduce');expect(document.documentElement.dataset.contrast).toBe('high')
 expect(document.documentElement.dataset.theme).toBe('light')
 dark=true;act(()=>{events.dispatchEvent(new Event('change'))})
 expect(document.documentElement.dataset.theme).toBe('dark')
 await user.selectOptions(screen.getByLabelText('Appearance'),'light')
 expect(document.documentElement.dataset.theme).toBe('light')
})
test('configured dashboard period and simplified metrics apply without changing existing budget dates',async()=>{
 const goal={id:crypto.randomUUID(),name:'Saved weekly budget',type:'spending' as const,targetPaise:10000,period:'custom' as const,startDate:'2026-12-14',endDate:'2026-12-20',category:null}
 guestDataApi.goals={goals:[goal],contributions:[]}
 await savePreferences({...defaultPreferences,personalization:{...defaultPersonalization,dashboardPeriod:'week',weekStart:0,simplifiedDashboard:true}})
 render(<MemoryRouter><ApplicationRoutes/></MemoryRouter>)
 expect(screen.getByRole('button',{name:'This Week'})).toHaveAttribute('aria-pressed','true')
 expect(screen.queryByRole('region',{name:'Spending trend'})).not.toBeInTheDocument()
 expect(screen.getByRole('region',{name:'Financial overview'})).toBeInTheDocument()
 expect(guestDataApi.goals.goals[0]).toEqual(goal)
 expect(getReportingRange('week',new Date('2026-12-18T12:00Z'),undefined,getPersonalization().weekStart)).toEqual({start:'2026-12-13',end:'2026-12-19'})
})
test('manual transactions use the payment default and retain a user-selected method',async()=>{
 await savePreferences({...defaultPreferences,personalization:{...defaultPersonalization,preferredPaymentMethod:'UPI'}})
 const user=userEvent.setup();render(<MemoryRouter initialEntries={['/transactions']}><ApplicationRoutes/></MemoryRouter>)
 await user.click(screen.getByRole('button',{name:'Add transaction'}))
 const dialog=screen.getByRole('dialog',{name:'Add transaction'})
 expect(within(dialog).getByLabelText('Payment method')).toHaveValue('UPI')
 await user.selectOptions(within(dialog).getByLabelText('Payment method'),'Cash')
 expect(within(dialog).getByLabelText('Payment method')).toHaveValue('Cash')
 await waitFor(()=>expect(screen.getByRole('link',{name:'Skip to main content'})).toHaveAttribute('href','#main-content'))
})
