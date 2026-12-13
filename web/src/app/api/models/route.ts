import { NextResponse } from 'next/server'

import { getAvailableModels } from '@/lib/llm'
import { getEnv } from '@/lib/env'
import { requireUser, withErrorHandling } from '@/server/http'

import { observeRoute } from '@/server/observability'

export const runtime = 'nodejs'

export function GET(request?: Request) {
  return observeRoute(request, '/api/models', 'GET', getModels)
}

const getModels = withErrorHandling(async () => {
  const user = await requireUser()
  const models = await getAvailableModels(user.id)

  return NextResponse.json({
    data: models,
    meta: { defaultModel: getEnv().DEFAULT_MODEL },
  })
})
