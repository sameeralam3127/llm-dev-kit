/**
 * Runs once when the server starts. First checks the configuration, and stops
 * the server if it is invalid. While the instance has no admin, prints a
 * fresh setup code for the first sign-up to present. Then starts the data
 * retention schedule, which does nothing unless a retention setting is on.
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

  const { bootstrapAdmin } = await import('@/server/identity/admin')
  try {
    const code = await bootstrapAdmin()
    if (code) {
      console.log(
        [
          '',
          `First admin setup code: ${code}`,
          'Sign up with it in the "Setup code" field to become the admin.',
          'The code is replaced on each restart until an admin exists.',
          '',
        ].join('\n'),
      )
    }
  } catch (error) {
    // The schema may not exist yet in a fresh dev checkout; the first sign-up
    // creates the same state, so nothing is lost.
    console.warn('Setup code not issued at startup:', error)
  }

  try {
    const { startRetentionSchedule } = await import('@/server/retention-schedule')
    startRetentionSchedule()
  } catch (error) {
    console.warn('Retention schedule not started:', error)
  }
}
