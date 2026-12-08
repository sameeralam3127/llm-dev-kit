'use client'

import { ThumbsDown, ThumbsUp } from 'lucide-react'
import * as React from 'react'

import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useMessageFeedback } from '@/hooks/use-message-feedback'
import { cn } from '@/lib/utils'
import { FEEDBACK_COMMENT_MAX_CHARS } from '@/lib/validations/feedback'
import type { ChatMessage, FeedbackRating } from '@/types/chat'

/** 👍/👎 on an answer. A thumbs down asks, optionally, what went wrong. */
export function MessageFeedback({ message }: { message: ChatMessage }) {
  const feedback = useMessageFeedback(message.chatId)
  const [asking, setAsking] = React.useState(false)
  const [comment, setComment] = React.useState('')
  const current = message.feedback?.rating ?? null
  const commentId = `feedback-${message.id}`

  const rate = (rating: FeedbackRating) => {
    if (current === rating) {
      setAsking(false)
      feedback.mutate({ messageId: message.id, rating: null })
    } else if (rating === 'down') {
      setAsking(true)
    } else {
      setAsking(false)
      feedback.mutate({ messageId: message.id, rating })
    }
  }

  const sendDown = (withComment: boolean) => {
    const text = comment.trim()
    feedback.mutate({ messageId: message.id, rating: 'down', ...(withComment && text ? { comment: text } : {}) })
    setAsking(false)
    setComment('')
  }

  return (
    <>
      <RateButton label="Good response" pressed={current === 'up'} onClick={() => rate('up')}>
        <ThumbsUp />
      </RateButton>
      <RateButton label="Bad response" pressed={current === 'down' || asking} onClick={() => rate('down')}>
        <ThumbsDown />
      </RateButton>
      {asking && (
        <div className="mt-2 basis-full space-y-2 rounded-md border bg-background p-3">
          <label htmlFor={commentId} className="text-xs font-medium text-muted-foreground">
            What went wrong? (optional)
          </label>
          <Textarea
            id={commentId}
            value={comment}
            maxLength={FEEDBACK_COMMENT_MAX_CHARS}
            rows={2}
            onChange={(event) => setComment(event.target.value)}
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => sendDown(false)}>
              Skip
            </Button>
            <Button type="button" size="sm" onClick={() => sendDown(true)}>
              Send
            </Button>
          </div>
        </div>
      )}
    </>
  )
}

function RateButton({
  label,
  pressed,
  onClick,
  children,
}: {
  label: string
  pressed: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      onClick={onClick}
      className={cn(
        'h-7 w-7 text-muted-foreground hover:text-foreground [&_svg]:size-3.5',
        pressed && 'text-primary hover:text-primary',
      )}
    >
      {children}
    </Button>
  )
}
