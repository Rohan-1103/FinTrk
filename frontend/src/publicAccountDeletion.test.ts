import { readFileSync } from 'node:fs'
import { URL as NodeURL } from 'node:url'
import { fireEvent,waitFor } from '@testing-library/react'
import { afterEach,expect,test,vi } from 'vitest'

const html = readFileSync(new NodeURL('../../backend/account-deletion/index.html',import.meta.url),'utf8')
const script = readFileSync(new NodeURL('../../backend/account-deletion/delete-account.js',import.meta.url),'utf8')
const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T

afterEach(() => {
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

test('a visitor without the app can verify the existing account and explicitly request deletion',async () => {
  const user = {id:'a11ce123-1234-4234-8234-123456789abc',email:'example@example.test'}
  const endpoint = vi.fn(async (path:string,_options:RequestInit) => {
    const payload = path.endsWith('/session') ? {enabled:true,user:null}
      : path.endsWith('/verify') ? {user}
      : path.endsWith('/account') ? {deleted:true}
      : {sent:true}
    return Response.json(payload)
  })
  vi.stubGlobal('fetch',endpoint)
  document.body.innerHTML = new DOMParser().parseFromString(html,'text/html').body.innerHTML
  new Function(script)()
  await waitFor(() => expect(element('signin')).toBeVisible())
  expect(element('deletion')).not.toBeVisible()
  element<HTMLInputElement>('email').value = user.email
  fireEvent.submit(element('signin'))
  await waitFor(() => expect(element('verify')).toBeVisible())
  expect(JSON.parse(endpoint.mock.calls[1][1].body as string))
    .toEqual({email:user.email,intent:'account-deletion'})
  element<HTMLInputElement>('signin-code').value = '123456'
  fireEvent.submit(element('verify'))
  await waitFor(() => expect(element('identity')).toHaveTextContent(user.email))
  expect(element('deletion')).not.toBeVisible()
  fireEvent.submit(element('challenge'))
  await waitFor(() => expect(element('deletion')).toBeVisible())
  expect(element<HTMLInputElement>('confirm').required).toBe(true)
  expect(element<HTMLInputElement>('confirm').checked).toBe(false)
  element<HTMLInputElement>('deletion-code').value = '654321'
  element<HTMLInputElement>('confirm').checked = true
  fireEvent.submit(element('deletion'))
  await waitFor(() => expect(element('status')).toHaveTextContent('Your FinTrk account was deleted.'))
  expect(endpoint).toHaveBeenLastCalledWith('/api/auth/account',expect.objectContaining({
    method:'DELETE',
    headers:expect.objectContaining({'X-FinTrk-Account':user.id}),
    body:JSON.stringify({confirmation:'DELETE_ACCOUNT',code:'654321'}),
  }))
})
