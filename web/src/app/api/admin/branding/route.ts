import { NextResponse } from 'next/server'

import { updateBrandingSchema } from '@/lib/validations/branding'
import {
  getAdminBrandingSettings,
  resetBrandingSettings,
  updateBrandingSettings,
} from '@/server/branding'
import { parseBody, requireAdmin, withErrorHandling } from '@/server/http'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = withErrorHandling(async () => {
  await requireAdmin()
  return NextResponse.json({ data: await getAdminBrandingSettings() })
})

export const PUT = withErrorHandling(async (request: Request) => {
  const admin = await requireAdmin()
  const input = await parseBody(request, updateBrandingSchema)
  return NextResponse.json({ data: await updateBrandingSettings(admin, input) })
})

export const DELETE = withErrorHandling(async () => {
  const admin = await requireAdmin()
  return NextResponse.json({ data: await resetBrandingSettings(admin) })
})
