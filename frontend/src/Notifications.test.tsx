import {refreshAuthentication} from './authentication'
import {act,render,screen,within,waitFor} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {MemoryRouter} from 'react-router-dom'
import {expect,test,vi} from 'vitest'
import {ApplicationRoutes} from './App'
import {notificationApi,notificationRequest,guestDataApi,transactionApi,authenticationApi} from './test/transactionApi'
import {refreshGoals} from './goalStorage'
import {refreshTransactions} from './transactionStorage'
import {reportingDate} from './financialCalculations'
import {defaultNotificationPreferences} from '@fintrk/transactions/notifications'
const show=(path='/')=>render(<MemoryRouter initialEntries={[path]}><ApplicationRoutes/></MemoryRouter>)
async function fixture(){const date=reportingDate(new Date()),id=crypto.randomUUID();guestDataApi.goals.goals=[{id,name:'Food budget',type:'spending',targetPaise:100000,period:'custom',startDate:date,endDate:date,category:'Food & Drink'}];transactionApi.records=[{id:crypto.randomUUID(),type:'expense',amountPaise:81000,description:'Lunch',category:'Food & Drink',paymentMethod:'UPI',dateTime:new Date().toISOString(),source:'manual'}];await refreshGoals();await refreshTransactions();return id}
async function inbox(){await userEvent.click(await screen.findByRole('button',{name:'Notifications, 1 unread'}));return screen.getByRole('dialog',{name:'Notifications'})}

test('each unread notification has exactly two actions and marking read removes it immediately',async()=>{
 await fixture();const user=userEvent.setup();show();const dialog=await inbox()
 const item=within(dialog).getByRole('listitem')
 expect(within(item).getAllByRole('button').map(button=>button.textContent)).toEqual(['View details','Mark as read'])
 await user.click(within(item).getByRole('button',{name:'Mark as read'}))
 expect(dialog).toHaveTextContent('No alerts to show.')
 expect(screen.getByRole('button',{name:'Notifications, 0 unread'})).toBeInTheDocument()
 expect(notificationApi.state.items[0].state).toBe('read')
 await user.click(within(dialog).getByRole('button',{name:'Refresh alerts'}))
 expect(dialog).toHaveTextContent('No alerts to show.')
})

test('View details marks an alert read and opens its exact budget',async()=>{
 const id=await fixture();show();const dialog=await inbox()
 await userEvent.click(within(dialog).getByRole('button',{name:'View details'}))
 await screen.findByRole('heading',{name:'Food budget'})
 expect(document.getElementById(`goal-${id}`)).toBeInTheDocument()
 expect(notificationApi.state.items[0].state).toBe('read')
})

test('reading hides an item before its request finishes and restores it after a failed write',async()=>{
 await fixture();show();const dialog=await inbox()
 const original=notificationRequest.getMockImplementation()!
 let complete!:(response:Response)=>void
 const pending=new Promise<Response>(resolve=>{complete=resolve})
 notificationRequest.mockImplementation((url,options)=>{if(url.endsWith('/state')){notificationRequest.mockImplementation(original);return pending}return original(url,options)})
 await userEvent.click(within(dialog).getByRole('button',{name:'Mark as read'}))
 expect(dialog).toHaveTextContent('No alerts to show.')
 await act(async()=>{complete(new Response(JSON.stringify({error:'Unavailable'}),{status:503}));await pending})
 await within(dialog).findByText('Could not update this notification. Try again.')
 expect(within(dialog).getByRole('button',{name:'Mark as read'})).toBeEnabled()
 expect(notificationApi.state.items[0].state).toBe('unread')
})

test('Profile enables each alert independently and saves thresholds and daily reminder configuration',async()=>{
 const user=userEvent.setup();show('/profile');const region=await screen.findByRole('region',{name:'Alerts and reminders'})
 await user.click(await within(region).findByLabelText('Budget utilization thresholds'));await user.click(within(region).getByLabelText('Daily expense logging reminder'))
 const thresholds=within(region).getByLabelText('Budget thresholds (%; comma separated)');await user.clear(thresholds);await user.type(thresholds,'75, 95')
 await user.clear(within(region).getByLabelText('Daily reminder time (India)'));await user.type(within(region).getByLabelText('Daily reminder time (India)'),'00:00')
 await user.click(within(region).getByRole('button',{name:'Save alert settings'}));await within(region).findByRole('status')
 expect(notificationApi.state.preferences).toMatchObject({budgetThresholds:[75,95],dailyTime:'00:00',enabled:{budget_threshold:false,daily_logging:true}})
 expect(within(region).getByText(/not scheduled while the browser is closed/)).toBeInTheDocument()
})

test('financial corrections refresh alerts while active and preserve resolved history without unread badges',async()=>{
 await fixture();show();const dialog=await inbox();transactionApi.records[0].amountPaise=100;await refreshTransactions()
 await waitFor(()=>expect(screen.getByRole('button',{name:'Notifications, 0 unread'})).toBeInTheDocument())
 expect(dialog).toHaveTextContent('No alerts to show.');expect(notificationApi.state.items).toHaveLength(1);expect(notificationApi.state.items[0].active).toBe(false)
})

test('empty inbox and retryable service failures do not fabricate financial alerts',async()=>{
 notificationRequest.mockImplementationOnce(async()=>new Response(JSON.stringify({error:'Unavailable'}),{status:503}))
 show();await userEvent.click(screen.getByRole('button',{name:'Notifications, 0 unread'}))
 expect(screen.getByRole('dialog',{name:'Notifications'})).toHaveTextContent('Loading notifications')
 await waitFor(()=>expect(screen.getByRole('alert')).toHaveTextContent('Notifications could not be refreshed'))
 await userEvent.click(screen.getByRole('button',{name:'Refresh alerts'}));await screen.findByText('No alerts to show.')
 expect(notificationApi.state.items).toEqual([])
})

test('browser permission is requested only by explicit Profile action and one fresh eligible alert is claimed once',async()=>{
 const previous=globalThis.Notification,requests=vi.fn(async()=>{MockNotification.permission='granted';return 'granted' as const}),delivered=vi.fn()
 class MockNotification{static permission='default';static requestPermission=requests;onclick:(()=>void)|null=null;constructor(title:string,options:unknown){delivered(title,options)}close(){}}
 vi.stubGlobal('Notification',MockNotification)
 try{
  const user=userEvent.setup();show('/profile');const region=await screen.findByRole('region',{name:'Alerts and reminders'});await within(region).findByRole('button',{name:'Allow browser notifications'})
  expect(requests).not.toHaveBeenCalled();await user.click(within(region).getByRole('button',{name:'Allow browser notifications'}));expect(requests).toHaveBeenCalledTimes(1)
  await user.click(within(region).getByRole('button',{name:'Save alert settings'}));await screen.findByText('Alert settings saved.')
  await fixture();await waitFor(()=>expect(delivered).toHaveBeenCalledTimes(1));window.dispatchEvent(new Event('focus'));await new Promise(resolve=>setTimeout(resolve,350));expect(delivered).toHaveBeenCalledTimes(1)
  expect(delivered).toHaveBeenCalledWith('FinTrk reminder',expect.objectContaining({body:'Open FinTrk to review an in-app financial alert.'}));expect(notificationApi.state.items[0].browserClaimed).toBe(true)
 }finally{vi.stubGlobal('Notification',previous)}
})

test('unsupported notifications keep in-app preferences available without requesting permission',async()=>{
 const previous=globalThis.Notification;vi.stubGlobal('Notification',undefined)
 try{show('/profile');const region=await screen.findByRole('region',{name:'Alerts and reminders'});await within(region).findByText(/This browser does not support notifications/);expect(within(region).queryByRole('button',{name:'Allow browser notifications'})).not.toBeInTheDocument();expect(notificationApi.state.preferences).toEqual(defaultNotificationPreferences)}finally{vi.stubGlobal('Notification',previous)}
})

test('summary destinations load the same date range used to calculate the alert',async()=>{
 show('/insights?start=2026-11-01&end=2026-11-30');expect(await screen.findByLabelText('Selected insight range')).toHaveTextContent('Selected: 2026-11-01 to 2026-11-30')
})


test('reset reloads alert preferences and clears only the current guest inbox',async()=>{
 notificationApi.state.preferences.enabled.daily_logging=true;notificationApi.state.preferences.dailyTime='00:00'
 const user=userEvent.setup();show('/profile');const region=await screen.findByRole('region',{name:'Alerts and reminders'})
 await waitFor(()=>expect(within(region).getByLabelText('Daily expense logging reminder')).toBeChecked())
 await user.click(screen.getByRole('button',{name:'Reset Guest Data'}));const dialog=screen.getByRole('dialog',{name:'Reset FinTrk guest data?'})
 await user.click(within(dialog).getByRole('checkbox'));await user.click(within(dialog).getByRole('button',{name:'Confirm reset'}))
 await waitFor(()=>expect(screen.getByLabelText('Daily expense logging reminder')).not.toBeChecked());expect(notificationApi.state.preferences).toEqual(defaultNotificationPreferences)
 await waitFor(()=>expect(screen.getByRole('button',{name:'Notifications, 0 unread'})).toBeInTheDocument())
})

test('switching accounts remounts the notification inbox without exposing the previous owner',async()=>{
 await fixture();authenticationApi.enabled=true;await refreshAuthentication();const user=userEvent.setup();show('/profile')
 await screen.findByRole('button',{name:'Notifications, 1 unread'})
 await user.type(screen.getByLabelText('Account email'),'rohangoswami1134@gmail.com');await user.click(screen.getByRole('button',{name:'Send sign-in code'}));await user.type(await screen.findByLabelText('Sign-in code'),'123456');await user.click(screen.getByRole('button',{name:'Verify sign-in code'}))
 await screen.findByRole('button',{name:'Sign out'});await waitFor(()=>expect(screen.getByRole('button',{name:'Notifications, 0 unread'})).toBeInTheDocument());expect(notificationApi.state.items).toEqual([])
 await user.click(screen.getByRole('button',{name:'Sign out'}));await screen.findByLabelText('Account email');await screen.findByRole('button',{name:'Notifications, 1 unread'});expect(notificationApi.state.items[0].title).toContain('Food budget')
})
