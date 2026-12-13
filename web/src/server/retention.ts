import 'server-only'

import { getEnv } from '@/lib/env'

const DAY_MS = 24 * 60 * 60 * 1000

/** The retention settings in effect, in days; 0 means keep forever. */
export interface RetentionPolicy {
  chatDays: number
  shareLinkDays: number
  apiKeyDays: number
}

export function retentionPolicy(): RetentionPolicy {
  const env = getEnv()
  return {
    chatDays: env.RETENTION_CHAT_DAYS,
    shareLinkDays: env.SHARE_LINK_TTL_DAYS,
    apiKeyDays: env.API_KEY_MAX_AGE_DAYS,
  }
}

/** Anything older than this has expired, or null when the setting is off. */
export function cutoff(days: number, now: Date = new Date()): Date | null {
  return days > 0 ? new Date(now.getTime() - days * DAY_MS) : null
}

/** When something created at `start` expires, or null when the setting is off. */
export function expiresAt(start: Date, days: number): Date | null {
  return days > 0 ? new Date(start.getTime() + days * DAY_MS) : null
}
