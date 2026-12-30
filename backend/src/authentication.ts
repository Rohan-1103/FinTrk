import { createCipheriv,createDecipheriv,createHash,randomBytes } from 'node:crypto'
import { createClient, type Session, type User } from '@supabase/supabase-js'
import type { Request,Response,RequestHandler } from 'express'
import { z } from 'zod'
import type { ServerConfig } from './config.ts'
import type { Repository } from './repository.ts'
import { accountOwner } from './cloudDatabase.ts'

export class AuthFailure extends Error {
  status: number
  constructor(status: number,message: string) { super(message); this.status = status }
}
export type Account = { id: string; email: string }
export type Tokens = { access_token: string; refresh_token: string }
export interface AuthProvider {
  sendCode(email: string,create: boolean): Promise<void>
  verifyCode(email: string,code: string): Promise<Tokens>
  getUser(accessToken: string): Promise<Account>
  refresh(refreshToken: string): Promise<Tokens>
  active(accessToken: string): Promise<boolean>
  signOut(accessToken: string): Promise<void>
  deleteUser(userId: string): Promise<void>
  migrate(guest: string,userId: string): Promise<void>
}
export function createAuthProvider(config: ServerConfig,transport: typeof fetch = fetch): AuthProvider {
  const options = { auth: { persistSession: false,autoRefreshToken: false,detectSessionInUrl: false },global: { fetch: ((url,init) => transport(url,{ ...init,signal: AbortSignal.timeout(10_000) })) as typeof fetch } }
  const client = () => createClient(config.SUPABASE_URL!,config.SUPABASE_ANON_KEY!,options)
  const admin = () => createClient(config.SUPABASE_URL!,config.SUPABASE_SERVICE_ROLE_KEY!,options)
  function fail(error: { status?: number } | null,invalid = false) {
    if (!error) return
    if (error.status === 429) throw new AuthFailure(429,'Too many authentication requests. Please try again shortly.')
    const rejected=invalid && [400,401,403,422].includes(error.status??0)
    throw new AuthFailure(rejected ? 401 : 503,rejected ? 'Your session is invalid or expired. Please sign in again.' : 'Authentication is unavailable. Please try again.')
  }
  const tokens = (session: Session | null) => {
    if (!session) throw new AuthFailure(401,'No verified session was returned.')
    return { access_token: session.access_token,refresh_token: session.refresh_token }
  }
  return {
    async sendCode(email,create) { const { error } = await client().auth.signInWithOtp({ email,options: { shouldCreateUser: create } }); fail(error) },
    async verifyCode(email,token) { const { data,error } = await client().auth.verifyOtp({ email,token,type: 'email' }); if(error && [400,401,403,422].includes(error.status??0))throw new AuthFailure(401,'Invalid or expired email code. Check the code or request a new one.');fail(error); return tokens(data.session) },
    async getUser(token) {
      const { data,error } = await client().auth.getUser(token); fail(error,true)
      const user: User | null = data.user
      if (!user?.email || !user.email_confirmed_at || user.is_anonymous) throw new AuthFailure(401,'A verified email account is required.')
      return { id: z.string().uuid().parse(user.id),email: user.email }
    },
    async refresh(refresh_token) { const { data,error } = await client().auth.refreshSession({ refresh_token }); fail(error,true); return tokens(data.session) },
    async active(token) {
      const scoped = createClient(config.SUPABASE_URL!,config.SUPABASE_ANON_KEY!,{ ...options,accessToken: async () => token })
      const { data,error } = await scoped.rpc('fintrk_auth_session').abortSignal(AbortSignal.timeout(10_000))
      if (error) throw new AuthFailure(503,'Session validation is unavailable. No guest fallback was used.')
      return data === true
    },
    async signOut(token) { const { error } = await admin().auth.admin.signOut(token,'local'); fail(error,true) },
    async deleteUser(id) { const { error } = await admin().auth.admin.deleteUser(id,false); fail(error) },
    async migrate(guest,userId) {
      const { error } = await admin().rpc('fintrk_migrate_guest',{ p_guest: guest,p_user: userId }).abortSignal(AbortSignal.timeout(10_000))
      if (error?.code === 'PT412') throw new AuthFailure(409,'Guest transfer requires INR and Asia/Kolkata on both ledgers. Guest records were kept.')
      if (error) throw new AuthFailure(error.code === 'PT409' ? 409 : error.code === 'PT404' ? 404 : 503,'Guest migration could not finish. Existing data is preserved; retry or resolve conflicting records.')
    },
  }
}
const cookie = 'fintrk_account'
const challengeCookie = 'fintrk_delete_challenge'
const tokensSchema = z.object({ access_token: z.string().min(1),refresh_token: z.string().min(1),userId: z.string().uuid(),expires: z.number() })
export function createAuthentication(config: ServerConfig,database: Repository,provider?: AuthProvider,clock: () => number = Date.now,lifecycle?:{clearOwner:(owner:string)=>void;prepareDeletion:(owner:string,repo:Repository)=>Promise<()=>Promise<boolean>>}) {
  const enabled = config.authEnabled
  const api = provider ?? (enabled ? createAuthProvider(config) : undefined)
  const key = createHash('sha256').update(`fintrk-auth-cookies:${config.SUPABASE_JWT_SECRET ?? ''}`).digest()
  const read = (req: Request,name: string) => (req.get('Cookie') ?? '').split(';').map(part => part.trim()).find(part => part.startsWith(`${name}=`))?.slice(name.length+1)
  function seal(value: unknown) {
    const iv = randomBytes(12),cipher = createCipheriv('aes-256-gcm',key,iv)
    return Buffer.concat([iv,cipher.update(JSON.stringify(value),'utf8'),cipher.final(),cipher.getAuthTag()]).toString('base64url')
  }
  function unseal(value: string) {
    try {
      if(value.length>3800||!/^[A-Za-z0-9_-]+$/.test(value))throw new Error()
      const bytes = Buffer.from(value,'base64url')
      if(bytes.length<29)throw new Error()
      const decipher = createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12),{authTagLength:16})
      decipher.setAuthTag(bytes.subarray(-16))
      return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12,-16)),decipher.final()]).toString()) as unknown
    } catch { throw new AuthFailure(401,'The session could not be verified. Sign out to continue as a guest.') }
  }
  const cookieOptions = (req: Request) => ({ httpOnly: true,secure: req.secure,sameSite: 'strict' as const,path: '/api' })
  function write(req: Request,res: Response,tokens: Tokens,user: Account) {
    const value = seal({ ...tokens,userId: user.id,expires: clock()+30*24*60*60*1000 })
    if (value.length > 3800) throw new AuthFailure(503,'The authentication session is too large for secure browser storage.')
    res.cookie(cookie,value,{ ...cookieOptions(req),maxAge: 30*24*60*60*1000 })
  }
  function clear(req: Request,res: Response) { res.clearCookie(cookie,cookieOptions(req)); res.clearCookie(challengeCookie,cookieOptions(req));res.clearCookie('fintrk_sheets_flow',{...cookieOptions(req),sameSite:'lax',path:'/api/sheets'}) }
  function claims(token: string) {
    try { return z.object({ exp: z.number(),session_id: z.string().uuid() }).parse(JSON.parse(Buffer.from(token.split('.')[1],'base64url').toString())) }
    catch { throw new AuthFailure(401,'Invalid authentication session.') }
  }
  async function session(req: Request,res: Response) {
    if (!enabled || !read(req,cookie)) return null
    const parsed = tokensSchema.safeParse(unseal(read(req,cookie)!))
    if (!parsed.success || parsed.data.expires <= clock()) throw new AuthFailure(401,'Your session expired. Sign in again or sign out to use guest access.')
    if (req.get('X-FinTrk-Account') && req.get('X-FinTrk-Account') !== parsed.data.userId) throw new AuthFailure(401,'The account changed. Sign in to the original account before retrying.')
    let tokens: Tokens = parsed.data
    const expired = claims(tokens.access_token).exp*1000 <= clock()+5000
    if (expired) tokens = await api!.refresh(tokens.refresh_token)
    const user = await api!.getUser(tokens.access_token)
    if (user.id !== parsed.data.userId || !(await api!.active(tokens.access_token))) throw new AuthFailure(401,'This account session is no longer active. Sign out to use guest access.')
    if (expired) write(req,res,tokens,user)
    return { user,tokens,sessionId: claims(tokens.access_token).session_id }
  }
  const guard: RequestHandler = async (req,res,next) => {
    try {
      const authenticated = await session(req,res)
      if (authenticated) {
        if (!database.forAccount) throw new AuthFailure(503,'Account storage is unavailable.')
        res.locals.account = authenticated.user
        res.locals.accountOwner = accountOwner(authenticated.user.id)
        res.locals.repository = database.forAccount(authenticated.user.id,authenticated.tokens.access_token,authenticated.sessionId)
      }
      const expected=req.get('X-FinTrk-Account')
      if(expected && expected!==authenticated?.user.id)throw new AuthFailure(401,'The account changed. Sign in to the original account before retrying.')
      next()
    } catch (error) { next(error) }
  }
  function requireEnabled() { if (!enabled) throw new AuthFailure(503,'Cloud accounts are not configured. Guest access remains available.') }
  return {
    enabled,guard,session,clear,
    async sendCode(email: string,create = true) { requireEnabled(); await api!.sendCode(email,create) },
    async verify(req: Request,res: Response,email: string,code: string) {
      requireEnabled()
      const tokens = await api!.verifyCode(email,code),user = await api!.getUser(tokens.access_token)
      if (user.email.toLowerCase() !== email.toLowerCase() || !(await api!.active(tokens.access_token))) throw new AuthFailure(401,'The email session could not be verified.')
      claims(tokens.access_token); write(req,res,tokens,user)
      return user
    },
    async signOut(req: Request,res: Response) {
      let revoked = true
      try { const current = await session(req,res); if (current){lifecycle?.clearOwner(accountOwner(current.user.id));await api!.signOut(current.tokens.access_token)} } catch { revoked = false }
      clear(req,res)
      return revoked
    },
    guest(req: Request) {
      const value = read(req,'fintrk_guest_cloud')
      return value && /^[a-f0-9]{64}$/.test(value) ? createHash('sha256').update(value).digest('hex') : null
    },
    async migrate(req: Request,res: Response) {
      requireEnabled()
      const current = await session(req,res)
      if (!current) throw new AuthFailure(401,'Sign in before migrating guest data.')
      const source = this.guest(req)
      if (source) await api!.migrate(source,current.user.id)
      res.clearCookie('fintrk_guest_cloud',cookieOptions(req))
    },
    async deletionCode(req: Request,res: Response) {
      requireEnabled()
      const current = await session(req,res)
      if (!current) throw new AuthFailure(401,'Sign in before deleting an account.')
      await api!.sendCode(current.user.email,false)
      res.cookie(challengeCookie,seal({ userId: current.user.id,sessionId: current.sessionId,expires: clock()+5*60*1000 }),{ ...cookieOptions(req),maxAge: 5*60*1000 })
    },
    async deleteAccount(req: Request,res: Response,code: string) {
      requireEnabled()
      const current = await session(req,res),raw = read(req,challengeCookie)
      if (!current || !raw) throw new AuthFailure(401,'Request a fresh deletion code from your signed-in session.')
      const proof = z.object({ userId: z.string(),sessionId: z.string(),expires: z.number() }).safeParse(unseal(raw))
      if (!proof.success || proof.data.userId !== current.user.id || proof.data.sessionId !== current.sessionId || proof.data.expires < clock()) throw new AuthFailure(401,'The deletion code request expired. Request a new code.')
      const fresh = await api!.verifyCode(current.user.email,code),verified = await api!.getUser(fresh.access_token)
      if (verified.id !== current.user.id || verified.email.toLowerCase() !== current.user.email.toLowerCase() || !(await api!.active(fresh.access_token))) throw new AuthFailure(401,'Account verification failed. Nothing was deleted.')
      const owner=accountOwner(current.user.id)
      const cleanup=await lifecycle?.prepareDeletion(owner,database.forAccount!(current.user.id,current.tokens.access_token)).catch(()=>async()=>false)
      await api!.deleteUser(current.user.id)
      lifecycle?.clearOwner(owner)
      clear(req,res)
      if(cleanup&&!await cleanup())return 'Account deleted. Google access revocation could not be confirmed. Remove FinTrk access in your Google Account settings. Exported spreadsheets and downloaded files remain outside FinTrk.'
    },
  }
}
export type Authentication = ReturnType<typeof createAuthentication>
