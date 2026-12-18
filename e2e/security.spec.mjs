import {test,expect,addTransaction} from './helpers.mjs'

test('SPEC 36 production CSP blocks inline code while transaction text remains escaped',async({page})=>{
 await page.addInitScript(()=>{window.securityInlineExecuted=false})
 const response=await page.goto('/transactions')
 expect(response.headers()['content-security-policy']).toContain("script-src 'self'")
 expect(response.headers()['x-frame-options']).toBe('DENY')
 expect(response.headers()['referrer-policy']).toBe('no-referrer')
 await page.evaluate(()=>{
  window.securityInlineExecuted=false
  const script=document.createElement('script');script.textContent='window.securityInlineExecuted=true';document.head.append(script)
 })
 expect(await page.evaluate(()=>window.securityInlineExecuted)).toBe(false)
 const text='<img src=x onerror="window.securityInlineExecuted=true">'
 await addTransaction(page,{description:text})
 await expect(page.getByText(text,{exact:true})).toBeVisible()
 expect(await page.locator('main img[onerror]').count()).toBe(0)
 expect(await page.evaluate(()=>window.securityInlineExecuted)).toBe(false)
})

test('SPEC 36 API responses are non-cacheable and privacy/deletion disclosures are visible',async({page})=>{
 await page.goto('/profile')
 const response=await page.request.get('/api/profile')
 expect(response.headers()['cache-control']).toBe('no-store')
 const privacy=page.getByRole('region',{name:'Privacy',exact:true})
 await expect(privacy.getByText(/cache is not encrypted by FinTrk/)).toBeVisible()
 await expect(privacy.getByText(/cannot promise deletion from external provider systems/)).toBeVisible()
 await expect(privacy.getByText(/downloaded files remain outside FinTrk/)).toBeVisible()
 const blocked=await page.request.post('/api/transactions',{headers:{Origin:'https://untrusted.example'},data:{}})
 expect(blocked.status()).toBe(403)
})
