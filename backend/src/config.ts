import { z } from 'zod'

const optionalText = z.preprocess(value => typeof value === 'string' && value.trim() === '' ? undefined : value, z.string().trim().optional())
function publicKey(value: string) {
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(value)) return true
  try { return JSON.parse(Buffer.from(value.split('.')[1], 'base64url').toString()).role === 'anon' && value.split('.').length === 3 } catch { return false }
}

const environmentSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  TRUST_PROXY: z.enum(['0', '1']).default('0'),
  DATABASE_PATH: z.string().trim().min(1).default('fintrk.sqlite'),
  GOOGLE_CLIENT_ID: optionalText,
  GOOGLE_CLIENT_SECRET: optionalText,
  GOOGLE_REDIRECT_URI: optionalText,
  GOOGLE_TOKEN_ENCRYPTION_KEY: optionalText,
  GOOGLE_TOKEN_ENCRYPTION_KEY_PREVIOUS: optionalText,
  SUPABASE_URL: optionalText,
  SUPABASE_ANON_KEY: optionalText,
  SUPABASE_JWT_SECRET: optionalText,
  SUPABASE_SERVICE_ROLE_KEY: optionalText,
  ASSISTANT_CONTEXT_TTL_SECONDS: z.coerce.number().int().min(30).max(1800).default(300),
  GROQ_TRANSCRIPTION_MODEL: z.string().trim().min(1).default('whisper-large-v3-turbo'),
  GROQ_INTERPRETATION_MODEL: z.string().trim().min(1).default('qwen/qwen3.8-27b'),
  GROQ_API_KEY: z.preprocess(
    value => typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().trim().min(1).optional(),
  ),
}).superRefine((config, context) => {
  const values = [config.SUPABASE_URL, config.SUPABASE_ANON_KEY, config.SUPABASE_JWT_SECRET]
  if (!values.some(Boolean)) {
    if (config.SUPABASE_SERVICE_ROLE_KEY) context.addIssue({ code: 'custom', message: 'Account management requires complete Supabase cloud configuration.' })
    return
  }
  if (!values.every(Boolean)) { context.addIssue({ code: 'custom', message: 'Cloud mode requires SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_JWT_SECRET together. No SQLite fallback is allowed.' }); return }
  try {
    const url = new URL(config.SUPABASE_URL!)
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) throw new Error()
  } catch { context.addIssue({ code: 'custom', path: ['SUPABASE_URL'], message: 'Use the HTTPS Supabase project URL without credentials, path or query.' }) }
  if (!publicKey(config.SUPABASE_ANON_KEY!)) context.addIssue({ code: 'custom', path: ['SUPABASE_ANON_KEY'], message: 'Use a publishable or legacy anon key, never a secret or service-role key.' })
  if (config.SUPABASE_JWT_SECRET!.length < 32) context.addIssue({ code: 'custom', path: ['SUPABASE_JWT_SECRET'], message: 'Provide the project legacy HS256 JWT signing secret (at least 32 characters).' })
  if (config.SUPABASE_SERVICE_ROLE_KEY && !/^sb_secret_[A-Za-z0-9_-]+$/.test(config.SUPABASE_SERVICE_ROLE_KEY)) {
    try { if (JSON.parse(Buffer.from(config.SUPABASE_SERVICE_ROLE_KEY.split('.')[1],'base64url').toString()).role !== 'service_role') throw new Error() }
    catch { context.addIssue({ code: 'custom', path: ['SUPABASE_SERVICE_ROLE_KEY'], message: 'Use a backend-only Supabase secret or legacy service-role key for account management.' }) }
  }
}).transform(config => ({ ...config, storageMode: config.SUPABASE_URL ? 'supabase' as const : 'sqlite' as const, authEnabled: Boolean(config.SUPABASE_URL && config.SUPABASE_SERVICE_ROLE_KEY) }))

export function readConfig(environment: Record<string, string | undefined> = process.env) {
  return environmentSchema.parse(environment)
}

export type ServerConfig = ReturnType<typeof readConfig>
