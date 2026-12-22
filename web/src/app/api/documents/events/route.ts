import { workspaceIdParamSchema } from '@/lib/validations/documents'
import { badRequest, jsonError, requireUser, toApiError } from '@/server/http'
import { openUserDocumentEvents } from '@/server/services/documents-service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  let upstream: Response
  try {
    const user = await requireUser()
    const rawWorkspaceId = new URL(request.url).searchParams.get('workspaceId')
    let workspaceId: string | undefined
    if (rawWorkspaceId) {
      const parsed = workspaceIdParamSchema.safeParse(rawWorkspaceId)
      if (!parsed.success) throw badRequest('Invalid workspaceId')
      workspaceId = parsed.data
    }
    upstream = await openUserDocumentEvents(user.id, workspaceId, request.signal)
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
