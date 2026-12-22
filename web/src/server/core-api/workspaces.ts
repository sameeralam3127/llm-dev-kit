import 'server-only'

import { ProviderError } from '@/lib/llm/types'
import { asRole, type Role } from '@/lib/roles'
import { personalWorkspaceSlug } from '@/lib/validations/documents'
import { failure, upstreamError } from '@/server/core-api/client'
import { ApiError } from '@/server/http'
import { internalTraceHeaders } from '@/server/observability'
import type { WorkspaceDTO, WorkspaceRole } from '@/types/documents'

/**
 * In the lite profile every web user works in core-api workspaces. The shared
 * team workspace stays in step with each user's web role via the service token
 * (core-api's api/internal.py). Users also get a personal workspace (and can
 * create custom ones) using their own session access token.
 */

type CoreRole = WorkspaceRole

const CORE_ROLES: Record<Role, CoreRole> = { admin: 'owner', user: 'editor', viewer: 'reader' }
const WORKSPACE_ROLES: readonly CoreRole[] = ['owner', 'editor', 'reader']
const WORKSPACE_TIMEOUT_MS = 10_000

export function coreRole(webRole: string): CoreRole {
  return CORE_ROLES[asRole(webRole)]
}

interface Options {
  baseUrl: string
  serviceToken: string
  fetch?: typeof globalThis.fetch
}

export interface UserWorkspaceOptions {
  baseUrl: string
  token: string
  fetch?: typeof globalThis.fetch
  timeoutMs?: number
}

interface CoreWorkspaceOut {
  id: string
  slug: string
  name: string
  role: string
  created_at: string
}

function isWorkspace(value: unknown): value is CoreWorkspaceOut {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return (
    typeof v['id'] === 'string' &&
    typeof v['slug'] === 'string' &&
    typeof v['name'] === 'string' &&
    typeof v['role'] === 'string' &&
    typeof v['created_at'] === 'string'
  )
}

function toWorkspaceDTO(w: CoreWorkspaceOut): WorkspaceDTO {
  const role: WorkspaceRole = (WORKSPACE_ROLES as readonly string[]).includes(w.role)
    ? (w.role as WorkspaceRole)
    : 'reader'
  return {
    id: w.id,
    slug: w.slug,
    name: w.name,
    role,
    createdAt: w.created_at,
  }
}

const remembered = new Map<string, string>()

export async function teamWorkspaceId(
  userId: string,
  webRole: string,
  { baseUrl, serviceToken, fetch = globalThis.fetch }: Options,
): Promise<string> {
  const role = coreRole(webRole)
  const key = `${userId}:${role}`
  const known = remembered.get(key)
  if (known) return known

  let response: Response
  try {
    response = await fetch(
      `${baseUrl.replace(/\/$/, '')}/api/v1/internal/team-members/${encodeURIComponent(userId)}`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${serviceToken}`,
          'Content-Type': 'application/json',
          ...internalTraceHeaders(),
        },
        redirect: 'error',
        body: JSON.stringify({ role }),
        cache: 'no-store',
      },
    )
  } catch {
    throw new ProviderError()
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new ProviderError()
  }
  const body = (await response.json().catch(() => null)) as { data?: { workspace_id?: unknown } } | null
  const workspaceId = body?.data?.workspace_id
  if (typeof workspaceId !== 'string') {
    throw new ProviderError()
  }
  remembered.set(key, workspaceId)
  return workspaceId
}

/** List every core-api workspace the signed-in user belongs to. */
export async function listWorkspaces({
  baseUrl,
  token,
  fetch = globalThis.fetch,
  timeoutMs = WORKSPACE_TIMEOUT_MS,
}: UserWorkspaceOptions): Promise<WorkspaceDTO[]> {
  let response: Response
  try {
    response = await fetch(`${baseUrl.replace(/\/$/, '')}/api/v1/workspaces`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        ...internalTraceHeaders(),
      },
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw failure('timeout')
    }
    throw failure('upstream_unavailable')
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw response.status === 401
      ? failure('unauthorized')
      : response.status === 403
        ? failure('forbidden')
        : upstreamError()
  }
  const body = (await response.json().catch(() => null)) as { data?: unknown } | null
  if (!Array.isArray(body?.data) || !body.data.every(isWorkspace)) throw upstreamError()
  return body.data.map(toWorkspaceDTO)
}

/** Create a new workspace owned by the signed-in user. */
export async function createWorkspace(
  {
    baseUrl,
    token,
    fetch = globalThis.fetch,
    timeoutMs = WORKSPACE_TIMEOUT_MS,
  }: UserWorkspaceOptions,
  input: { name: string; slug: string },
): Promise<WorkspaceDTO> {
  let response: Response
  try {
    response = await fetch(`${baseUrl.replace(/\/$/, '')}/api/v1/workspaces`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...internalTraceHeaders(),
      },
      body: JSON.stringify({ name: input.name, slug: input.slug }),
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw failure('timeout')
    }
    throw failure('upstream_unavailable')
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    if (response.status === 409) {
      throw new ApiError('conflict', 'A workspace with that slug already exists')
    }
    if (response.status === 400 || response.status === 422) {
      throw new ApiError('invalid_request', 'Workspace name or slug is invalid')
    }
    throw response.status === 401
      ? failure('unauthorized')
      : response.status === 403
        ? failure('forbidden')
        : upstreamError()
  }
  const body = (await response.json().catch(() => null)) as { data?: unknown } | null
  if (!isWorkspace(body?.data)) throw upstreamError()
  return toWorkspaceDTO(body.data)
}

/**
 * Return the user's personal workspace (`personal-<userId>`), creating it on
 * first use. Safe under concurrent requests: a 409 conflict triggers a re-list.
 */
export async function ensurePersonalWorkspace(
  userId: string,
  options: UserWorkspaceOptions,
): Promise<{ personal: WorkspaceDTO; workspaces: WorkspaceDTO[] }> {
  const slug = personalWorkspaceSlug(userId)
  const existing = await listWorkspaces(options)
  const found = existing.find((w) => w.slug === slug)
  if (found) return { personal: found, workspaces: existing }

  try {
    const created = await createWorkspace(options, { slug, name: 'Personal' })
    return { personal: created, workspaces: [created, ...existing] }
  } catch (error) {
    if (error instanceof ApiError && error.code === 'conflict') {
      const refreshed = await listWorkspaces(options)
      const winner = refreshed.find((w) => w.slug === slug)
      if (winner) return { personal: winner, workspaces: refreshed }
    }
    throw error
  }
}

/** For tests. */
export function resetWorkspaceCache(): void {
  remembered.clear()
}
