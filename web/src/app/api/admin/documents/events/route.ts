import { jsonError, requireAdmin, toApiError } from '@/server/http'
import { openAdminDocumentEvents } from '@/server/services/admin-service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  let upstream: Response
  try {
    const admin = await requireAdmin()
    upstream = await openAdminDocumentEvents(admin.id, request.signal)
  } catch (error) {
    return jsonError(toApiError(error))
  }

  return new Response(upstream.body, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  })
}
