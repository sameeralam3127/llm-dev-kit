/**
 * Runs once when the server starts. While the instance has no admin, prints a
 * fresh setup code for the first sign-up to present. Then starts the data
 * retention schedule, which does nothing unless a retention setting is on.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  // `next build` can load this file too; only a running server cleans up.
  if (process.env.NEXT_PHASE === 'phase-production-build') return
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
