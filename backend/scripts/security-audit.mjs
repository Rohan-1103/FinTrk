// Local credential audit: emit locations/categories only, never secret contents.
import {readFile,readdir,stat} from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
import {resolve,relative,extname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseEnv} from 'node:util'

export function credentialKinds(text,secrets=[]){
 const kinds=[]
 if(/gsk_[A-Za-z0-9]{24,}|sb_secret_[A-Za-z0-9]{30,}|GOCSPX-[A-Za-z0-9_-]{20,}|ya29\.[A-Za-z0-9_-]{30,}|1\/\/[A-Za-z0-9_-]{30,}|\d{6,}-[a-z0-9]+\.apps\.googleusercontent\.com|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(text))kinds.push('credential signature')
 for(const match of text.matchAll(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g))try{if(JSON.parse(Buffer.from(match[0].split('.')[1],'base64url').toString()).role==='service_role'){kinds.push('privileged database token');break}}catch{/* Not a JWT-shaped credential. */}
 if(secrets.some(secret=>secret.length>=16&&text.includes(secret)))kinds.push('configured backend secret')
 return kinds
}
export async function auditRepository(root){
 const secrets=[]
 for(const file of ['backend/.env','.env'])try{const env=parseEnv(await readFile(resolve(root,file),'utf8'));for(const key of ['GROQ_API_KEY','SUPABASE_SERVICE_ROLE_KEY','SUPABASE_JWT_SECRET','GOOGLE_CLIENT_ID','GOOGLE_CLIENT_SECRET','GOOGLE_TOKEN_ENCRYPTION_KEY','GOOGLE_TOKEN_ENCRYPTION_KEY_PREVIOUS'])if(env[key])secrets.push(env[key])}catch{/* Optional local secret file. */}
 const files=new Set(),findings=[]
 const ignored=new Set(['.git','node_modules','.cache','output','coverage','test-results','playwright-report','.agents','.codex'])
 async function walk(directory){for(const item of await readdir(directory,{withFileTypes:true})){if(ignored.has(item.name)||item.isSymbolicLink()||item.name==='.env'||item.name.startsWith('.env.')&&item.name!=='.env.example')continue;const path=resolve(directory,item.name);if(item.isDirectory())await walk(path);else if(/\.(?:[cm]?js|tsx?|json|map|md|html|css|sql|ya?ml|toml|txt)$/.test(item.name)||['Dockerfile','.env.example'].includes(item.name))files.add(path)}}
 await walk(root)
 const git=(args,input)=>execFileSync('git',['-c','core.fsmonitor=false',...args],{cwd:root,input,maxBuffer:80*1024*1024})
 for(const name of git(['ls-files','-z']).toString().split('\0').filter(Boolean))if(!/\.(?:wav|mp3|webm|png|jpe?g|woff2?|ico|pdf)$/i.test(name))files.add(resolve(root,name))
 for(const file of files){if((await stat(file)).size>10*1024*1024)throw new Error('Audit text file exceeds the bounded scan size');const content=await readFile(file,'utf8');for(const kind of credentialKinds(content,secrets))findings.push({location:relative(root,file).replaceAll('\\','/'),kind})}
 const objects=git(['rev-list','--objects','--all']).toString().trim().split('\n').map(line=>{const index=line.indexOf(' ');return {id:index<0?line:line.slice(0,index),path:index<0?'':line.slice(index+1)}})
 const textObjects=objects.filter(item=>item.path&&!/\.(?:wav|mp3|webm|png|jpe?g|woff2?|ico|pdf)$/i.test(item.path))
 // Read reachable text blobs once, including files deleted in later commits.
 const output=git(['cat-file','--batch'],textObjects.map(item=>item.id).join('\n')+'\n')
 let offset=0,historyBlobs=0
 for(const object of textObjects){const end=output.indexOf(10,offset),header=output.subarray(offset,end).toString().split(' '),size=Number(header[2]);offset=end+1;const bytes=output.subarray(offset,offset+size);offset+=size+1;if(header[1]!=='blob')continue;historyBlobs++;for(const kind of credentialKinds(bytes.toString('utf8'),secrets))findings.push({location:`history:${object.id}:${object.path}`,kind})}
 return {scannedWorkingAndBuildFiles:files.size,scannedReachableHistoryBlobs:historyBlobs,configuredSecretsCompared:secrets.length,findings,limitations:'Signature and exact-local-secret matching; not a proof against unknown/encoded secrets or unreachable Git objects. Intentional .env, node_modules and ignored scratch/log directories are excluded from working-tree scanning. Reachable tracked text history is included.'}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const result=await auditRepository(resolve(fileURLToPath(new URL('../..',import.meta.url))))
 console.log(JSON.stringify(result,null,2));if(result.findings.length)process.exitCode=1
}
