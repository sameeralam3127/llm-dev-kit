import { NextResponse } from 'next/server'

import { updatePluginSettingSchema } from '@/lib/validations/plugins'
import { parseBody, requireAdmin, withErrorHandling } from '@/server/http'
import { getPluginInventory } from '@/server/services/admin-service'
import { updatePluginSetting } from '@/server/services/plugin-settings-service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = withErrorHandling(async () => {
  const admin = await requireAdmin()
  return NextResponse.json({ data: await getPluginInventory(admin) })
})

export const PATCH = withErrorHandling(async (request: Request) => {
  const admin = await requireAdmin()
  const input = await parseBody(request, updatePluginSettingSchema)
  return NextResponse.json({ data: await updatePluginSetting(admin, input) })
})
