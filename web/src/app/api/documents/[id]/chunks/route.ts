import { NextResponse } from 'next/server'

import { documentIdParamSchema, listChunksQuerySchema } from '@/lib/validations/documents'
import { badRequest, parseQuery, requireUser, withErrorHandling } from '@/server/http'
import { getUserDocumentChunks } from '@/server/services/documents-service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = withErrorHandling(
  async (request: Request, { params }: { params: Promise<{ id: string }> }) => {
    const user = await requireUser()
    const id = documentIdParamSchema.safeParse((await params).id)
    if (!id.success) throw badRequest('Not a document id')

    const query = parseQuery(request, listChunksQuerySchema)
    const page = await getUserDocumentChunks(user.id, id.data, {
      ...(query.workspaceId ? { workspaceId: query.workspaceId } : {}),
      limit: query.limit,
      offset: query.offset,
    })
    return NextResponse.json({ data: page })
  },
)
