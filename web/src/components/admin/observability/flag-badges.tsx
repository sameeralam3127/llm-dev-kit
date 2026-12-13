import { Badge } from '@/components/ui/badge'
import { type AnswerFlag, FLAG_LABELS } from '@/lib/observability/flags'
import type { FeedbackRating } from '@/types/chat'

export function FlagBadges({ flags }: { flags: AnswerFlag[] }) {
  return (
    <span className="flex flex-wrap gap-1">
      {flags.map((flag) => (
        <Badge key={flag} variant={flag === 'error' ? 'destructive' : 'secondary'} className="font-normal">
          {FLAG_LABELS[flag]}
        </Badge>
      ))}
    </span>
  )
}

export function ratingIcon(rating: FeedbackRating | null): string {
  return rating === 'up' ? '👍' : rating === 'down' ? '👎' : ''
}
