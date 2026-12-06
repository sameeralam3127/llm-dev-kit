import { NextResponse } from 'next/server'

import { db } from '@/lib/db'

import { observeRoute } from '@/server/observability'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export function GET(request?: Request) {
  return observeRoute(request, '/api/health', 'GET', checkDatabase)
}

async function checkDatabase() {
  try {
    await db.$queryRaw`SELECT 1`
    return NextResponse.json({ status: 'ok' })
  } catch {
    return NextResponse.json({ status: 'unavailable' }, { status: 503 })
  }
}
