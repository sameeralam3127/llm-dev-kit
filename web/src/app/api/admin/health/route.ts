import { NextResponse } from 'next/server'

import { requireAdmin, withErrorHandling } from '@/server/http'
import { currentTraceId, observeRoute } from '@/server/observability'
import { getHealth } from '@/server/services/admin-service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export function GET(request?: Request) {
  return observeRoute(request, '/api/admin/health', 'GET', getAdminHealth)
}

const getAdminHealth = withErrorHandling(async () => {
  const admin = await requireAdmin()
  const health = await getHealth(admin.id)
  const traceId = currentTraceId()
  return NextResponse.json({ data: { ...health, ...(traceId ? { traceId } : {}) } })
})
