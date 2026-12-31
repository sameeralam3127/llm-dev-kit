import { NextResponse } from 'next/server'

import { LIMITS } from '@/lib/constants'
import {
  chunkerSchema,
  hasAllowedDocumentMagicBytes,
  isAllowedDocumentFile,
} from '@/lib/validations/documents'
import { ApiError, badRequest, jsonError, requireAdmin, withErrorHandling } from '@/server/http'
import { observeRoute, recordRateRejection } from '@/server/observability'
import { clientIp, enforceRateLimit } from '@/server/rate-limit'
import { getDocumentStats, uploadDocument } from '@/server/services/admin-service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export function GET(request?: Request) {
  return observeRoute(request, '/api/admin/documents', 'GET', listDocuments)
}

const listDocuments = withErrorHandling(async () => {
  const admin = await requireAdmin()
  return NextResponse.json({ data: await getDocumentStats(admin.id) })
})

/** One PDF or DOCX as the `file` field in a multipart upload. */
export function POST(request: Request) {
  return observeRoute(request, '/api/admin/documents', 'POST', () => upload(request))
}

const upload = withErrorHandling(async (request: Request) => {
  const admin = await requireAdmin()
  const limit = await enforceRateLimit('ingest', [`user:${admin.id}`, `ip:${clientIp(request)}`])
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
    throw badRequest('Choose a PDF or DOCX to upload')
  }
  if (!isAllowedDocumentFile(file)) throw badRequest('Only PDF and DOCX files can be indexed')
  if (file.size > LIMITS.uploadBytes) {
    throw badRequest(`The file is larger than ${LIMITS.uploadBytes / 1024 / 1024} MB`)
  }
  if (!(await hasAllowedDocumentMagicBytes(file))) {
    throw badRequest('Only PDF and DOCX files can be indexed')
  }
  const rawChunker = form.get('chunker')
  let chunker: 'fixed' | 'recursive' | undefined
  if (typeof rawChunker === 'string' && rawChunker.length > 0) {
    const parsed = chunkerSchema.safeParse(rawChunker)
    if (!parsed.success) throw badRequest('Chunker must be "fixed" or "recursive"')
    chunker = parsed.data
  }
  return NextResponse.json({
    data: chunker
      ? await uploadDocument(admin, file, { chunker })
      : await uploadDocument(admin, file),
  })
})
