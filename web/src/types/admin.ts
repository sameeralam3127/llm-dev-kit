import type { Role } from '@/lib/roles'

export interface AdminUser {
  id: string
  name: string | null
  email: string
  role: Role
  /** Password and the account's linked external provider IDs. */
  signIn: string[]
  createdAt: string
  chatCount: number
  apiKeyCount: number
}

export type CheckStatus = 'ok' | 'degraded' | 'down' | 'off'

export interface HealthCheck {
  name: string
  status: CheckStatus
  /** One line for the person reading the page. */
  detail: string
}

export interface AdminHealth {
  checkedAt: string
  traceId?: string
  checks: HealthCheck[]
  counts: { users: number; chats: number; apiKeys: number; indexedChunks: number | null }
}

/** One day of activity, oldest first. `date` is `yyyy-MM-dd` in UTC. */
export interface ActivityDay {
  date: string
  messages: number
  chats: number
}

export interface AdminOverview {
  counts: {
    users: number
    admins: number
    chats: number
    messages: number
    sharedChats: number
    apiKeys: number
  }
  /** The last 14 days, today included. */
  activity: ActivityDay[]
  recentUsers: Pick<AdminUser, 'id' | 'name' | 'email' | 'role' | 'createdAt'>[]
  /** The heaviest user-and-model pairs by message count, at most USAGE_ROWS. */
  usage: AdminUsageRow[]
}

export interface AdminUsageRow {
  userId: string
  user: string
  email: string
  model: string
  chats: number
  messages: number
}

/** Any user's API key, as an admin sees it. The key itself is never listed. */
export interface AdminApiKey {
  id: string
  name: string
  prefix: string
  owner: { id: string; name: string | null; email: string }
  createdAt: string
  lastUsedAt: string | null
  revokedAt: string | null
}

export type StoreStatus = 'connected' | 'offline' | 'unreachable'

/**
 * Where documents live:
 * - `rag`: the rag-service's shared index (the default stack);
 * - `core`: core-api's shared team workspace, when CORE_API_URL is set (the lite profile).
 */
export type DocumentBackend = 'rag' | 'core'

/** A document in core-api's team workspace. The ingest-worker moves it along by itself. */
export type TeamDocumentStatus = 'pending' | 'indexing' | 'ready' | 'failed'

export interface TeamDocumentDTO {
  id: string
  title: string
  status: TeamDocumentStatus
  chunks: number
  /** Fixed public text from core-api, set only when the document failed. */
  error: string | null
  createdAt: string
  updatedAt: string
}

export interface DocumentStats {
  backend: DocumentBackend
  index: { status: StoreStatus; chunks: number | null }
  /** `null` with core-api, which keeps no answer cache. */
  cache: { status: StoreStatus; answers: number | null } | null
  /** Each document and where it stands; core-api only (the rag-service lists chunks, not documents). */
  documents: TeamDocumentDTO[] | null
}

export interface UploadResult {
  filename: string
  /**
   * - `indexed`: the rag-service indexed it during the request;
   * - `queued`: core-api stored it, and its ingest-worker indexes it next;
   * - `duplicate`: core-api already has these exact bytes, so nothing was queued.
   */
  status: 'indexed' | 'queued' | 'duplicate'
  /** Known only once indexed. */
  chunks: number | null
  /** Cached answers dropped, so no answer predates the new document. */
  cacheCleared: number | null
}

export type RateLimitKey = 'register' | 'chat' | 'tokenExchange' | 'signIn' | 'signInFailures'

export interface RateLimitRuleDTO {
  key: RateLimitKey
  name: string
  limit: number
  windowSeconds: number
  per: string
  defaultLimit: number
  defaultWindowSeconds: number
  overridden: boolean
  updatedAt: string | null
}

/** Read-only instance settings. Values come from `.env`; secrets are never included. */
export interface AdminConfig {
  publicUrl: string | null
  registrationOpen: boolean
  defaultModel: string
  identity: { issuer: string; audience: string }
  /** The services this web app calls: the rag-service and model service, or core-api (lite profile). */
  services: { name: string; url: string }[]
  /** Effective rate limits (defaults merged with admin overrides). */
  rateLimits: { key?: RateLimitKey; name: string; limit: number; windowSeconds: number; per: string; overridden?: boolean }[]
  /** Link to an external dashboard such as Grafana, when GRAFANA_URL is set. */
  dashboardUrl: string | null
  /** Data retention in days; 0 keeps data forever. */
  retention: { chatDays: number; shareLinkDays: number; apiKeyDays: number }
}

export interface AuditEventDTO {
  id: string
  at: string
  actorId: string | null
  actorEmail: string | null
  /** `user.role_changed`, `api_key.revoked`, `document.uploaded`, ... */
  action: string
  target: string | null
  detail: Record<string, unknown> | null
}

export type IngestionStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'interrupted'

export interface IngestionJobDTO {
  id: string
  filename: string
  sizeBytes: number | null
  /** `interrupted` is a running job that outlived any possible upload (the web app restarted). */
  status: IngestionStatus
  chunks: number | null
  error: string | null
  startedAt: string
  finishedAt: string | null
  /** Who uploaded it, when still known. */
  uploadedBy: string | null
  /** `console`: web DB; `queue`: core-api Postgres job queue (includes API uploads). */
  source?: 'console' | 'queue'
  attempts?: number
  maxAttempts?: number
  documentId?: string
}

export type PluginConfigValue = string | number | boolean

export interface AdminPlugin {
  /** Which service's registry listed it. */
  service: 'llm-service' | 'rag-service' | 'core-api'
  kind: string
  name: string
  version: string
  enabled: boolean
  /** Whether the runtime service reported it enabled before any admin override. */
  defaultEnabled?: boolean
  /** True when the plugin cannot be disabled (e.g. authentication). */
  locked?: boolean
  lockReason?: string | null
  /** True when an admin override is persisted in the shared database. */
  overridden?: boolean
  /** Non-secret scalar configuration overrides persisted in the database. */
  config?: Record<string, PluginConfigValue> | null
  updatedAt?: string | null
  description: string
  /** What the plugin declares it does (disclosure, not a sandbox). */
  permissions: string[]
}

export interface PluginInventory {
  plugins: AdminPlugin[]
  /** Services that could not be asked, so the list is known to be incomplete. */
  unreachable: string[]
}
