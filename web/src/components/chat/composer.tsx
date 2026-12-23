'use client'

import { ArrowUp, SlidersHorizontal, Square } from 'lucide-react'
import * as React from 'react'

import { ModelPicker } from '@/components/chat/model-picker'
import { SystemPromptDialog } from '@/components/chat/system-prompt-dialog'
import { Button } from '@/components/ui/button'
import { LIMITS } from '@/lib/constants'
import { cn } from '@/lib/utils'

const MAX_TEXTAREA_HEIGHT = 240

interface ComposerProps {
  onSend: (content: string) => void
  onStop: () => void
  isBusy: boolean
  disabled?: boolean
  placeholder?: string
  autoFocus?: boolean
  model?: string
  onModelChange?: (model: string) => void
  systemPrompt?: string | null
  onSystemPromptChange?: (prompt: string | null) => void
}

export const Composer = React.memo(function Composer({
  onSend,
  onStop,
  isBusy,
  disabled = false,
  placeholder = 'Ask anything…',
  autoFocus = false,
  model,
  onModelChange,
  systemPrompt = null,
  onSystemPromptChange,
}: ComposerProps) {
  const [value, setValue] = React.useState('')
  const [instructionsOpen, setInstructionsOpen] = React.useState(false)
  const textareaRef = React.useRef<HTMLTextAreaElement>(null)

  const resize = React.useCallback(() => {
    const element = textareaRef.current
    if (!element) return

    // Collapse first so the scrollHeight reflects the content, not the old box.
    element.style.height = 'auto'
    element.style.height = `${Math.min(element.scrollHeight, MAX_TEXTAREA_HEIGHT)}px`
    element.style.overflowY =
      element.scrollHeight > MAX_TEXTAREA_HEIGHT ? 'auto' : 'hidden'
  }, [])

  React.useEffect(resize, [value, resize])

  const canSend = value.trim().length > 0 && !isBusy && !disabled
  const remaining = LIMITS.messageMaxChars - value.length
  const showCounter = remaining < 500
  const hasSystemPrompt = Boolean(systemPrompt?.trim())

  const submit = () => {
    if (!canSend) return
    onSend(value)
    setValue('')
    // Return focus so a follow-up can be typed straight away.
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends; Shift+Enter inserts a newline. `isComposing` guards IME
    // users, for whom Enter commits the candidate rather than the message.
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      submit()
    }
  }

  return (
    // Fades the conversation out under the floating frosted composer.
    <div className="bg-gradient-to-t from-background via-background/85 to-transparent pt-5">
      <form
        className="mx-auto w-full max-w-3xl px-4 pb-3 sm:px-6"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <div
          className={cn(
            'composer-shell flex flex-col rounded-2xl border p-2.5 transition-[border-color,box-shadow]',
            disabled && 'opacity-60',
          )}
        >
          <label htmlFor="composer-input" className="sr-only">
            Message
          </label>
          <textarea
            id="composer-input"
            ref={textareaRef}
            value={value}
            onChange={(event) => setValue(event.target.value.slice(0, LIMITS.messageMaxChars))}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            disabled={disabled}
            autoFocus={autoFocus}
            rows={1}
            aria-describedby="composer-hint"
            className="scrollbar-thin max-h-60 w-full resize-none bg-transparent px-2.5 py-1.5 text-[0.9375rem] leading-6 outline-none focus-visible:outline-none focus-visible:ring-0 focus-visible:ring-offset-0 placeholder:text-muted-foreground/80 disabled:cursor-not-allowed"
          />

          <div className="flex items-center justify-between gap-2 pt-1.5">
            <div className="flex min-w-0 items-center gap-1">
              {onSystemPromptChange && (
                <button
                  type="button"
                  onClick={() => setInstructionsOpen(true)}
                  disabled={disabled}
                  className={cn(
                    'inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors',
                    hasSystemPrompt
                      ? 'bg-primary/10 text-primary hover:bg-primary/15'
                      : 'text-muted-foreground hover:bg-accent hover:text-foreground',
                    'disabled:cursor-not-allowed disabled:opacity-50',
                  )}
                  aria-label="System instructions"
                >
                  <SlidersHorizontal className="size-3.5 shrink-0" />
                  <span className="hidden sm:inline">Instructions</span>
                  {hasSystemPrompt && (
                    <span className="size-1.5 rounded-full bg-primary" aria-hidden="true" />
                  )}
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              {onModelChange && (
                <ModelPicker
                  value={model ?? ''}
                  onChange={onModelChange}
                  disabled={isBusy || disabled}
                  side="top"
                  align="end"
                />
              )}

              {isBusy ? (
                <Button
                  type="button"
                  size="icon"
                  variant="secondary"
                  onClick={onStop}
                  className="size-8 shrink-0 rounded-full transition-transform hover:scale-105"
                >
                  <Square className="size-3.5 fill-current" />
                  <span className="sr-only">Stop generating</span>
                </Button>
              ) : (
                <Button
                  type="submit"
                  size="icon"
                  disabled={!canSend}
                  className="size-8 shrink-0 rounded-full shadow-sm transition-all hover:scale-105 disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100 disabled:shadow-none disabled:hover:scale-100"
                >
                  <ArrowUp className="size-4" />
                  <span className="sr-only">Send message</span>
                </Button>
              )}
            </div>
          </div>
        </div>

        <div className="mt-2 flex items-center justify-between px-1.5">
          <p id="composer-hint" className="text-[11px] text-muted-foreground/80 [@media(hover:none)]:invisible">
            <kbd className="font-sans font-medium text-muted-foreground">Enter</kbd> to send ·{' '}
            <kbd className="font-sans font-medium text-muted-foreground">Shift</kbd> +{' '}
            <kbd className="font-sans font-medium text-muted-foreground">Enter</kbd> for a new line
          </p>

          {showCounter && (
            <p
              className={cn(
                'text-[11px] tabular-nums',
                remaining <= 0 ? 'text-destructive' : 'text-muted-foreground',
              )}
              // Announce politely so it does not interrupt typing.
              aria-live="polite"
            >
              {remaining.toLocaleString()} left
            </p>
          )}
        </div>
      </form>

      {onSystemPromptChange && (
        <SystemPromptDialog
          open={instructionsOpen}
          onOpenChange={setInstructionsOpen}
          value={systemPrompt}
          onSave={onSystemPromptChange}
        />
      )}
    </div>
  )
})
