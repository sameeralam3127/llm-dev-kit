import { NextResponse } from 'next/server'

import { obsIdSchema } from '@/lib/validations/observability'
import { badRequest, requireAdmin, withErrorHandling } from '@/server/http'
import { getRequest } from '@/server/services/observability-service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type RouteContext = { params: Promise<{ id: string }> }

/** One answer with its question and sources. Each read is written to the audit log. */
export const GET = withErrorHandling(async (_request: Request, context: RouteContext) => {
  const admin = await requireAdmin()
  const { id } = await context.params
  if (!obsIdSchema.safeParse(id).success) throw badRequest('Invalid answer id')
  return NextResponse.json({ data: await getRequest({ id: admin.id, email: admin.email }, id) })
})
