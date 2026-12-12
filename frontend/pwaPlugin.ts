import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import type {Plugin} from 'vite'

export function serviceWorkerSource(assets:string[],version:string){
  return `
const CACHE='fintrk-shell-'+${JSON.stringify(version)};
const ASSETS=${JSON.stringify(assets)};
const ROUTES=['/','/transactions','/goals','/profile','/reports','/insights'];
self.addEventListener('install',event=>event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(ASSETS))));
// Updates wait until explicitly accepted. The first installation activates normally.
self.addEventListener('message',event=>{if(event.data?.type==='ACTIVATE_UPDATE')self.skipWaiting()});
self.addEventListener('activate',event=>event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key.startsWith('fintrk-shell-')&&key!==CACHE).map(key=>caches.delete(key)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',event=>{
 const request=event.request,url=new URL(request.url);
 // Never cache API/authentication responses, uploads, recordings, blobs, third
 // party content, arbitrary files, or URLs with query-string credentials.
 if(url.origin!==self.location.origin||request.method!=='GET'||url.search||url.pathname.startsWith('/api/'))return;
 if(ASSETS.includes(url.pathname)&&url.pathname!=='/'&&url.pathname!=='/index.html'){
   event.respondWith(caches.open(CACHE).then(cache=>cache.match(url.pathname)).then(response=>response||fetch(request)));return;
 }
 if(request.mode==='navigate'&&ROUTES.includes(url.pathname))event.respondWith(
   fetch(request).then(response=>{if(response.status>=500)throw new Error('Unavailable');return response}).catch(()=>
     caches.open(CACHE).then(async cache=>await cache.match('/')||await cache.match('/offline.html')||Response.error())
   )
 );
});`
}

export function pwaPlugin():Plugin{
  return {name:'fintrk-pwa',enforce:'post',generateBundle(_options,bundle){
    const publicFiles=['manifest.webmanifest','offline.html','icons/icon-192.png','icons/icon-512.png','icons/maskable-512.png','icons/apple-touch-icon.png']
    const files=Object.keys(bundle).filter(name=>/\.(?:html|js|css|woff2?)$/.test(name))
    const hash=createHash('sha256')
    for(const name of files.sort()){const item=bundle[name];hash.update(name).update(item.type==='chunk'?item.code:typeof item.source==='string'?item.source:Buffer.from(item.source))}
    for(const name of publicFiles)hash.update(readFileSync(new URL(`./public/${name}`,import.meta.url)))
    this.emitFile({type:'asset',fileName:'offline-worker.js',source:serviceWorkerSource(['/',...files.map(name=>'/'+name),...publicFiles.map(name=>'/'+name)],hash.digest('hex').slice(0,20))})
  }}
}
