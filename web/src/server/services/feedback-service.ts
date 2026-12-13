import 'server-only'

import { db } from '@/lib/db'
import type { FeedbackInput } from '@/lib/validations/feedback'
import { notFound } from '@/server/http'
import type { FeedbackRating, MessageFeedback } from '@/types/chat'

/** Only answers in the user's own chats can be rated. */
async function assertRateable(userId: string, messageId: string): Promise<void> {
  const message = await db.message.findFirst({
    where: { id: messageId, role: 'assistant', chat: { userId } },
    select: { id: true },
  })
  if (!message) throw notFound('Message')
}

export async function setFeedback(
  userId: string,
  messageId: string,
  input: FeedbackInput,
): Promise<MessageFeedback> {
  await assertRateable(userId, messageId)
  const comment = input.comment?.trim() || null
  const row = await db.messageFeedback.upsert({
    where: { messageId_userId: { messageId, userId } },
    create: { messageId, userId, rating: input.rating, comment },
    update: { rating: input.rating, comment },
    select: { rating: true, comment: true },
  })
  return { rating: row.rating as FeedbackRating, comment: row.comment }
}

export async function clearFeedback(userId: string, messageId: string): Promise<void> {
  await assertRateable(userId, messageId)
  await db.messageFeedback.deleteMany({ where: { messageId, userId } })
}
