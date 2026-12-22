import { NextResponse } from 'next/server'

import { documentIdParamSchema, listChunksQuerySchema } from '@/lib/validations/documents'
import { badRequest, parseQuery, requireAdmin, withErrorHandling } from '@/server/http'
import { getAdminDocumentChunks } from '@/server/services/admin-service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = withErrorHandling(
  async (request: Request, { params }: { params: Promise<{ id: string }> }) => {
    const admin = await requireAdmin()
    const id = documentIdParamSchema.safeParse((await params).id)
    if (!id.success) throw badRequest('Not a document id')

    const query = parseQuery(request, listChunksQuerySchema)
    return NextResponse.json({
      data: await getAdminDocumentChunks(admin.id, id.data, {
        limit: query.limit,
        offset: query.offset,
      }),
    })
  },
)
