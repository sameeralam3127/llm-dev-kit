import { NextResponse } from 'next/server'

import { usageQuerySchema } from '@/lib/validations/observability'
import { parseQuery, requireAdmin, withErrorHandling } from '@/server/http'
import { getUsage } from '@/server/services/observability-service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = withErrorHandling(async (request: Request) => {
  await requireAdmin()
  const { range } = parseQuery(request, usageQuerySchema)
  return NextResponse.json({ data: await getUsage(range) })
})
