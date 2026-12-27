import { plural } from '@/lib/utils'
import { serviceErrorMessage } from '@/lib/service-errors'
import type { AuditEventDTO, IngestionStatus, TeamDocumentStatus } from '@/types/admin'

/** `1.5 MB`, `812 B`: sizes the way people read them. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value >= 10 ? Math.round(value) : Math.round(value * 10) / 10} ${units[unit]}`
}

/** `850 ms`, `12 s`, `2 min 5 s`: how long something took. */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return rest ? `${minutes} min ${rest} s` : `${minutes} min`
}

export const AUDIT_ACTION_LABELS: Record<string, string> = {
  'user.role_changed': 'Changed a role',
  'api_key.revoked': 'Revoked an API key',
  'document.uploaded': 'Uploaded a document',
  'document.upload_failed': 'Upload failed',
  'document.deleted': 'Removed a document',
  'document.index_cleared': 'Cleared the document index',
  'cache.cleared': 'Cleared cached answers',
  'sso.provider_updated': 'Updated SSO settings',
  'branding.updated': 'Updated branding',
  'branding.reset': 'Reset branding to defaults',
  'observability.message_viewed': 'Viewed an answer',
  'rate_limit.updated': 'Updated rate limits',
  'chat.completed': 'Completed a chat',
  'plugin.updated': 'Updated a plugin',
  'plugin.reset': 'Reset a plugin',
  'marketplace.plugin_installed': 'Installed a marketplace plugin',
  'marketplace.plugin_uninstalled': 'Uninstalled a marketplace plugin',
}

/** The filter options of the audit viewer: an action family and its label. */
export const AUDIT_FILTERS = [
  { prefix: '', label: 'Everything' },
  { prefix: 'user.', label: 'People' },
  { prefix: 'api_key.', label: 'API keys' },
  { prefix: 'document.', label: 'Documents' },
  { prefix: 'cache.', label: 'Cache' },
  { prefix: 'sso.', label: 'SSO' },
  { prefix: 'branding.', label: 'Branding' },
  { prefix: 'rate_limit.', label: 'Rate limits' },
  { prefix: 'chat.', label: 'Chats' },
  { prefix: 'plugin.', label: 'Plugins' },
  { prefix: 'marketplace.', label: 'Marketplace' },
  { prefix: 'observability.', label: 'Observability' },
] as const

const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const num = (value: unknown): number => (typeof value === 'number' ? value : 0)

/** One readable line for an entry's details. Unknown actions fall back to `key: value` pairs. */
export function describeAudit(event: Pick<AuditEventDTO, 'action' | 'detail'>): string {
  // Nothing recorded, nothing to say: no stray punctuation from empty fields.
  if (!event.detail) return ''
  const d = event.detail
  switch (event.action) {
    case 'user.role_changed':
      return `${text(d['email'])}: ${text(d['from'])} → ${text(d['to'])}`
    case 'api_key.revoked':
      return `${text(d['name'])} (${text(d['prefix'])}…), owned by ${text(d['owner'])}`
    case 'document.uploaded':
      // core-api (the lite profile) indexes after the upload, so the chunk count is not known yet.
      if (d['queued'] === true) return `Queued for indexing, ${formatBytes(num(d['bytes']))}`
      if (d['duplicate'] === true) return `Already uploaded, ${formatBytes(num(d['bytes']))}`
      return `${plural(num(d['chunks']), 'chunk')}, ${formatBytes(num(d['bytes']))}`
    case 'document.upload_failed':
      return serviceErrorMessage(d['errorCode'])
    case 'document.deleted':
      return 'With every passage indexed from it'
    case 'document.index_cleared':
      return typeof d['cacheCleared'] === 'number'
        ? `${plural(d['cacheCleared'], 'cached answer')} dropped too`
        : 'Cached answers could not be cleared'
    case 'cache.cleared':
      return plural(num(d['cleared']), 'cached answer')
    case 'sso.provider_updated':
      return d['enabled'] === true ? 'Enabled' : 'Disabled'
    case 'branding.updated': {
      const fields = Array.isArray(d['fields']) ? d['fields'].map(String) : []
      return fields.length > 0 ? `Updated ${fields.join(', ')}` : 'Saved branding'
    }
    case 'branding.reset':
      return 'Restored environment defaults'
    case 'rate_limit.updated':
      return Object.keys(d).join(', ')
    case 'chat.completed': {
      const model = text(d['model']) || 'unknown model'
      const docs = Array.isArray(d['documents']) ? d['documents'].length : 0
      const locality = d['stayedLocal'] === false ? 'external' : 'stayed local'
      return docs > 0 ? `${model}, ${plural(docs, 'document')}, ${locality}` : `${model}, ${locality}`
    }
    case 'plugin.updated': {
      const state = d['enabled'] === false ? 'Disabled' : 'Enabled'
      const keys = Array.isArray(d['configKeys']) ? d['configKeys'].map(String) : []
      return keys.length > 0 ? `${state}; config keys: ${keys.join(', ')}` : state
    }
    case 'plugin.reset':
      return 'Restored to service default'
    case 'marketplace.plugin_installed': {
      const scheme = text(d['signatureScheme'])
      const perms = Array.isArray(d['permissions']) ? d['permissions'].map(String) : []
      const suffix = perms.length ? `; permissions: ${perms.join(', ')}` : '; no extra permissions'
      return `${text(d['version'])}${scheme ? ` (${scheme})` : ''}${suffix}`
    }
    case 'marketplace.plugin_uninstalled':
      return 'Removed from marketplace installs'
    default:
      return Object.entries(d)
        .map(([key, value]) => `${key}: ${String(value)}`)
        .join(', ')
  }
}

export const TEAM_DOCUMENT_STATUS_LABELS: Record<TeamDocumentStatus, string> = {
  pending: 'Queued',
  indexing: 'Indexing',
  ready: 'Indexed',
  failed: 'Failed',
}

export const INGESTION_STATUS_LABELS: Record<IngestionStatus, string> = {
  running: 'Indexing',
  succeeded: 'Indexed',
  failed: 'Failed',
  interrupted: 'Interrupted',
}
