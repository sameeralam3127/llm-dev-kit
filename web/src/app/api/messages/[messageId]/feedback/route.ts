import { NextResponse } from 'next/server'

import { feedbackSchema } from '@/lib/validations/feedback'
import { parseBody, requireUser, withErrorHandling } from '@/server/http'
import { clearFeedback, setFeedback } from '@/server/services/feedback-service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type RouteContext = { params: Promise<{ messageId: string }> }

export const PUT = withErrorHandling(async (request: Request, context: RouteContext) => {
  const user = await requireUser()
  const { messageId } = await context.params
  const input = await parseBody(request, feedbackSchema)
  return NextResponse.json({ data: await setFeedback(user.id, messageId, input) })
})

export const DELETE = withErrorHandling(async (_request: Request, context: RouteContext) => {
  const user = await requireUser()
  const { messageId } = await context.params
  await clearFeedback(user.id, messageId)
  return new NextResponse(null, { status: 204 })
})
