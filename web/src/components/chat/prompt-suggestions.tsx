'use client'

import {
  ArrowUpRight,
  BookOpen,
  Bug,
  Code2,
  FileSearch,
  FileText,
  PenLine,
  RefreshCw,
  ShieldCheck,
  Shuffle,
  Sparkles,
} from 'lucide-react'
import * as React from 'react'

import { BrandMark } from '@/components/brand/brand-mark'
import { Button } from '@/components/ui/button'
import { useServiceStatus } from '@/hooks/use-service-status'
import { cn } from '@/lib/utils'

const TAGS = ['All', 'Research', 'Code', 'Learn', 'Write'] as const
type TagFilter = (typeof TAGS)[number]

// `description` says what the card does; `prompt` is what lands in the chat.
// They differ on purpose: "Draft something" starts an unfinished sentence for
// the user to complete, which made a poor card description.
const SUGGESTIONS = [
  {
    icon: FileText,
    tag: 'Research',
    title: 'Summarise my documents',
    description: 'Key points from the indexed documents, grouped by topic.',
    prompt:
      'Summarise the key points from the documents you have indexed, grouped by topic.',
  },
  {
    icon: Bug,
    tag: 'Code',
    title: 'Debug an error',
    description: 'Paste an error message and get the likely causes.',
    prompt:
      'I am seeing this error and cannot work out why:\n\n```\n\n```\n\nWhat are the likely causes?',
  },
  {
    icon: BookOpen,
    tag: 'Learn',
    title: 'Explain a concept',
    description: 'How retrieval-augmented generation works, and when it beats fine-tuning.',
    prompt:
      'Explain how retrieval-augmented generation works, and when it beats fine-tuning.',
  },
  {
    icon: PenLine,
    tag: 'Write',
    title: 'Draft a release note',
    description: 'Describe a change in a sentence and get a concise note.',
    prompt: 'Draft a concise release note for a change that ',
  },
  {
    icon: FileSearch,
    tag: 'Research',
    title: 'Compare key findings',
    description: 'Spot agreements, gaps, and contradictions across your sources.',
    prompt:
      'Compare the indexed documents and list the biggest agreements, contradictions, and open questions.',
  },
  {
    icon: Code2,
    tag: 'Code',
    title: 'Review a snippet',
    description: 'Check performance, edge cases, and readability improvements.',
    prompt: 'Review this code for bugs, edge cases, and performance improvements:\n\n```\n\n```',
  },
  {
    icon: Sparkles,
    tag: 'Learn',
    title: 'Build a mental model',
    description: 'Break a complex system into simple layers and analogies.',
    prompt:
      'Give me a clear mental model with a simple analogy for how vector embeddings and similarity search work.',
  },
  {
    icon: PenLine,
    tag: 'Write',
    title: 'Sharpen a technical email',
    description: 'Turn rough bullet notes into a clear, executive-ready update.',
    prompt: 'Rewrite these rough notes into a crisp, concise status update:\n\n- ',
  },
] as const

interface PromptSuggestionsProps {
  onSelect: (prompt: string) => void
  disabled?: boolean
}

export function PromptSuggestions({ onSelect, disabled }: PromptSuggestionsProps) {
  const { offline, refresh } = useServiceStatus()
  const [filter, setFilter] = React.useState<TagFilter>('All')
  const [deckOffset, setDeckOffset] = React.useState(0)

  const visible = React.useMemo(() => {
    if (filter !== 'All') {
      return SUGGESTIONS.filter((item) => item.tag === filter)
    }
    const start = (deckOffset * 4) % SUGGESTIONS.length
    return Array.from({ length: 4 }, (_, i) => SUGGESTIONS[(start + i) % SUGGESTIONS.length]!)
  }, [filter, deckOffset])

  const updateSpotlight = (event: React.PointerEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    event.currentTarget.style.setProperty('--mx', `${event.clientX - rect.left}px`)
    event.currentTarget.style.setProperty('--my', `${event.clientY - rect.top}px`)
  }

  return (
    <div className="relative flex min-h-full w-full flex-col items-center justify-center overflow-hidden px-6 py-10">
      <div className="page-grid" aria-hidden="true" />

      <div className="relative z-10 mx-auto flex w-full max-w-3xl flex-col items-center text-center">
        <div
          className="mb-5 inline-flex animate-rise-in items-center gap-2 rounded-full border border-border/80 bg-card/70 px-3 py-1 text-xs font-medium text-muted-foreground shadow-sm backdrop-blur-md"
        >
          <span
            className={cn(
              'size-1.5 rounded-full',
              offline ? 'bg-destructive' : 'bg-emerald-500',
            )}
            aria-hidden="true"
          />
          <ShieldCheck className="size-3.5 text-primary/80" aria-hidden="true" />
          {offline ? 'Model host unreachable' : 'Private local workspace'}
        </div>

        <BrandMark size="lg" className="mb-5 animate-rise-in" />

        <h2
          className="animate-rise-in bg-gradient-to-b from-foreground to-foreground/70 bg-clip-text text-3xl font-semibold tracking-tight text-transparent sm:text-4xl"
          style={{ animationDelay: '60ms' }}
        >
          What do you need to know?
        </h2>
        <p
          className="mt-3 max-w-lg animate-rise-in text-sm leading-6 text-muted-foreground"
          style={{ animationDelay: '120ms' }}
        >
          Answers draw on the documents indexed for your workspace and cite the
          passages they used, so you can verify every claim.
        </p>

        {offline && (
          <div
            role="status"
            className="mt-6 flex w-full max-w-md items-start gap-3 rounded-xl border border-destructive/25 bg-card/80 px-4 py-3 text-left shadow-sm backdrop-blur-md"
          >
            <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-destructive" aria-hidden="true" />
            <div className="min-w-0 flex-1 text-sm">
              <p className="font-medium">The model host isn&rsquo;t responding</p>
              <p className="mt-0.5 text-muted-foreground">
                Questions can&rsquo;t be answered until it&rsquo;s back. This page checks again every
                30 seconds.
              </p>
            </div>
            <Button
              size="sm"
              variant="ghost"
              className="shrink-0 text-muted-foreground hover:text-foreground"
              onClick={() => void refresh()}
            >
              <RefreshCw />
              Check now
            </Button>
          </div>
        )}

        <div
          className={cn(
            'flex w-full flex-wrap items-center justify-center gap-1.5 animate-rise-in',
            offline ? 'mt-6' : 'mt-8',
          )}
          style={{ animationDelay: '150ms' }}
          role="tablist"
          aria-label="Prompt categories"
        >
          {TAGS.map((tag) => {
            const active = filter === tag
            return (
              <button
                key={tag}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilter(tag)}
                className={cn(
                  'rounded-full border px-3 py-1 text-xs font-medium transition-all duration-150',
                  active
                    ? 'border-primary/40 bg-primary/10 text-primary shadow-sm'
                    : 'border-border/70 bg-card/50 text-muted-foreground hover:border-border hover:bg-card hover:text-foreground',
                )}
              >
                {tag}
              </button>
            )
          })}

          {filter === 'All' && (
            <button
              type="button"
              onClick={() => setDeckOffset((n) => n + 1)}
              className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-card/50 px-2.5 py-1 text-xs font-medium text-muted-foreground transition-all hover:border-primary/35 hover:text-foreground"
              title="Show more prompts"
            >
              <Shuffle className="size-3" />
              Shuffle
            </button>
          )}
        </div>

        <ul className="mt-4 grid w-full gap-3 sm:grid-cols-2">
          {visible.map(({ icon: Icon, tag, title, description, prompt }, index) => (
            <li
              key={`${filter}-${deckOffset}-${title}`}
              className="animate-rise-in"
              style={{ animationDelay: `${index * 45}ms` }}
            >
              <button
                type="button"
                disabled={disabled}
                onClick={() => onSelect(prompt)}
                onPointerMove={updateSpotlight}
                className={cn(
                  'spotlight-card group relative flex h-full w-full items-start gap-3.5 rounded-2xl border border-border/80 bg-card/70 p-4 text-left shadow-sm backdrop-blur-md transition-all duration-200',
                  'hover:-translate-y-0.5 hover:border-primary/40 hover:bg-card hover:shadow-md',
                  'disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0',
                )}
              >
                <span className="relative z-10 flex size-9 shrink-0 items-center justify-center rounded-xl border border-primary/15 bg-primary/10 text-primary transition-transform duration-200 group-hover:scale-105">
                  <Icon className="size-4" />
                </span>
                <span className="relative z-10 min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/80">
                      {tag}
                    </span>
                    <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground/50 transition-all duration-200 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-primary" />
                  </span>
                  <span className="mt-0.5 block text-sm font-semibold">{title}</span>
                  <span className="mt-1 line-clamp-2 block text-xs leading-relaxed text-muted-foreground">
                    {description}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
