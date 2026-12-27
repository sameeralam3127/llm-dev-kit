import { NextResponse } from 'next/server'

import { removeBrandingLogo, uploadBrandingLogo } from '@/server/branding'
import { badRequest, requireAdmin, withErrorHandling } from '@/server/http'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const PUT = withErrorHandling(async (request: Request) => {
  const admin = await requireAdmin()
  const form = await request.formData().catch(() => null)
  const file = form?.get('file')
  if (!(file instanceof File)) {
    throw badRequest('Upload a logo image in the "file" field')
  }
  const bytes = new Uint8Array(await file.arrayBuffer())
  const updated = await uploadBrandingLogo(admin, bytes)
  return NextResponse.json({ data: updated })
})

export const DELETE = withErrorHandling(async () => {
  const admin = await requireAdmin()
  return NextResponse.json({ data: await removeBrandingLogo(admin) })
})
