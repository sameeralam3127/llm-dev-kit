import { NextResponse } from 'next/server'

import { updateSsoProviderSchema } from '@/lib/validations/sso'
import { parseBody, requireAdmin, withErrorHandling } from '@/server/http'
import { getAdminSsoProviders, updateSsoProvider } from '@/server/services/sso-service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = withErrorHandling(async () => {
  await requireAdmin()
  return NextResponse.json({ data: await getAdminSsoProviders() })
})

export const PATCH = withErrorHandling(async (request: Request) => {
  const admin = await requireAdmin()
  const input = await parseBody(request, updateSsoProviderSchema)
  return NextResponse.json({ data: await updateSsoProvider(admin, input) })
})
