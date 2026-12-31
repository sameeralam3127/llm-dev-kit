import { NextResponse } from 'next/server'

import { LIMITS } from '@/lib/constants'
import {
  chunkerSchema,
  hasAllowedDocumentMagicBytes,
  isAllowedDocumentFile,
  workspaceIdParamSchema,
} from '@/lib/validations/documents'
import { ApiError, badRequest, jsonError, requireUser, withErrorHandling } from '@/server/http'
import { observeRoute, recordRateRejection } from '@/server/observability'
import { clientIp, enforceRateLimit } from '@/server/rate-limit'
import { listUserDocuments, uploadUserDocument } from '@/server/services/documents-service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export function GET(request: Request) {
  return observeRoute(request, '/api/documents', 'GET', () => list(request))
}

const list = withErrorHandling(async (request: Request) => {
  const user = await requireUser()
  const rawWorkspaceId = new URL(request.url).searchParams.get('workspaceId')
  let workspaceId: string | undefined
  if (rawWorkspaceId) {
    const parsed = workspaceIdParamSchema.safeParse(rawWorkspaceId)
    if (!parsed.success) throw badRequest('Invalid workspaceId')
    workspaceId = parsed.data
  }
  return NextResponse.json({ data: await listUserDocuments(user.id, workspaceId) })
})

export function POST(request: Request) {
  return observeRoute(request, '/api/documents', 'POST', () => upload(request))
}

const upload = withErrorHandling(async (request: Request) => {
  const user = await requireUser()
  const limit = await enforceRateLimit('ingest', [`user:${user.id}`, `ip:${clientIp(request)}`])
  if (!limit.ok) {
    recordRateRejection('ingest')
    return jsonError(
      new ApiError('rate_limited', `Too many uploads — try again in ${limit.retryAfterSeconds}s.`),
      { 'Retry-After': String(limit.retryAfterSeconds) },
    )
  }

  let form: FormData
  try {
    form = await request.formData()
  } catch {
    throw badRequest('Send the document as multipart/form-data in a field named "file"')
  }

  const file = form.get('file')
  if (!(file instanceof File) || file.size === 0) {
    throw badRequest('Choose a PDF or DOCX file to upload')
  }
  if (!isAllowedDocumentFile(file)) {
    throw badRequest('Only PDF and DOCX files can be indexed')
  }
  if (file.size > LIMITS.uploadBytes) {
    throw badRequest(`The file is larger than ${LIMITS.uploadBytes / 1024 / 1024} MB`)
  }
  if (!(await hasAllowedDocumentMagicBytes(file))) {
    throw badRequest('Only PDF and DOCX files can be indexed')
  }

  const rawWorkspaceId =
    (typeof form.get('workspaceId') === 'string' ? (form.get('workspaceId') as string) : null) ??
    new URL(request.url).searchParams.get('workspaceId')
  let workspaceId: string | undefined
  if (rawWorkspaceId) {
    const parsed = workspaceIdParamSchema.safeParse(rawWorkspaceId)
    if (!parsed.success) throw badRequest('Invalid workspaceId')
    workspaceId = parsed.data
  }

  const rawChunker = form.get('chunker')
  let chunker: 'fixed' | 'recursive' | undefined
  if (typeof rawChunker === 'string' && rawChunker.length > 0) {
    const parsed = chunkerSchema.safeParse(rawChunker)
    if (!parsed.success) throw badRequest('Chunker must be "fixed" or "recursive"')
    chunker = parsed.data
  }

  const result = await uploadUserDocument(user.id, file, {
    ...(workspaceId ? { workspaceId } : {}),
    ...(chunker ? { chunker } : {}),
  })
  return NextResponse.json({ data: result }, { status: result.duplicate ? 200 : 202 })
})
