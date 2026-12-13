/**
 * Runs once when the server starts. First checks the configuration, and stops
 * the server if it is invalid. Initializes telemetry, ensures role state and
 * audit triggers exist, re-seals rotated SSO secrets if AUTH_SECRET_PREVIOUS is
 * set, and starts the data retention schedule.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  // `next build` can load this file too; only a running server cleans up.
  if (process.env.NEXT_PHASE === 'phase-production-build') return

  // Auth.js reads AUTH_SECRET itself, so without this a bad secret would sign
  // sessions until some other code first asked for the configuration.
  const { getEnv } = await import('@/lib/env')
  try {
    getEnv()
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  }

  const { initializeTelemetry } = await import('@/server/observability')
  initializeTelemetry()
  const { ensureRolesStarted } = await import('@/server/identity/admin')
  const { db } = await import('@/lib/db')
  try {
    await db.$transaction(ensureRolesStarted)
  } catch {
    // The schema may not exist yet in a fresh dev checkout; the first sign-up
    // creates the same state, so nothing is lost.
    console.warn('Could not initialize account roles at startup.')
  }
  const { resealSsoSecrets } = await import('@/server/identity/sso-providers')
  try {
    const moved = await resealSsoSecrets()
    if (moved > 0) {
      console.log(
        `Re-encrypted ${moved} SSO client secret(s) under the current AUTH_SECRET. ` +
          'AUTH_SECRET_PREVIOUS can now be removed.',
      )
    }
  } catch {
    console.warn('Could not re-encrypt SSO client secrets at startup.')
  }
  const { ensureAuditTriggers } = await import('@/server/audit')
  try {
    await ensureAuditTriggers()
  } catch {
    // Same as above: a fresh checkout may not have the table yet.
    console.warn('Could not initialize audit triggers at startup.')
  }

  try {
    const { startRetentionSchedule } = await import('@/server/retention-schedule')
    startRetentionSchedule()
  } catch (error) {
    console.warn('Retention schedule not started:', error)
  }
}
