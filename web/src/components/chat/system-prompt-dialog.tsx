'use client'

import { RotateCcw, Sparkles } from 'lucide-react'
import * as React from 'react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { LIMITS } from '@/lib/constants'
import { cn } from '@/lib/utils'

const PRESETS = [
  {
    label: 'Concise',
    prompt: 'Be concise, direct, and structured. Lead with the answer and skip filler.',
  },
  {
    label: 'Senior Engineer',
    prompt:
      'Respond like a pragmatic staff software engineer. Highlight trade-offs, edge cases, and clean production-ready code.',
  },
  {
    label: 'RAG Strict',
    prompt:
      'Answer strictly from the retrieved documents. If the context does not contain the answer, say so explicitly.',
  },
  {
    label: 'Tutor',
    prompt:
      'Explain concepts step by step using clear analogies and short examples. Check understanding when helpful.',
  },
] as const

interface SystemPromptDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  value: string | null
  onSave: (value: string | null) => void
}

export function SystemPromptDialog({
  open,
  onOpenChange,
  value,
  onSave,
}: SystemPromptDialogProps) {
  const [draft, setDraft] = React.useState(value ?? '')

  React.useEffect(() => {
    if (open) setDraft(value ?? '')
  }, [open, value])

  const trimmed = draft.trim()
  const remaining = LIMITS.systemPromptMaxChars - draft.length
  const hasActive = Boolean(value?.trim())

  const handleSave = () => {
    onSave(trimmed.length > 0 ? trimmed : null)
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span className="flex size-7 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Sparkles className="size-3.5" />
            </span>
            System instructions
          </DialogTitle>
          <DialogDescription>
            Guide how the assistant responds in this conversation — tone, role, format, or
            grounding rules.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((preset) => {
              const selected = trimmed === preset.prompt
              return (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => setDraft(preset.prompt)}
                  className={cn(
                    'rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                    selected
                      ? 'border-primary/50 bg-primary/10 text-primary'
                      : 'border-border bg-muted/40 text-muted-foreground hover:border-primary/30 hover:text-foreground',
                  )}
                >
                  {preset.label}
                </button>
              )
            })}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="system-prompt-input" className="sr-only">
              System instructions
            </label>
            <Textarea
              id="system-prompt-input"
              value={draft}
              onChange={(event) =>
                setDraft(event.target.value.slice(0, LIMITS.systemPromptMaxChars))
              }
              placeholder="e.g. You are a concise technical assistant. Prefer bullet points and include code examples when relevant."
              rows={5}
              className="scrollbar-thin resize-none rounded-xl bg-muted/30 text-sm leading-6"
              autoFocus
            />
            <p className="text-right text-[11px] tabular-nums text-muted-foreground">
              {remaining.toLocaleString()} characters left
            </p>
          </div>
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          {hasActive || draft.length > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setDraft('')}
              className="text-muted-foreground hover:text-foreground"
            >
              <RotateCcw className="size-3.5" />
              Clear
            </Button>
          ) : (
            <span />
          )}

          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="button" size="sm" onClick={handleSave}>
              Save instructions
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
