'use client'

import { type FormEvent, useState } from 'react'

import { Panel } from '@/components/admin/page-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import {
  RATE_LIMIT_BOUNDS,
  type UpdateRateLimitInput,
  updateRateLimitSchema,
} from '@/lib/validations/rate-limit'
import type { RateLimitKey, RateLimitRuleDTO } from '@/types/admin'

export interface RateLimitsPanelProps {
  rules: RateLimitRuleDTO[] | undefined
  onSave: (input: UpdateRateLimitInput) => Promise<unknown> | void
  onReset: (key: RateLimitKey) => Promise<unknown> | void
  isPending?: boolean
  isLoading?: boolean
  error?: Error | string | null
}

function formatWindow(seconds: number): string {
  if (seconds % 3600 === 0) return seconds === 3600 ? 'hour' : `${seconds / 3600} hours`
  if (seconds % 60 === 0) return seconds === 60 ? 'minute' : `${seconds / 60} minutes`
  return seconds === 1 ? '1 second' : `${seconds} seconds`
}

function parseWholeNumber(raw: string): number {
  const trimmed = raw.trim()
  if (!/^-?\d+$/.test(trimmed)) return Number.NaN
  return Number(trimmed)
}

function errorMessageOf(error: Error | string | null | undefined): string | null {
  if (!error) return null
  return typeof error === 'string' ? error : error.message
}

interface RuleRowProps {
  rule: RateLimitRuleDTO
  onSave: (input: UpdateRateLimitInput) => Promise<unknown> | void
  onReset: (key: RateLimitKey) => Promise<unknown> | void
  isPending: boolean
}

function RateLimitRow({ rule, onSave, onReset, isPending }: RuleRowProps) {
  const [limitDraft, setLimitDraft] = useState<string | null>(null)
  const [windowDraft, setWindowDraft] = useState<string | null>(null)
  const [rowError, setRowError] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState<'save' | 'reset' | null>(null)

  const limitValue = limitDraft ?? String(rule.limit)
  const windowValue = windowDraft ?? String(rule.windowSeconds)

  const parsedLimit = parseWholeNumber(limitValue)
  const parsedWindow = parseWholeNumber(windowValue)
  const validation = updateRateLimitSchema.safeParse({
    key: rule.key,
    limit: parsedLimit,
    windowSeconds: parsedWindow,
  })

  const limitIssue = validation.success
    ? undefined
    : validation.error.issues.find((issue) => issue.path[0] === 'limit')?.message
  const windowIssue = validation.success
    ? undefined
    : validation.error.issues.find((issue) => issue.path[0] === 'windowSeconds')?.message

  const dirty =
    parsedLimit !== rule.limit || parsedWindow !== rule.windowSeconds
  const disabled = isPending || busyAction !== null
  const limitId = `rate-limit-${rule.key}-limit`
  const windowId = `rate-limit-${rule.key}-window`
  const errorId = `rate-limit-${rule.key}-error`
  const validationMessage = limitIssue ?? windowIssue ?? null
  const displayError = rowError ?? (dirty ? validationMessage : null)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (disabled || !dirty) return
    if (!validation.success) {
      setRowError(validation.error.issues[0]?.message ?? 'Enter valid whole numbers')
      return
    }
    setRowError(null)
    setBusyAction('save')
    try {
      await onSave(validation.data)
      setLimitDraft(null)
      setWindowDraft(null)
    } catch (error) {
      setRowError(error instanceof Error ? error.message : 'Could not save rate limit')
    } finally {
      setBusyAction(null)
    }
  }

  async function handleReset() {
    if (disabled || !rule.overridden) return
    setRowError(null)
    setBusyAction('reset')
    try {
      await onReset(rule.key)
      setLimitDraft(null)
      setWindowDraft(null)
    } catch (error) {
      setRowError(error instanceof Error ? error.message : 'Could not reset rate limit')
    } finally {
      setBusyAction(null)
    }
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="px-4 py-3.5 sm:px-5">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-foreground">{rule.name}</span>
            <Badge
              variant={rule.overridden ? 'secondary' : 'outline'}
              className="font-normal"
            >
              {rule.overridden ? 'Overridden' : 'Default'}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            Effective: {rule.limit} per {formatWindow(rule.windowSeconds)} per {rule.per}.
            {rule.overridden && (
              <> Default: {rule.defaultLimit} per {formatWindow(rule.defaultWindowSeconds)}.</>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-end gap-2">
          <div className="w-28">
            <label htmlFor={limitId} className="mb-1 block text-xs text-muted-foreground">
              Limit
            </label>
            <Input
              id={limitId}
              type="number"
              inputMode="numeric"
              min={RATE_LIMIT_BOUNDS.limit.min}
              max={RATE_LIMIT_BOUNDS.limit.max}
              step={1}
              value={limitValue}
              onChange={(event) => {
                setLimitDraft(event.target.value)
                setRowError(null)
              }}
              aria-invalid={Boolean(limitIssue)}
              aria-describedby={displayError ? errorId : undefined}
              disabled={disabled}
              className="h-8 tabular-nums"
            />
          </div>

          <div className="w-36">
            <label htmlFor={windowId} className="mb-1 block text-xs text-muted-foreground">
              Window (seconds)
            </label>
            <Input
              id={windowId}
              type="number"
              inputMode="numeric"
              min={RATE_LIMIT_BOUNDS.windowSeconds.min}
              max={RATE_LIMIT_BOUNDS.windowSeconds.max}
              step={1}
              value={windowValue}
              onChange={(event) => {
                setWindowDraft(event.target.value)
                setRowError(null)
              }}
              aria-invalid={Boolean(windowIssue)}
              aria-describedby={displayError ? errorId : undefined}
              disabled={disabled}
              className="h-8 tabular-nums"
            />
          </div>

          <Button
            type="submit"
            size="sm"
            disabled={disabled || !dirty || !validation.success}
          >
            {busyAction === 'save' ? 'Saving...' : 'Save'}
          </Button>

          {rule.overridden && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleReset}
              disabled={disabled}
            >
              {busyAction === 'reset' ? 'Resetting...' : 'Reset'}
            </Button>
          )}
        </div>
      </div>

      {displayError && (
        <p id={errorId} role="alert" className="mt-2 text-xs text-destructive">
          {displayError}
        </p>
      )}
    </form>
  )
}

/** Admin-editable rate limit rules backed by persisted overrides over built-in defaults. */
export function RateLimitsPanel({
  rules,
  onSave,
  onReset,
  isPending = false,
  isLoading = false,
  error = null,
}: RateLimitsPanelProps) {
  const loadError = errorMessageOf(error)

  return (
    <Panel
      title="Rate limits"
      description="Override built-in request limits. Changes apply within 30 seconds; each web replica counts in memory."
    >
      {isLoading ? (
        <div className="space-y-3 p-4 sm:p-5" aria-busy="true">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : loadError ? (
        <p role="alert" className="px-4 py-3 text-sm text-destructive sm:px-5">
          Could not load rate limits: {loadError}
        </p>
      ) : !rules || rules.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted-foreground sm:px-5">
          No rate limit rules found.
        </p>
      ) : (
        <div className="divide-y">
          {rules.map((rule) => (
            <RateLimitRow
              key={rule.key}
              rule={rule}
              onSave={onSave}
              onReset={onReset}
              isPending={isPending}
            />
          ))}
        </div>
      )}
    </Panel>
  )
}
