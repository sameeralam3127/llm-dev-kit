import 'server-only'

import { call, type CoreCaller, upstreamError } from '@/server/core-api/client'

/** One row of core-api's `/api/v1/plugins`: identity, state, declared permissions. */
export type CorePluginRow = Record<string, unknown>

/** What core-api has installed (the lite profile). Owners only; never any configuration. */
export async function listCorePlugins(caller: CoreCaller): Promise<CorePluginRow[]> {
  const body = await call('/api/v1/plugins', { method: 'GET' }, caller, 3_000)
  const data = body?.['data']
  if (!Array.isArray(data)) throw upstreamError()
  return data.filter((row): row is CorePluginRow => !!row && typeof row === 'object')
}
