import { NextResponse } from 'next/server'

import { requestsQuerySchema } from '@/lib/validations/observability'
import { parseQuery, requireAdmin, withErrorHandling } from '@/server/http'
import { listRequests } from '@/server/services/observability-service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Answer metadata only; the text is read (and audited) one answer at a time. */
export const GET = withErrorHandling(async (request: Request) => {
  await requireAdmin()
  return NextResponse.json({ data: await listRequests(parseQuery(request, requestsQuerySchema)) })
})
