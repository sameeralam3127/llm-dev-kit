import 'server-only'

import { db } from '@/lib/db'
import { getEnv } from '@/lib/env'
import {
  type CoreCaller,
  listDocumentChunks,
  listWorkspaceDocuments,
  openDocumentEventsStream,
  removeWorkspaceDocument,
  uploadWorkspaceDocument,
} from '@/server/core-api/documents'
import {
  createWorkspace,
  ensurePersonalWorkspace,
  teamWorkspaceId,
} from '@/server/core-api/workspaces'
import { ApiError } from '@/server/http'
import { mintAccessToken } from '@/server/identity/tokens'
import type {
  DocumentChunker,
  DocumentChunksPageDTO,
  DocumentUploadResponse,
  WorkspaceDTO,
  WorkspaceDocumentsResponse,
  WorkspacesResponse,
} from '@/types/documents'

function coreConfig(): { baseUrl: string; serviceToken?: string } | null {
  const env = getEnv()
  if (!env.CORE_API_URL) return null
  return {
    baseUrl: env.CORE_API_URL.replace(/\/$/, ''),
    ...(env.WEB_SERVICE_TOKEN ? { serviceToken: env.WEB_SERVICE_TOKEN } : {}),
  }
}

async function requireCoreConfig() {
  const config = coreConfig()
  if (!config) {
    throw new ApiError('conflict', 'Workspaces and per-user documents require core-api')
  }
  return config
}

async function syncTeamMembershipIfConfigured(userId: string, config: { baseUrl: string; serviceToken?: string }) {
  if (!config.serviceToken) return
  try {
    const user = await db.user.findUnique({ where: { id: userId }, select: { role: true } })
    await teamWorkspaceId(userId, user?.role ?? 'viewer', {
      baseUrl: config.baseUrl,
      serviceToken: config.serviceToken,
    })
  } catch {
    // Non-fatal: the user still gets their personal workspace and any custom workspaces.
  }
}

/**
 * List workspaces available to `userId` (ensuring their personal workspace and
 * shared team membership exist). Gracefully returns `backend: 'rag'` with an
 * empty list when `CORE_API_URL` is unset.
 */
export async function listUserWorkspaces(userId: string): Promise<WorkspacesResponse> {
  const config = coreConfig()
  if (!config) {
    return { backend: 'rag', workspaces: [], personalWorkspaceId: null }
  }
  await syncTeamMembershipIfConfigured(userId, config)
  const { token } = await mintAccessToken(userId)
  const { personal, workspaces } = await ensurePersonalWorkspace(userId, {
    baseUrl: config.baseUrl,
    token,
  })
  return {
    backend: 'core',
    workspaces,
    personalWorkspaceId: personal.id,
  }
}

/** Create a custom workspace owned by `userId`. */
export async function createUserWorkspace(
  userId: string,
  input: { name: string; slug: string },
): Promise<WorkspaceDTO> {
  const config = await requireCoreConfig()
  const { token } = await mintAccessToken(userId)
  return createWorkspace({ baseUrl: config.baseUrl, token }, input)
}

/** Resolve a `CoreCaller` for the requested workspace, or default to the user's personal workspace. */
export async function getWorkspaceCaller(
  userId: string,
  requestedWorkspaceId?: string,
): Promise<CoreCaller> {
  const config = await requireCoreConfig()
  const { token } = await mintAccessToken(userId)
  if (requestedWorkspaceId) {
    return { baseUrl: config.baseUrl, token, workspaceId: requestedWorkspaceId }
  }
  const { personal } = await ensurePersonalWorkspace(userId, {
    baseUrl: config.baseUrl,
    token,
  })
  return { baseUrl: config.baseUrl, token, workspaceId: personal.id }
}

export async function listUserDocuments(
  userId: string,
  requestedWorkspaceId?: string,
): Promise<WorkspaceDocumentsResponse> {
  const config = coreConfig()
  if (!config) {
    return { backend: 'rag', workspaceId: null, documents: [] }
  }
  const caller = await getWorkspaceCaller(userId, requestedWorkspaceId)
  const documents = await listWorkspaceDocuments(caller)
  return {
    backend: 'core',
    workspaceId: caller.workspaceId,
    documents,
  }
}

export async function uploadUserDocument(
  userId: string,
  file: File,
  options: { workspaceId?: string; chunker?: DocumentChunker } = {},
): Promise<DocumentUploadResponse> {
  const caller = await getWorkspaceCaller(userId, options.workspaceId)
  return uploadWorkspaceDocument(file, caller, options.chunker ? { chunker: options.chunker } : undefined)
}

export async function removeUserDocument(
  userId: string,
  documentId: string,
  requestedWorkspaceId?: string,
): Promise<{ title: string | null }> {
  const caller = await getWorkspaceCaller(userId, requestedWorkspaceId)
  return removeWorkspaceDocument(documentId, caller)
}

export async function getUserDocumentChunks(
  userId: string,
  documentId: string,
  params: { workspaceId?: string; limit?: number; offset?: number } = {},
): Promise<DocumentChunksPageDTO> {
  const caller = await getWorkspaceCaller(userId, params.workspaceId)
  return listDocumentChunks(documentId, caller, {
    ...(params.limit !== undefined ? { limit: params.limit } : {}),
    ...(params.offset !== undefined ? { offset: params.offset } : {}),
  })
}

export async function openUserDocumentEvents(
  userId: string,
  requestedWorkspaceId?: string,
  signal?: AbortSignal,
): Promise<Response> {
  const caller = await getWorkspaceCaller(userId, requestedWorkspaceId)
  return openDocumentEventsStream(caller, signal)
}
