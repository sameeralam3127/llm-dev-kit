import { NextResponse } from 'next/server'

import { documentIdParamSchema, workspaceIdParamSchema } from '@/lib/validations/documents'
import { badRequest, requireUser, withErrorHandling } from '@/server/http'
import { removeUserDocument } from '@/server/services/documents-service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const DELETE = withErrorHandling(
  async (request: Request, { params }: { params: Promise<{ id: string }> }) => {
    const user = await requireUser()
    const id = documentIdParamSchema.safeParse((await params).id)
    if (!id.success) throw badRequest('Not a document id')

    const rawWorkspaceId = new URL(request.url).searchParams.get('workspaceId')
    let workspaceId: string | undefined
    if (rawWorkspaceId) {
      const parsed = workspaceIdParamSchema.safeParse(rawWorkspaceId)
      if (!parsed.success) throw badRequest('Invalid workspaceId')
      workspaceId = parsed.data
    }

    return NextResponse.json({ data: await removeUserDocument(user.id, id.data, workspaceId) })
  },
)
