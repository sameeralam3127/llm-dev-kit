import 'server-only'

import { applyRetention, retentionEnabled } from '@/server/services/retention-service'

/** How often cleanup runs once the server is up. */
export const RETENTION_INTERVAL_MS = 6 * 60 * 60 * 1000
/** The first run waits this long, so it never slows the server's start. */
export const RETENTION_FIRST_RUN_MS = 60 * 1000

/**
 * Run retention cleanup shortly after start, then every few hours, in this
 * process. Does nothing when every retention setting is off. The timers are
 * unref'd, so they never keep the process alive. Returns a function that
 * stops them.
 */
export function startRetentionSchedule(
  log: Pick<Console, 'log' | 'warn'> = console,
): () => void {
  if (!retentionEnabled()) return () => {}

  let running = false
  const run = async () => {
    if (running) return // a slow pass is still going; skip rather than overlap
    running = true
    try {
      const { chatsDeleted, shareLinksUnpublished } = await applyRetention()
      if (chatsDeleted || shareLinksUnpublished) {
        log.log(
          `Retention: deleted ${chatsDeleted} chats, unpublished ${shareLinksUnpublished} share links`,
        )
      }
    } catch (error) {
      log.warn('Retention cleanup failed; it will run again later:', error)
    } finally {
      running = false
    }
  }

  const first = setTimeout(() => void run(), RETENTION_FIRST_RUN_MS)
  const every = setInterval(() => void run(), RETENTION_INTERVAL_MS)
  first.unref?.()
  every.unref?.()
  return () => {
    clearTimeout(first)
    clearInterval(every)
  }
}
