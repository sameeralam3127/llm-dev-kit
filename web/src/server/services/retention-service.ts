import 'server-only'

import { db } from '@/lib/db'
import { cutoff, type RetentionPolicy, retentionPolicy } from '@/server/retention'

/** What one cleanup pass removed. Counts only: never content. */
export interface RetentionResult {
  chatsDeleted: number
  shareLinksUnpublished: number
}

/**
 * Apply the retention settings once (#44). Every step is idempotent, so
 * several web replicas running it at the same time is harmless: a row one of
 * them deletes is simply not there for the others.
 *
 * - Chats untouched for RETENTION_CHAT_DAYS are deleted; their messages and
 *   message versions go with them (onDelete: Cascade).
 * - Share links older than SHARE_LINK_TTL_DAYS are unpublished. They already
 *   stop resolving at read time (getSharedChat); this clears the slug so the
 *   chat no longer shows as shared.
 * - API keys are never deleted: an old key is refused when it is exchanged
 *   (resolveApiKey), and its owner sees that it expired.
 */
export async function applyRetention(
  policy: RetentionPolicy = retentionPolicy(),
  now: Date = new Date(),
): Promise<RetentionResult> {
  const result: RetentionResult = { chatsDeleted: 0, shareLinksUnpublished: 0 }

  // Chats first, so a chat about to be deleted is not touched by the step below.
  const untouchedSince = cutoff(policy.chatDays, now)
  if (untouchedSince) {
    const { count } = await db.chat.deleteMany({ where: { updatedAt: { lt: untouchedSince } } })
    result.chatsDeleted = count
  }

  const sharedBefore = cutoff(policy.shareLinkDays, now)
  if (sharedBefore) {
    const expired = await db.chat.findMany({
      where: {
        shareId: { not: null },
        OR: [{ sharedAt: { lt: sharedBefore } }, { sharedAt: null }],
      },
      select: { id: true, updatedAt: true },
    })
    for (const chat of expired) {
      // Keep updatedAt as it was: unpublishing is not activity, and bumping it
      // would restart the chat's own retention clock.
      const { count } = await db.chat.updateMany({
        where: { id: chat.id, shareId: { not: null } },
        data: { shareId: null, sharedAt: null, updatedAt: chat.updatedAt },
      })
      result.shareLinksUnpublished += count
    }
  }

  return result
}

/** Whether any retention setting is on, so there is something to schedule. */
export function retentionEnabled(policy: RetentionPolicy = retentionPolicy()): boolean {
  return policy.chatDays > 0 || policy.shareLinkDays > 0 || policy.apiKeyDays > 0
}
