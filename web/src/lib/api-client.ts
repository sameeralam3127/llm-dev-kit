import type {
  ChatDetail,
  ChatSummary,
  Folder,
  ModelInfo,
  ServiceStatus,
  MessageFeedback,
} from '@/types/chat'
import type { Role } from '@/lib/roles'
import type {
  AdminApiKey,
  AdminHealth,
  AdminOverview,
  AdminUser,
  AuditEventDTO,
  DocumentStats,
  IngestionJobDTO,
  PluginInventory,
  UploadResult,
} from '@/types/admin'
import type { ApiKeySummary, CreatedApiKey } from '@/types/api-key'
import type { SsoProviderSettings } from '@/types/sso'
import type {
  CreateChatInput,
  CreateFolderInput,
  UpdateChatInput,
  UpdateFolderInput,
} from '@/lib/validations/chat'
import type { UpdateSsoProviderInput } from '@/lib/validations/sso'
import type { BrandingSettingsDTO, UpdateBrandingInput } from '@/lib/validations/branding'
import type { UpdatePluginSettingInput } from '@/lib/validations/plugins'
import type {
  InstallMarketplacePluginInput,
  UninstallMarketplacePluginInput,
} from '@/lib/validations/marketplace'
import type { InstalledPluginDTO, MarketplaceSnapshot } from '@/types/marketplace'
import type { FeedbackInput } from '@/lib/validations/feedback'
import type { CreateWorkspaceInput } from '@/lib/validations/documents'
import type { ObsRange, ObsUsage, RequestDetail, RequestFilter, RequestPage } from '@/types/observability'
import type {
  DocumentChunker,
  DocumentChunksPageDTO,
  DocumentUploadResponse,
  WorkspaceDTO,
  WorkspaceDocumentsResponse,
  WorkspacesResponse,
} from '@/types/documents'

export class ApiClientError extends Error {
  readonly status: number
  readonly code: string

  constructor(message: string, status: number, code: string) {
    super(message)
    this.name = 'ApiClientError'
    this.status = status
    this.code = code
  }
}

interface ApiEnvelope<T> {
  data: T
  meta?: Record<string, unknown>
}

interface ApiErrorEnvelope {
  error?: { message?: string; code?: string }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      // FormData sets its own multipart boundary; only JSON strings are labelled.
      ...(typeof init.body === 'string' ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
  })

  if (response.status === 204) return undefined as T

  if (!response.ok) {
    let message = `Request failed with status ${response.status}`
    let code = 'internal'
    try {
      const payload = (await response.json()) as ApiErrorEnvelope
      if (payload.error?.message) message = payload.error.message
      if (payload.error?.code) code = payload.error.code
    } catch {
      /* non-JSON error body — the status-based message stands */
    }
    throw new ApiClientError(message, response.status, code)
  }

  const payload = (await response.json()) as ApiEnvelope<T>
  return payload.data
}

export interface ListChatsParams {
  q?: string
  folderId?: string
  archived?: boolean
}

export const api = {
  messages: {
    setFeedback(messageId: string, input: FeedbackInput): Promise<MessageFeedback> {
      return request(`/api/messages/${encodeURIComponent(messageId)}/feedback`, {
        method: 'PUT',
        body: JSON.stringify(input),
      })
    },

    clearFeedback(messageId: string): Promise<void> {
      return request(`/api/messages/${encodeURIComponent(messageId)}/feedback`, { method: 'DELETE' })
    },
  },

  chats: {
    list(params: ListChatsParams = {}, signal?: AbortSignal): Promise<ChatSummary[]> {
      const search = new URLSearchParams()
      if (params.q) search.set('q', params.q)
      if (params.folderId) search.set('folderId', params.folderId)
      if (params.archived) search.set('archived', 'true')

      const query = search.toString()
      return request(`/api/chats${query ? `?${query}` : ''}`, { signal })
    },

    get(chatId: string, signal?: AbortSignal): Promise<ChatDetail> {
      return request(`/api/chats/${chatId}`, { signal })
    },

    create(input: CreateChatInput = {}): Promise<ChatSummary> {
      return request('/api/chats', {
        method: 'POST',
        body: JSON.stringify(input),
      })
    },

    update(chatId: string, input: UpdateChatInput): Promise<ChatSummary> {
      return request(`/api/chats/${chatId}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      })
    },

    remove(chatId: string): Promise<void> {
      return request(`/api/chats/${chatId}`, { method: 'DELETE' })
    },

    removeMessage(chatId: string, messageId: string): Promise<void> {
      return request(`/api/chats/${chatId}/messages/${messageId}`, {
        method: 'DELETE',
      })
    },
  },

  folders: {
    list(signal?: AbortSignal): Promise<Folder[]> {
      return request('/api/folders', { signal })
    },

    create(input: CreateFolderInput): Promise<Folder> {
      return request('/api/folders', {
        method: 'POST',
        body: JSON.stringify(input),
      })
    },

    update(folderId: string, input: UpdateFolderInput): Promise<Folder> {
      return request(`/api/folders/${folderId}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      })
    },

    remove(folderId: string): Promise<void> {
      return request(`/api/folders/${folderId}`, { method: 'DELETE' })
    },
  },

  status: {
    get(signal?: AbortSignal): Promise<ServiceStatus> {
      return request('/api/status', { signal })
    },
  },

  models: {
    list(signal?: AbortSignal): Promise<ModelInfo[]> {
      return request('/api/models', { signal })
    },
  },

  workspaces: {
    list(signal?: AbortSignal): Promise<WorkspacesResponse> {
      return request('/api/workspaces', { signal })
    },

    create(input: CreateWorkspaceInput): Promise<WorkspaceDTO> {
      return request('/api/workspaces', {
        method: 'POST',
        body: JSON.stringify(input),
      })
    },
  },

  documents: {
    list(workspaceId?: string | null, signal?: AbortSignal): Promise<WorkspaceDocumentsResponse> {
      const query = new URLSearchParams()
      if (workspaceId) query.set('workspaceId', workspaceId)
      const suffix = query.size ? `?${query}` : ''
      return request(`/api/documents${suffix}`, { signal })
    },

    upload(input: {
      file: File
      workspaceId?: string | null
      chunker?: DocumentChunker
    }): Promise<DocumentUploadResponse> {
      const body = new FormData()
      body.append('file', input.file)
      if (input.workspaceId) body.append('workspaceId', input.workspaceId)
      if (input.chunker) body.append('chunker', input.chunker)
      return request('/api/documents', { method: 'POST', body })
    },

    remove(id: string, workspaceId?: string | null): Promise<{ title: string | null }> {
      const query = new URLSearchParams()
      if (workspaceId) query.set('workspaceId', workspaceId)
      const suffix = query.size ? `?${query}` : ''
      return request(`/api/documents/${encodeURIComponent(id)}${suffix}`, { method: 'DELETE' })
    },

    chunks(
      id: string,
      params: { workspaceId?: string | null; limit?: number; offset?: number } = {},
      signal?: AbortSignal,
    ): Promise<DocumentChunksPageDTO> {
      const query = new URLSearchParams()
      if (params.workspaceId) query.set('workspaceId', params.workspaceId)
      if (params.limit !== undefined) query.set('limit', String(params.limit))
      if (params.offset !== undefined) query.set('offset', String(params.offset))
      const suffix = query.size ? `?${query}` : ''
      return request(`/api/documents/${encodeURIComponent(id)}/chunks${suffix}`, { signal })
    },
  },

  admin: {
    users(signal?: AbortSignal): Promise<AdminUser[]> {
      return request('/api/admin/users', { signal })
    },

    setRole(userId: string, role: Role): Promise<AdminUser> {
      return request(`/api/admin/users/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      })
    },

    health(signal?: AbortSignal): Promise<AdminHealth> {
      return request('/api/admin/health', { signal })
    },

    overview(signal?: AbortSignal): Promise<AdminOverview> {
      return request('/api/admin/overview', { signal })
    },

    ssoProviders(signal?: AbortSignal): Promise<SsoProviderSettings[]> {
      return request('/api/admin/sso', { signal })
    },

    updateSsoProvider(input: UpdateSsoProviderInput): Promise<SsoProviderSettings> {
      return request('/api/admin/sso', { method: 'PATCH', body: JSON.stringify(input) })
    },

    apiKeys(signal?: AbortSignal): Promise<AdminApiKey[]> {
      return request('/api/admin/api-keys', { signal })
    },

    revokeApiKey(keyId: string): Promise<void> {
      return request(`/api/admin/api-keys/${keyId}`, { method: 'DELETE' })
    },

    documents(signal?: AbortSignal): Promise<DocumentStats> {
      return request('/api/admin/documents', { signal })
    },

    uploadDocument(file: File, options?: { chunker?: DocumentChunker }): Promise<UploadResult> {
      const body = new FormData()
      body.append('file', file)
      if (options?.chunker) body.append('chunker', options.chunker)
      return request('/api/admin/documents', { method: 'POST', body })
    },

    documentChunks(
      id: string,
      params: { limit?: number; offset?: number } = {},
      signal?: AbortSignal,
    ): Promise<DocumentChunksPageDTO> {
      const query = new URLSearchParams()
      if (params.limit !== undefined) query.set('limit', String(params.limit))
      if (params.offset !== undefined) query.set('offset', String(params.offset))
      const suffix = query.size ? `?${query}` : ''
      return request(`/api/admin/documents/${encodeURIComponent(id)}/chunks${suffix}`, { signal })
    },

    removeDocument(id: string): Promise<{ title: string | null }> {
      return request(`/api/admin/documents/${encodeURIComponent(id)}`, { method: 'DELETE' })
    },

    clearDocuments(): Promise<{ cacheCleared: number | null }> {
      return request('/api/admin/documents/clear', { method: 'POST' })
    },

    clearCache(): Promise<{ cleared: number }> {
      return request('/api/admin/cache/clear', { method: 'POST' })
    },

    ingestionJobs(signal?: AbortSignal): Promise<IngestionJobDTO[]> {
      return request('/api/admin/documents/jobs', { signal })
    },

    branding(signal?: AbortSignal): Promise<BrandingSettingsDTO> {
      return request('/api/admin/branding', { signal })
    },

    updateBranding(input: UpdateBrandingInput): Promise<BrandingSettingsDTO> {
      return request('/api/admin/branding', { method: 'PUT', body: JSON.stringify(input) })
    },

    resetBranding(): Promise<BrandingSettingsDTO> {
      return request('/api/admin/branding', { method: 'DELETE' })
    },

    uploadBrandingLogo(file: File): Promise<BrandingSettingsDTO> {
      const form = new FormData()
      form.append('file', file)
      return request('/api/admin/branding/logo', { method: 'PUT', body: form })
    },

    removeBrandingLogo(): Promise<BrandingSettingsDTO> {
      return request('/api/admin/branding/logo', { method: 'DELETE' })
    },

    plugins(signal?: AbortSignal): Promise<PluginInventory> {
      return request('/api/admin/plugins', { signal })
    },

    updatePlugin(input: UpdatePluginSettingInput): Promise<unknown> {
      return request('/api/admin/plugins', { method: 'PATCH', body: JSON.stringify(input) })
    },

    marketplace(signal?: AbortSignal): Promise<MarketplaceSnapshot> {
      return request('/api/admin/marketplace', { signal })
    },

    installMarketplacePlugin(input: InstallMarketplacePluginInput): Promise<InstalledPluginDTO> {
      return request('/api/admin/marketplace', { method: 'POST', body: JSON.stringify(input) })
    },

    uninstallMarketplacePlugin(input: UninstallMarketplacePluginInput): Promise<void> {
      return request('/api/admin/marketplace', { method: 'DELETE', body: JSON.stringify(input) })
    },

    audit(
      params: { prefix?: string; before?: string },
      signal?: AbortSignal,
    ): Promise<{ events: AuditEventDTO[]; nextBefore: string | null }> {
      const query = new URLSearchParams()
      if (params.prefix) query.set('prefix', params.prefix)
      if (params.before) query.set('before', params.before)
      const suffix = query.size ? `?${query}` : ''
      return request(`/api/admin/audit${suffix}`, { signal })
    },

    obsUsage(range: ObsRange, signal?: AbortSignal): Promise<ObsUsage> {
      return request(`/api/admin/observability/usage?range=${range}`, { signal })
    },

    obsRequests(filter: RequestFilter, signal?: AbortSignal): Promise<RequestPage> {
      const query = new URLSearchParams({ range: filter.range })
      if (filter.model) query.set('model', filter.model)
      if (filter.userId) query.set('userId', filter.userId)
      if (filter.flag) query.set('flag', filter.flag)
      if (filter.rating) query.set('rating', filter.rating)
      if (filter.review) query.set('review', '1')
      if (filter.cursor) query.set('cursor', filter.cursor)
      return request(`/api/admin/observability/requests?${query}`, { signal })
    },

    obsRequest(id: string, signal?: AbortSignal): Promise<RequestDetail> {
      return request(`/api/admin/observability/requests/${encodeURIComponent(id)}`, { signal })
    },
  },

  keys: {
    list(signal?: AbortSignal): Promise<ApiKeySummary[]> {
      return request('/api/keys', { signal })
    },

    create(name: string): Promise<CreatedApiKey> {
      return request('/api/keys', { method: 'POST', body: JSON.stringify({ name }) })
    },

    revoke(keyId: string): Promise<void> {
      return request(`/api/keys/${keyId}`, { method: 'DELETE' })
    },
  },

  auth: {
    async register(input: {
      name: string
      email: string
      password: string
    }): Promise<{ id: string; email: string }> {
      return request('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify(input),
      })
    },
  },
}

/** Shared query keys so mutations can invalidate precisely. */
export const queryKeys = {
  chats: (params: ListChatsParams = {}) => ['chats', params] as const,
  chat: (chatId: string) => ['chat', chatId] as const,
  folders: () => ['folders'] as const,
  models: () => ['models'] as const,
  status: () => ['status'] as const,
  workspaces: () => ['workspaces'] as const,
  documents: (workspaceId: string | null) => ['documents', workspaceId ?? 'personal'] as const,
  documentChunks: (workspaceId: string | null, documentId: string, limit: number, offset: number) =>
    ['documents', workspaceId ?? 'personal', documentId, 'chunks', limit, offset] as const,
  adminDocumentChunks: (documentId: string, limit: number, offset: number) =>
    ['admin', 'documents', documentId, 'chunks', limit, offset] as const,
  apiKeys: () => ['api-keys'] as const,
  adminUsers: () => ['admin', 'users'] as const,
  adminHealth: () => ['admin', 'health'] as const,
  adminOverview: () => ['admin', 'overview'] as const,
  adminSso: () => ['admin', 'sso'] as const,
  adminBranding: () => ['admin', 'branding'] as const,
  adminApiKeys: () => ['admin', 'api-keys'] as const,
  adminDocuments: () => ['admin', 'documents'] as const,
  adminJobs: () => ['admin', 'documents', 'jobs'] as const,
  adminPlugins: () => ['admin', 'plugins'] as const,
  adminMarketplace: () => ['admin', 'marketplace'] as const,
  adminAudit: (prefix: string) => ['admin', 'audit', prefix] as const,
  adminObsUsage: (range: string) => ['admin', 'observability', 'usage', range] as const,
  adminObsRequests: (filter: object) => ['admin', 'observability', 'requests', filter] as const,
  adminObsRequest: (id: string) => ['admin', 'observability', 'request', id] as const,
}
