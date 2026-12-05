import { NextResponse } from 'next/server'
import { z } from 'zod'

import { badRequest, requireAdmin, withErrorHandling } from '@/server/http'
import { removeDocument } from '@/server/services/admin-service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const DocumentId = z.string().uuid()

/** Remove one document from core-api's team workspace (the lite profile). */
export const DELETE = withErrorHandling(
  async (_request: Request, { params }: { params: Promise<{ id: string }> }) => {
    const admin = await requireAdmin()
    const id = DocumentId.safeParse((await params).id)
    if (!id.success) throw badRequest('Not a document id')
    return NextResponse.json({ data: await removeDocument(admin, id.data) })
  },
)
