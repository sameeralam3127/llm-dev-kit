import 'server-only'

import { isServiceErrorCode, type ServiceErrorCode, serviceErrorMessage } from '@/lib/service-errors'
import { ApiError } from '@/server/http'
import { internalTraceHeaders } from '@/server/observability'

/** How the web app calls core-api on a user's behalf (the lite profile). */
export interface CoreCaller {
  baseUrl: string
  /** The signed-in user's own access token: core-api checks their role. */
  token: string
  workspaceId: string
  fetch?: typeof globalThis.fetch
  timeoutMs?: number
}

/** App-owned text only: core-api's own messages stay in core-api. */
export const failure = (code: ServiceErrorCode) => new ApiError(code, serviceErrorMessage(code))

export async function call(path: string, init: RequestInit, caller: CoreCaller, timeoutMs: number) {
  const { baseUrl, token, workspaceId, fetch = globalThis.fetch } = caller
  let response: Response
  try {
    response = await fetch(`${baseUrl.replace(/\/$/, '')}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'X-Workspace-Id': workspaceId, ...internalTraceHeaders() },
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(caller.timeoutMs ?? timeoutMs),
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw failure('timeout')
    }
    throw failure('upstream_unavailable')
  }
  if (!response.ok) {
    // Keep a known code; never forward core-api's text.
    const body = (await response.json().catch(() => null)) as { error?: { code?: unknown } } | null
    const upstream = body?.error?.code
    const code: ServiceErrorCode =
      isServiceErrorCode(upstream) && upstream !== 'internal' ? upstream : 'upstream_error'
    throw failure(code)
  }
  return (await response.json().catch(() => null)) as Record<string, unknown> | null
}

/** core-api answered 2xx in a shape this version does not understand. */
export const upstreamError = () => failure('upstream_error')
