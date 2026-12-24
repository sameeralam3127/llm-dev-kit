'use client'

import {
  ArrowUp,
  BookOpen,
  Code2,
  CornerDownLeft,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Square,
  X,
  Zap,
} from 'lucide-react'
import * as React from 'react'

import { ModelPicker } from '@/components/chat/model-picker'
import { SystemPromptDialog } from '@/components/chat/system-prompt-dialog'
import { Button } from '@/components/ui/button'
import { LIMITS } from '@/lib/constants'
import { cn } from '@/lib/utils'

const MAX_TEXTAREA_HEIGHT = 240

interface SlashCommand {
  id: string
  command: string
  label: string
  description: string
  icon: React.ComponentType<{ className?: string }>
  prompt?: string
  action?: 'open' | 'clear'
}

const SLASH_COMMANDS: SlashCommand[] = [
  {
    id: 'concise',
    command: '/concise',
    label: 'Concise mode',
    description: 'Short, direct answers with zero filler.',
    icon: Zap,
    prompt: 'Be concise, direct, and structured. Lead with the answer and skip filler.',
  },
  {
    id: 'engineer',
    command: '/engineer',
    label: 'Senior Engineer',
    description: 'Trade-offs, edge cases, and production code.',
    icon: Code2,
    prompt:
      'Respond like a pragmatic staff software engineer. Highlight trade-offs, edge cases, and clean production-ready code.',
  },
  {
    id: 'rag',
    command: '/rag',
    label: 'RAG Strict',
    description: 'Answer strictly from indexed documents.',
    icon: BookOpen,
    prompt:
      'Answer strictly from the retrieved documents. If the context does not contain the answer, say so explicitly.',
  },
  {
    id: 'tutor',
    command: '/tutor',
    label: 'Tutor mode',
    description: 'Step-by-step explanations with examples.',
    icon: Sparkles,
    prompt:
      'Explain concepts step by step using clear analogies and short examples. Check understanding when helpful.',
  },
  {
    id: 'instructions',
    command: '/instructions',
    label: 'Edit instructions…',
    description: 'Open the full system instructions dialog.',
    icon: SlidersHorizontal,
    action: 'open',
  },
  {
    id: 'clear',
    command: '/clear',
    label: 'Clear instructions',
    description: 'Reset this chat to default behavior.',
    icon: RotateCcw,
    action: 'clear',
  },
]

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

function instructionLabel(prompt: string | null): string {
  const trimmed = prompt?.trim() ?? ''
  const matched = SLASH_COMMANDS.find((cmd) => cmd.prompt === trimmed)
  if (matched) return matched.label
  return 'Instructions'
}

export const Composer = React.memo(function Composer({
  onSend,
  onStop,
  isBusy,
  disabled = false,
  placeholder = 'Ask anything… or type / for modes',
  autoFocus = false,
  model,
  onModelChange,
  systemPrompt = null,
  onSystemPromptChange,
}: ComposerProps) {
  const [value, setValue] = React.useState('')
  const [instructionsOpen, setInstructionsOpen] = React.useState(false)
  const [activeSlashIndex, setActiveSlashIndex] = React.useState(0)
  const [slashDismissed, setSlashDismissed] = React.useState(false)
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

  const trimmedValue = value.trim()
  const canSend = trimmedValue.length > 0 && !isBusy && !disabled
  const remaining = LIMITS.messageMaxChars - value.length
  const showCounter = remaining < 500
  const hasSystemPrompt = Boolean(systemPrompt?.trim())
  const wordCount = trimmedValue.length > 0 ? trimmedValue.split(/\s+/).length : 0

  // Show slash palette when typing a single leading command token.
  const slashMatch =
    Boolean(onSystemPromptChange) &&
    !slashDismissed &&
    /^\/[a-z-]*$/i.test(value)
  const slashQuery = slashMatch ? value.slice(1).toLowerCase() : ''
  const slashItems = React.useMemo(() => {
    if (!slashMatch) return []
    return SLASH_COMMANDS.filter((item) => {
      if (item.id === 'clear' && !hasSystemPrompt) return false
      if (!slashQuery) return true
      return (
        item.command.slice(1).includes(slashQuery) ||
        item.label.toLowerCase().includes(slashQuery)
      )
    })
  }, [slashMatch, slashQuery, hasSystemPrompt])

  React.useEffect(() => {
    setActiveSlashIndex(0)
  }, [slashQuery])

  const runSlashCommand = (item: SlashCommand) => {
    if (!onSystemPromptChange) return
    if (item.action === 'open') {
      setInstructionsOpen(true)
    } else if (item.action === 'clear') {
      onSystemPromptChange(null)
    } else if (item.prompt) {
      onSystemPromptChange(item.prompt)
    }
    setValue('')
    setSlashDismissed(false)
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  const submit = () => {
    if (!canSend) return
    onSend(value)
    setValue('')
    setSlashDismissed(false)
    // Return focus so a follow-up can be typed straight away.
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (slashItems.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setActiveSlashIndex((index) => (index + 1) % slashItems.length)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setActiveSlashIndex((index) => (index - 1 + slashItems.length) % slashItems.length)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setSlashDismissed(true)
        return
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey) {
        const picked = slashItems[activeSlashIndex]
        if (picked) {
          event.preventDefault()
          runSlashCommand(picked)
          return
        }
      }
    }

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
        className="relative mx-auto w-full max-w-3xl px-4 pb-3 sm:px-6"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        {slashItems.length > 0 && (
          <div
            role="listbox"
            aria-label="Slash commands"
            className="animate-rise-in absolute bottom-full left-4 right-4 z-30 mb-2 overflow-hidden rounded-2xl border border-border/80 bg-popover/95 p-1.5 shadow-2xl backdrop-blur-xl sm:left-6 sm:right-6"
          >
            <div className="px-2.5 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Quick modes
            </div>
            {slashItems.map((item, index) => {
              const Icon = item.icon
              const active = index === activeSlashIndex
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onMouseEnter={() => setActiveSlashIndex(index)}
                  onMouseDown={(event) => {
                    event.preventDefault()
                    runSlashCommand(item)
                  }}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition-colors',
                    active ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-accent/50',
                  )}
                >
                  <span
                    className={cn(
                      'flex size-7 shrink-0 items-center justify-center rounded-lg border transition-colors',
                      active
                        ? 'border-primary/25 bg-primary/10 text-primary'
                        : 'border-border/70 bg-background/60 text-muted-foreground',
                    )}
                  >
                    <Icon className="size-3.5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2 text-xs font-semibold text-foreground">
                      <span>{item.label}</span>
                      <span className="font-mono text-[10px] font-normal text-muted-foreground">
                        {item.command}
                      </span>
                    </span>
                    <span className="block truncate text-[11px] text-muted-foreground">
                      {item.description}
                    </span>
                  </span>
                  {active && (
                    <CornerDownLeft className="size-3.5 shrink-0 text-muted-foreground" />
                  )}
                </button>
              )
            })}
          </div>
        )}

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
            onChange={(event) => {
              setValue(event.target.value.slice(0, LIMITS.messageMaxChars))
              setSlashDismissed(false)
            }}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            disabled={disabled}
            autoFocus={autoFocus}
            rows={1}
            aria-describedby="composer-hint"
            className="scrollbar-thin max-h-60 w-full resize-none bg-transparent px-2.5 py-1.5 text-[0.9375rem] leading-6 outline-none placeholder:text-muted-foreground/80 focus-visible:outline-none focus-visible:ring-0 focus-visible:ring-offset-0 disabled:cursor-not-allowed"
          />

          <div className="flex items-center justify-between gap-2 pt-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              {onSystemPromptChange && (
                <div className="inline-flex min-w-0 items-center">
                  <button
                    type="button"
                    onClick={() => setInstructionsOpen(true)}
                    disabled={disabled}
                    className={cn(
                      'inline-flex h-8 items-center gap-1.5 px-2.5 text-xs font-medium transition-colors',
                      hasSystemPrompt
                        ? 'rounded-l-lg bg-primary/10 text-primary hover:bg-primary/15'
                        : 'rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground',
                      'disabled:cursor-not-allowed disabled:opacity-50',
                    )}
                    aria-label="System instructions"
                  >
                    <SlidersHorizontal className="size-3.5 shrink-0" />
                    <span className="hidden truncate sm:inline">
                      {hasSystemPrompt ? instructionLabel(systemPrompt) : 'Instructions'}
                    </span>
                    {hasSystemPrompt && (
                      <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" />
                    )}
                  </button>
                  {hasSystemPrompt && (
                    <button
                      type="button"
                      onClick={() => onSystemPromptChange(null)}
                      disabled={disabled}
                      aria-label="Clear system instructions"
                      title="Clear active instructions"
                      className="inline-flex h-8 items-center rounded-r-lg border-l border-primary/20 bg-primary/10 px-1.5 text-primary transition-colors hover:bg-primary/20 disabled:opacity-50"
                    >
                      <X className="size-3" />
                    </button>
                  )}
                </div>
              )}

              {wordCount > 0 && !showCounter && (
                <span className="hidden animate-in fade-in rounded-full bg-muted/70 px-2 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground duration-150 sm:inline-flex">
                  {wordCount} {wordCount === 1 ? 'word' : 'words'}
                </span>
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
                  className="relative size-8 shrink-0 rounded-full ring-2 ring-primary/30 transition-transform hover:scale-105"
                >
                  <Square className="size-3.5 fill-current" />
                  <span className="sr-only">Stop generating</span>
                </Button>
              ) : (
                <Button
                  type="submit"
                  size="icon"
                  disabled={!canSend}
                  className={cn(
                    'size-8 shrink-0 rounded-full transition-all duration-200',
                    canSend
                      ? 'bg-brand shadow-md hover:scale-105 hover:brightness-110'
                      : 'bg-muted text-muted-foreground opacity-100 shadow-none hover:scale-100',
                  )}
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
            <kbd className="font-sans font-medium text-muted-foreground">Enter</kbd> newline ·{' '}
            <kbd className="font-sans font-medium text-muted-foreground">/</kbd> modes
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
