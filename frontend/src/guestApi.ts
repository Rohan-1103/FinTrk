import { offlineAccount, cacheAccountValue, cachedAccountValue } from './offlineStorage'
export class GuestRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}
export class GuestRequestTimeout extends Error {
  constructor(path:string){super(`${path==='/auth/session'?'Account verification':path==='/transactions/sync'?'Transaction synchronization':'The server request'} timed out. Retry when connected; pending changes remain saved.`)}
}
let queue: Promise<unknown> = Promise.resolve()

// Serialize all guest-data requests, including the first cookie-creating reads.
export function guestRequest(path: string, options: RequestInit = {}, timeoutMs?:number): Promise<unknown> {
  const scope=offlineAccount()?.id
  const reading=!options.method||options.method==='GET'
  const key=path==='/transactions'||(!reading&&path.startsWith('/transactions/')&&path!=='/transactions/sync')?'transactions':path==='/goals'||(!reading&&path.startsWith('/goals/'))?'goals':path==='/profile'?'profile':undefined
  const operation = async () => {
    if(scope!==offlineAccount()?.id)throw new Error('The active account changed.')
    if(scope&&key&&reading&&navigator.onLine===false){const cached=await cachedAccountValue(key,scope);if(scope!==offlineAccount()?.id)throw new Error('The active account changed.');if(cached!==undefined)return cached;throw new Error('No synchronized local copy is available yet.')}

    const controller = new AbortController()
    // Signed-in sync performs sequential, separately bounded authentication and
    // repository checks. Its deadline must cover the complete server operation.
    const deadline=timeoutMs??(path==='/auth/session'?45_000:path==='/transactions/sync'?60_000:15_000)
    const timeout = window.setTimeout(() => controller.abort(), deadline)
    try {
      const response = await fetch(`/api${path}`, { ...options, credentials: 'same-origin', headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(scope&&!path.startsWith('/auth/')?{'X-FinTrk-Account':scope}:{}), ...options.headers }, signal: controller.signal })
      const data: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        const message = data && typeof data === 'object' && 'error' in data && typeof data.error === 'string' ? data.error : 'Unable to access guest data.'
        throw new GuestRequestError(message,response.status)
      }
      if(scope!==offlineAccount()?.id)throw new Error('The active account changed.')
      if(scope&&key){await cacheAccountValue(key,data,scope);if(key==='transactions'){const cached=await cachedAccountValue(key,scope);if(scope!==offlineAccount()?.id)throw new Error('The active account changed.');return cached}}
      if(scope!==offlineAccount()?.id)throw new Error('The active account changed.')
      return data
    } catch(error){
      if(scope&&key&&reading&&scope===offlineAccount()?.id&&(!(error instanceof GuestRequestError)||error.status>=500)){
        const cached=await cachedAccountValue(key,scope);if(scope!==offlineAccount()?.id)throw new Error('The active account changed.');if(cached!==undefined)return cached
      }
      throw controller.signal.aborted?new GuestRequestTimeout(path):error
    } finally { window.clearTimeout(timeout) }
  }
  const result = queue.then(operation,operation)
  queue = result.catch(() => undefined)
  return result
}
