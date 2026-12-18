// Synthetic, credential-free release measurements. Run after npm run build.
// No provider calls, production records, or financial confirmations are used.
import {mkdtemp,readFile,readdir,writeFile,rm} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {gzipSync} from 'node:zlib'
import {createHash,randomUUID} from 'node:crypto'
import {createServer} from 'node:net'
import {createRequire} from 'node:module'
import {chromium} from '@playwright/test'
import {startServer} from '../e2e/server.mjs'
import {openDatabase} from '../backend/dist/database.js'
import {calculateFinancials} from '../shared/financialCalculations.ts'
import {calculateInsights} from '../shared/insights.ts'

const require=createRequire(new URL('../backend/package.json',import.meta.url))
const Database=require('better-sqlite3')
const report={environment:{node:process.version,platform:process.platform,synthetic:true,remoteAI:false},bundle:[],database:[],api:{},browser:[]}
const percentile=(values,p)=>[...values].sort((a,b)=>a-b)[Math.ceil(values.length*p)-1]
const summary=values=>({samples:values.length,p50Ms:+percentile(values,.5).toFixed(2),p95Ms:+percentile(values,.95).toFixed(2),maxMs:+Math.max(...values).toFixed(2)})
async function measure(operation,count=20){const values=[];for(let i=0;i<count;i++){const start=performance.now();await operation();values.push(performance.now()-start)}return summary(values)}
for(const name of await readdir('frontend/dist/assets'))if(/\.(js|css)$/.test(name)){const bytes=await readFile(join('frontend/dist/assets',name));report.bundle.push({name,bytes:bytes.length,gzipBytes:gzipSync(bytes).length})}
const directory=await mkdtemp(resolve('.cache/spec37-performance-'))
const socket=createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const port=socket.address().port;await new Promise(resolve=>socket.close(resolve))
let server,browser
try{
 server=await startServer(directory,port)
 const base=`http://127.0.0.1:${port}`
 const initial=await fetch(base+'/api/transactions'),cookie=initial.headers.get('set-cookie').split(';')[0]
 const owner=createHash('sha256').update(cookie.split('=')[1]).digest('hex')
 const path=join(directory,'regression.sqlite'),db=new Database(path)
 const insert=db.prepare('INSERT INTO transactions(guest_id,id,type,amountPaise,description,category,paymentMethod,dateTime,source) VALUES(?,?,?,?,?,?,?,?,?)')
 const seed=db.transaction(count=>{for(let i=0;i<count;i++)insert.run(owner,randomUUID(),i%10===0?'income':'expense',10000,'Synthetic release fixture',i%10===0?'Salary':'Food & Drink','UPI',new Date().toISOString(),'manual')})
 const repository=openDatabase(path),range={start:'2026-01-01',end:'2026-12-31'},now=new Date()
 for(const size of [100,1000,10000]){
  const current=db.prepare('SELECT count(*) AS n FROM transactions WHERE guest_id=?').get(owner).n;seed(size-current)
  const records=repository.list(owner)
  report.database.push({records:size,ownerList:await measure(()=>repository.list(owner)),financialCalculation:await measure(()=>calculateFinancials(records,range,now)),insights:await measure(()=>calculateInsights(records,[],'year',range,now),5)})
 }
 report.databasePlan=db.prepare('EXPLAIN QUERY PLAN SELECT id FROM transactions WHERE guest_id=? ORDER BY sequence').all(owner).map(row=>row.detail)
 repository.close();db.close()
 for(const path of ['/api/health','/api/transactions','/api/goals','/api/profile'])report.api[path]=await measure(async()=>{const response=await fetch(base+path,{headers:{Cookie:cookie,Connection:'close'},signal:AbortSignal.timeout(30000)});if(!response.ok)throw Error(path+' failed');await response.arrayBuffer()})
 report.api.deterministicAssistant=await measure(async()=>{const response=await fetch(base+'/api/assistant/interpret',{method:'POST',headers:{Cookie:cookie,Connection:'close','Content-Type':'application/json'},body:JSON.stringify({text:'spent 40 on tea',source:'manual'}),signal:AbortSignal.timeout(30000)});const value=await response.json();if(!response.ok||value.mode!=='parser'||value.status!=='proposals')throw Error('Deterministic assistant failed')})
 browser=await chromium.launch({headless:true})
 for(const path of ['/','/transactions','/insights','/profile']){
  const context=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'})
  await context.addCookies([{name:'fintrk_guest',value:cookie.split('=')[1],url:base,httpOnly:true,sameSite:'Strict'}])
  const page=await context.newPage(),requests={},errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  page.on('request',request=>{const url=new URL(request.url());if(url.pathname.startsWith('/api/'))requests[url.pathname]=(requests[url.pathname]??0)+1})
  await page.addInitScript(()=>{window.__releaseTasks=[];new PerformanceObserver(list=>window.__releaseTasks.push(...list.getEntries().map(entry=>entry.duration))).observe({type:'longtask',buffered:true})})
  const start=performance.now();await page.goto(base+path,{waitUntil:'networkidle'});await page.getByRole('main').waitFor()
  const loadMs=performance.now()-start
  report.browser.push({path,records:10000,loadToNetworkIdleMs:+loadMs.toFixed(2),requests,errors,...await page.evaluate(()=>({longTasks:window.__releaseTasks.length,maxLongTaskMs:Math.max(0,...window.__releaseTasks),domElements:document.querySelectorAll('*').length,overflow:document.documentElement.scrollWidth>innerWidth+1}))})
  await context.close()
 }
}finally{
 if(browser)await browser.close()
 if(server)await server.stop()
 // Only this invocation's mkdtemp directory inside the repository cache.
 if(!directory.startsWith(resolve('.cache')+'\\')&&!directory.startsWith(resolve('.cache')+'/'))throw Error('Unsafe cleanup path')
 await rm(directory,{recursive:true,force:true})
}
const destination=process.argv[2]??'output/spec37-performance.json'
await writeFile(destination,JSON.stringify(report,null,2)+'\n')
console.log(JSON.stringify(report,null,2))
