import { closeSync, fstatSync, openSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'

import { checkAccentContrast, isSafeLogoUrl, normalizeHexColor } from './branding'

const SECRET_KEYS = [
  'DATABASE_URL',
  'REDIS_URL',
  'AUTH_SECRET',
  'AUTH_SECRET_PREVIOUS',
  'WEB_SERVICE_TOKEN',
  'AUTH_GITHUB_SECRET',
  'AUTH_GOOGLE_SECRET',
  'AUTH_KEYCLOAK_SECRET',
] as const

function readSecretFile(filePath: string): string | undefined {
  let fd: number
  try {
    fd = openSync(filePath, 'r')
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') return undefined
    throw err
  }
  try {
    if (!fstatSync(fd).isFile()) return undefined
    return readFileSync(fd, 'utf8').replace(/\r?\n$/, '')
  } finally {
    closeSync(fd)
  }
}

function readEnvWithSecrets(): Record<string, string | undefined> {
  const merged: Record<string, string | undefined> = { ...process.env }
  const secretsDir = merged.LDK_SECRETS_DIR || '/run/secrets'
  for (const key of SECRET_KEYS) {
    if (merged[key]) continue
    const filePath = merged[`${key}_FILE`]
    if (filePath) {
      const fromFile = readSecretFile(filePath)
      if (fromFile !== undefined) {
        merged[key] = fromFile
        continue
      }
    }
    const fromMounted = readSecretFile(join(secretsDir, key))
    if (fromMounted !== undefined) {
      merged[key] = fromMounted
    }
  }
  return merged
}

/**
 * Fail fast on misconfiguration instead of surfacing it as a runtime 500 in the
 * middle of a stream. Parsed once per process on first import.
 */
/** A whole number of days, 0 or more; empty (as Compose passes unset) means 0, off. */
function retentionDays(name: string) {
  return z.preprocess(
    (value) => (value === '' || value === undefined ? 0 : value),
    z.coerce
      .number({ message: `${name} must be a number of days` })
      .int(`${name} must be a whole number of days`)
      .min(0, `${name} cannot be negative`),
  )
}

function isHttpUrl(value: string): boolean {
  try {
    const protocol = new URL(value).protocol
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

const httpUrl = () => z.string().url().refine(isHttpUrl, 'Must use http:// or https://')

const serverSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),

  AUTH_SECRET: z
    .string()
    .min(32, 'AUTH_SECRET must be at least 32 characters (openssl rand -base64 32)')
    // A copied example value is public, and anyone holding it can forge a session.
    .refine(
      (value) => !/^(replace|change)[-_ ]?me/i.test(value),
      'AUTH_SECRET is a placeholder; generate a real one with openssl rand -base64 32',
    ),
  /**
   * The AUTH_SECRET before a rotation. SSO client secrets saved in the admin
   * console are encrypted under AUTH_SECRET; with this set, the ones sealed
   * under the old value are re-encrypted under the new one at startup. Remove
   * it once the web app has restarted with it.
   */
  AUTH_SECRET_PREVIOUS: z
    .union([z.string().min(32), z.literal('')])
    .optional()
    .transform((value) => value || undefined),
  AUTH_URL: httpUrl().optional(),
  AUTH_TRUST_HOST: z.coerce.boolean().default(true),

  // Optional OAuth — providers are registered only when both halves are present.
  AUTH_GITHUB_ID: z.string().optional(),
  AUTH_GITHUB_SECRET: z.string().optional(),
  AUTH_GOOGLE_ID: z.string().optional(),
  AUTH_GOOGLE_SECRET: z.string().optional(),

  // Legacy SSO from the environment: one OIDC issuer, shown as "Internal SSO".
  // Admin -> Sign-in providers is the usual way to add one.
  // Registered only when id, secret and issuer are all set.
  AUTH_KEYCLOAK_ID: z.string().optional(),
  AUTH_KEYCLOAK_SECRET: z.string().optional(),
  /** The issuer as browsers and tokens name it, e.g. https://sso.example.com/realms/company. */
  AUTH_KEYCLOAK_ISSUER: z.union([httpUrl(), z.literal('')]).optional(),
  /**
   * How this server reaches the same issuer when the public URL does not
   * resolve here (inside Docker it points back at this container).
   */
  AUTH_KEYCLOAK_INTERNAL_ISSUER: z.union([httpUrl(), z.literal('')]).optional(),

  /**
   * OpenAI-compatible endpoint. Defaults to the llm-dev-kit rag-service, which
   * exposes /v1/chat/completions with retrieval-augmented answers.
   */
  LLM_BASE_URL: httpUrl().default('http://localhost:8080/api/rag/v1'),
  /**
   * core-api's base URL (the lite profile). When set, chat goes to its /v1 in
   * the user's personal workspace instead of LLM_BASE_URL.
   */
  CORE_API_URL: z
    .union([httpUrl(), z.literal('')])
    .optional()
    .transform((value) => value || undefined),
  /**
   * The web app's credential for core-api's internal calls (keeping the shared
   * team workspace in step with users' roles). Must equal core-api's
   * WEB_SERVICE_TOKEN. Needed whenever CORE_API_URL is set.
   */
  WEB_SERVICE_TOKEN: z
    .union([z.string().min(32), z.literal('')])
    .optional()
    .transform((value) => value || undefined),
  /**
   * Only for a backend that is not this repo's rag-service (raw Ollama, a
   * hosted API). Unset, or a `sk-local*` placeholder, means "rag-service":
   * each request then carries the signed-in user's own access token.
   */
  LLM_API_KEY: z
    .string()
    .optional()
    .transform((value) => (value && !value.startsWith('sk-local') ? value : undefined)),
  DEFAULT_MODEL: z.string().default('llama3.1'),
  LLM_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  /** Answers slower than this are flagged "slow" on the admin observability pages. */
  OBS_SLOW_MS: z.coerce.number().int().positive().default(20_000),

  /** Base URLs the admin health page checks. */
  RAG_SERVICE_URL: httpUrl().default('http://localhost:8020'),
  LLM_SERVICE_URL: httpUrl().default('http://localhost:8010'),
  /** Optional: a Grafana (or other dashboard) link shown on the admin health page. */
  GRAFANA_URL: z.union([httpUrl(), z.literal('')]).optional(),

  /** `iss` and `aud` of the access tokens; must match the Python services. */
  IDENTITY_ISSUER: z.string().min(1).default('llm-dev-kit-web'),
  IDENTITY_AUDIENCE: z.string().min(1).default('llm-dev-kit'),

  /**
   * Set false to lock the instance to existing users. Covers every way in:
   * password sign-up, and a first external sign-in.
   */
  ALLOW_REGISTRATION: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),

  /**
   * With registration closed, still create a user on a first SSO sign-in.
   * For when the identity provider already decides who may sign in.
   */
  AUTH_SSO_CREATE_USERS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),

  // Data retention (#44). Each is a number of days; unset or 0 keeps data
  // forever, so nothing changes for an install that does not opt in.
  /** Delete chats, with their messages and versions, untouched for this long. */
  RETENTION_CHAT_DAYS: retentionDays('RETENTION_CHAT_DAYS'),
  /** A share link stops working this long after the chat was shared. */
  SHARE_LINK_TTL_DAYS: retentionDays('SHARE_LINK_TTL_DAYS'),
  /** An API key stops working this long after it was created. */
  API_KEY_MAX_AGE_DAYS: retentionDays('API_KEY_MAX_AGE_DAYS'),

  /** Optional Redis URL for shared token-bucket rate limiting across replicas. */
  REDIS_URL: z
    .string()
    .optional()
    .transform((value) => value?.trim() || undefined),

  /** Log prompts at debug level only when explicitly enabled. */
  DEBUG_LOG_PROMPTS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),

  // Optional instance branding (#39). Unset or empty uses the defaults in lib/branding.ts.
  APP_NAME: z
    .string()
    .optional()
    .transform((value) => value?.trim() || undefined)
    .refine((value) => !value || value.length <= 80, 'APP_NAME must be 80 characters or fewer'),
  APP_TAGLINE: z
    .string()
    .optional()
    .transform((value) => value?.trim() || undefined)
    .refine((value) => !value || value.length <= 160, 'APP_TAGLINE must be 160 characters or fewer'),
  ASSISTANT_NAME: z
    .string()
    .optional()
    .transform((value) => value?.trim() || undefined)
    .refine((value) => !value || value.length <= 60, 'ASSISTANT_NAME must be 60 characters or fewer'),
  APP_LOGO_URL: z
    .string()
    .optional()
    .transform((value) => value?.trim() || undefined)
    .refine(
      (value) => !value || isSafeLogoUrl(value),
      'APP_LOGO_URL must be a root-relative path (starting with /) or an http(s) URL',
    ),
  APP_ACCENT_COLOR: z
    .string()
    .optional()
    .transform((value) => value?.trim() || undefined)
    .superRefine((value, ctx) => {
      if (!value) return
      const check = checkAccentContrast(value)
      if (!check.ok) {
        ctx.addIssue({
          code: 'custom',
          message: `APP_ACCENT_COLOR ${check.reason}`,
        })
      }
    })
    .transform((value) => (value ? (normalizeHexColor(value) ?? undefined) : undefined)),
})

export type ServerEnv = z.infer<typeof serverSchema>

function loadEnv(): ServerEnv {
  const parsed = serverSchema.safeParse(readEnvWithSecrets())

  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `  • ${issue.path.join('.')}: ${issue.message}`)
      .join('\n')
    throw new Error(`Invalid environment configuration:\n${issues}`)
  }

  return parsed.data
}

let cached: ServerEnv | null = null

export function getEnv(): ServerEnv {
  cached ??= loadEnv()
  return cached
}

export const isProduction = () => getEnv().NODE_ENV === 'production'
