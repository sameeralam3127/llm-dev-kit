import { NextResponse } from 'next/server'

import {
  installMarketplacePluginSchema,
  uninstallMarketplacePluginSchema,
} from '@/lib/validations/marketplace'
import { parseBody, requireAdmin, withErrorHandling } from '@/server/http'
import {
  getMarketplaceSnapshot,
  installMarketplacePlugin,
  uninstallMarketplacePlugin,
} from '@/server/services/marketplace-service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = withErrorHandling(async () => {
  await requireAdmin()
  return NextResponse.json({ data: await getMarketplaceSnapshot() })
})

export const POST = withErrorHandling(async (request: Request) => {
  const admin = await requireAdmin()
  const input = await parseBody(request, installMarketplacePluginSchema)
  return NextResponse.json({ data: await installMarketplacePlugin(admin, input) }, { status: 201 })
})

export const DELETE = withErrorHandling(async (request: Request) => {
  const admin = await requireAdmin()
  const input = await parseBody(request, uninstallMarketplacePluginSchema)
  await uninstallMarketplacePlugin(admin, input)
  return NextResponse.json({ data: { removed: true, id: `${input.kind}.${input.name}` } })
})
