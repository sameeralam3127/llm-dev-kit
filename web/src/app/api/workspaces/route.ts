import { NextResponse } from 'next/server'

import { createWorkspaceSchema, slugifyWorkspaceName } from '@/lib/validations/documents'
import { parseBody, requireUser, withErrorHandling } from '@/server/http'
import { observeRoute } from '@/server/observability'
import { createUserWorkspace, listUserWorkspaces } from '@/server/services/documents-service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export function GET(request?: Request) {
  return observeRoute(request, '/api/workspaces', 'GET', list)
}

const list = withErrorHandling(async () => {
  const user = await requireUser()
  return NextResponse.json({ data: await listUserWorkspaces(user.id) })
})

export function POST(request: Request) {
  return observeRoute(request, '/api/workspaces', 'POST', () => create(request))
}

const create = withErrorHandling(async (request: Request) => {
  const user = await requireUser()
  const input = await parseBody(request, createWorkspaceSchema)
  const slug = input.slug ?? slugifyWorkspaceName(input.name)
  const workspace = await createUserWorkspace(user.id, { name: input.name, slug })
  return NextResponse.json({ data: workspace }, { status: 201 })
})
