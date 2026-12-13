'use client'

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { api, queryKeys } from '@/lib/api-client'
import type { ChatDetail, FeedbackRating, MessageFeedback } from '@/types/chat'

export interface FeedbackChange {
  messageId: string
  /** null removes the rating. */
  rating: FeedbackRating | null
  comment?: string
}

function withFeedback(chat: ChatDetail, messageId: string, feedback: MessageFeedback | null): ChatDetail {
  return {
    ...chat,
    messages: chat.messages.map((message) => (message.id === messageId ? { ...message, feedback } : message)),
  }
}

/** Rate an answer in `chatId`, showing the new rating at once and undoing it if saving fails. */
export function useMessageFeedback(chatId: string) {
  const queryClient = useQueryClient()
  const key = queryKeys.chat(chatId)

  return useMutation<MessageFeedback | null, Error, FeedbackChange, { previous: ChatDetail | undefined }>({
    mutationFn: async ({ messageId, rating, comment }) => {
      if (rating === null) {
        await api.messages.clearFeedback(messageId)
        return null
      }
      return api.messages.setFeedback(messageId, { rating, ...(comment ? { comment } : {}) })
    },
    onMutate: async ({ messageId, rating, comment }) => {
      await queryClient.cancelQueries({ queryKey: key })
      const previous = queryClient.getQueryData<ChatDetail>(key)
      if (previous) {
        queryClient.setQueryData<ChatDetail>(
          key,
          withFeedback(previous, messageId, rating === null ? null : { rating, comment: comment?.trim() || null }),
        )
      }
      return { previous }
    },
    onError: (_error, _change, context) => {
      if (context?.previous) queryClient.setQueryData(key, context.previous)
      toast.error('Could not save feedback')
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: key })
    },
  })
}
