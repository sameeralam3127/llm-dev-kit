'use client'

import { AlertTriangle, Cpu, ShieldCheck } from 'lucide-react'
import Link from 'next/link'
import * as React from 'react'

import { EmptyState, ErrorBanner } from '@/components/admin/admin-primitives'
import { Panel } from '@/components/admin/page-header'
import { StatusLabel } from '@/components/admin/status'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { useModels } from '@/hooks/use-models'
import { ROUTES } from '@/lib/constants'
import { isOllamaCloud } from '@/lib/models'
import { plural } from '@/lib/utils'
import type { AdminConfig } from '@/types/admin'
import type { ModelInfo } from '@/types/chat'

function Row({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <div className="grid gap-1 px-5 py-3.5 sm:grid-cols-[14rem_1fr] sm:gap-4">
      <dt className="text-xs font-medium text-muted-foreground sm:pt-0.5">{label}</dt>
      <dd className="min-w-0 text-sm text-foreground">
        {children}
        {hint && <p className="mt-1 text-xs leading-5 text-muted-foreground">{hint}</p>}
      </dd>
    </div>
  )
}

function Days({ days }: { days: number }) {
  return <span>{days > 0 ? plural(days, 'day') : 'Kept forever'}</span>
}

function OnOff({ on }: { on: boolean }) {
  return (
    <StatusLabel
      status={on ? 'ok' : 'off'}
      label={on ? 'On' : 'Off'}
      className="text-foreground"
    />
  )
}

function formatWindow(seconds: number): string {
  if (seconds % 3600 === 0) return seconds === 3600 ? 'hour' : `${seconds / 3600} hours`
  if (seconds % 60 === 0) return seconds === 60 ? 'minute' : `${seconds / 60} minutes`
  return `${seconds} seconds`
}

/** What this instance is set up to do. Rate limits can be adjusted at runtime; other settings live in `.env`. */
export function ConfigPanel({ config }: { config: AdminConfig }) {
  const [rules, setRules] = React.useState(config.rateLimits)
  const [editing, setEditing] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [savedNotice, setSavedNotice] = React.useState(false)

  async function saveLimits(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError(null)
    setSavedNotice(false)
    try {
      const buckets: Record<string, { limit: number; windowSeconds: number }> = {}
      for (const rule of rules) {
        if (rule.bucket) {
          buckets[rule.bucket] = {
            limit: Math.max(1, Math.round(rule.limit)),
            windowSeconds: Math.max(1, Math.round(rule.windowSeconds)),
          }
        }
      }
      const res = await fetch('/api/admin/rate-limits', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ buckets }),
      })
      const payload = (await res.json().catch(() => null)) as
        | { data?: AdminConfig['rateLimits']; error?: { message?: string } }
        | null
      if (!res.ok || !payload?.data) {
        throw new Error(payload?.error?.message ?? 'Could not save rate limits')
      }
      setRules(payload.data)
      setEditing(false)
      setSavedNotice(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save rate limits')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Panel
      title="Configuration"
      description="Environment-managed settings (.env). Rate limits can be tuned live at runtime."
    >
      {!config.sovereignMode && (
        <div
          role="status"
          className="flex items-start gap-2.5 border-b border-amber-500/25 bg-amber-500/10 px-5 py-3 text-xs text-amber-900 dark:text-amber-200"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <p>
            <span className="font-semibold">Sovereign mode is disabled.</span> Cloud model providers
            and remote egress are permitted when API keys are configured.
          </p>
        </div>
      )}

      <dl className="divide-y divide-border/60">
        <Row label="Public address" hint="WEB_PUBLIC_URL: what people type into their browser.">
          <span className="rounded bg-muted/60 px-2 py-0.5 font-mono text-xs">
            {config.publicUrl ?? 'Not set (uses the request host)'}
          </span>
        </Row>
        <Row
          label="Open registration"
          hint="ALLOW_REGISTRATION controls account creation through passwords and external providers. AUTH_SSO_CREATE_USERS can allow first-time internal SSO users when registration is closed."
        >
          <OnOff on={config.registrationOpen} />
        </Row>
        <Row
          label="Sovereign mode"
          hint="SOVEREIGN_MODE: when enabled, cloud models and remote egress are blocked so prompts stay on this machine."
        >
          <div className="flex items-center gap-2">
            <StatusLabel
              status={config.sovereignMode ? 'ok' : 'degraded'}
              label={config.sovereignMode ? 'Enabled' : 'Disabled'}
            />
            {config.sovereignMode && (
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                <ShieldCheck className="size-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                Zero cloud egress
              </span>
            )}
          </div>
        </Row>
        <Row label="Sign-in methods">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary" className="font-normal">Password</Badge>
            <Link href={ROUTES.adminSso} className="text-xs font-medium text-primary hover:underline">
              Manage sign-in providers
            </Link>
          </div>
        </Row>
        <Row label="Default model" hint="DEFAULT_MODEL: used when a chat has not picked one.">
          <span className="rounded border border-border/70 bg-muted/50 px-2 py-0.5 font-mono text-xs">
            {config.defaultModel}
          </span>
        </Row>
        <Row label="Token issuer & audience" hint="Must match the Python services.">
          <span className="font-mono text-xs text-muted-foreground">
            {config.identity.issuer} → {config.identity.audience}
          </span>
        </Row>
        <Row label="Service endpoints">
          <ul className="space-y-1">
            {config.services.map((service) => (
              <li key={service.name} className="flex flex-wrap items-center gap-2 text-xs">
                <span className="w-24 font-medium text-muted-foreground">{service.name}</span>
                <code className="rounded bg-muted/60 px-1.5 py-0.5 font-mono text-[11px]">
                  {service.url}
                </code>
              </li>
            ))}
          </ul>
        </Row>
        <Row
          label="Rate limits"
          hint="Token-bucket limits shared via Redis when configured. Changes apply at runtime."
        >
          {editing ? (
            <form onSubmit={(e) => void saveLimits(e)} className="space-y-2.5">
              <div className="space-y-2 rounded-xl border border-border/80 bg-muted/25 p-3">
                {rules.map((rule, index) => (
                  <div key={rule.name} className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="w-44 font-medium text-foreground">{rule.name}</span>
                    <Input
                      type="number"
                      min={1}
                      aria-label={`${rule.name} limit`}
                      className="h-8 w-20 text-xs tabular-nums"
                      value={rule.limit}
                      onChange={(e) => {
                        const val = Number(e.target.value)
                        setRules((prev) =>
                          prev.map((item, i) => (i === index ? { ...item, limit: val } : item)),
                        )
                      }}
                    />
                    <span className="text-muted-foreground">per</span>
                    <Input
                      type="number"
                      min={1}
                      aria-label={`${rule.name} window seconds`}
                      className="h-8 w-20 text-xs tabular-nums"
                      value={rule.windowSeconds}
                      onChange={(e) => {
                        const val = Number(e.target.value)
                        setRules((prev) =>
                          prev.map((item, i) => (i === index ? { ...item, windowSeconds: val } : item)),
                        )
                      }}
                    />
                    <span className="text-muted-foreground">s ({rule.per})</span>
                  </div>
                ))}
              </div>
              {error && (
                <p role="alert" className="text-xs font-medium text-destructive">
                  {error}
                </p>
              )}
              <div className="flex items-center gap-2 pt-0.5">
                <Button type="submit" size="sm" disabled={saving}>
                  {saving ? 'Saving…' : 'Save limits'}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={saving}
                  onClick={() => {
                    setRules(config.rateLimits)
                    setEditing(false)
                    setError(null)
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          ) : (
            <div className="space-y-2">
              <ul className="space-y-1 text-xs">
                {rules.map((rule) => (
                  <li key={rule.name} className="tabular-nums text-foreground">
                    <span className="font-medium">{rule.name}:</span> {rule.limit} per{' '}
                    {formatWindow(rule.windowSeconds)} per {rule.per}
                  </li>
                ))}
              </ul>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 text-xs"
                  onClick={() => {
                    setEditing(true)
                    setSavedNotice(false)
                  }}
                >
                  Edit rate limits
                </Button>
                {savedNotice && (
                  <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                    Saved
                  </span>
                )}
              </div>
            </div>
          )}
        </Row>
        <Row label="Dashboards" hint="GRAFANA_URL: a link shown on the health panel.">
          {config.dashboardUrl ? (
            <code className="rounded bg-muted/60 px-1.5 py-0.5 font-mono text-xs">
              {config.dashboardUrl}
            </code>
          ) : (
            <span className="text-muted-foreground">Not set</span>
          )}
        </Row>
        <Row
          label="Chat retention"
          hint="RETENTION_CHAT_DAYS: chats untouched this long are deleted, with their messages."
        >
          <Days days={config.retention.chatDays} />
        </Row>
        <Row
          label="Share link lifetime"
          hint="SHARE_LINK_TTL_DAYS: a share link stops working this long after the chat was shared."
        >
          <Days days={config.retention.shareLinkDays} />
        </Row>
        <Row
          label="API key lifetime"
          hint="API_KEY_MAX_AGE_DAYS: a key stops working this long after it was created."
        >
          <Days days={config.retention.apiKeyDays} />
        </Row>
      </dl>
    </Panel>
  )
}

const MODEL_GROUPS = [
  {
    id: 'local',
    title: 'On this machine',
    note: 'Run by Ollama on the host. Nothing leaves the machine.',
  },
  {
    id: 'ollama-cloud',
    title: 'Ollama cloud',
    note: 'Listed by the local Ollama but run on ollama.com: questions and document text leave the machine.',
  },
  {
    id: 'provider',
    title: 'Cloud providers',
    note: 'Blocked while sovereign mode is on. When SOVEREIGN_MODE=false, only server-side keys in .env are used; per-request keys are not accepted by model-gateway.',
  },
] as const

type ModelGroup = (typeof MODEL_GROUPS)[number]['id']

function groupOf(model: ModelInfo): ModelGroup {
  if (model.provider !== 'local') return 'provider'
  return isOllamaCloud(model.id) ? 'ollama-cloud' : 'local'
}

/** Models the chat can offer right now, grouped by where they run. */
export function ModelsPanel() {
  const models = useModels()
  const all = models.data ?? []

  return (
    <Panel
      title="Models & providers"
      description={models.data ? plural(all.length, 'available model') : 'From the model service'}
    >
      {models.isLoading ? (
        <div className="space-y-2.5 p-5">
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-4 w-3/4" />
        </div>
      ) : models.isError ? (
        <div className="p-4">
          <ErrorBanner
            title="Could not list models"
            message={models.error.message}
            onRetry={() => void models.refetch()}
          />
        </div>
      ) : all.length === 0 ? (
        <EmptyState
          icon={Cpu}
          title="No models available"
          description="Pull one on the host, for example ollama pull llama3.1."
          className="py-10"
        />
      ) : (
        <div className="scrollbar-thin max-h-[36rem] divide-y divide-border/60 overflow-y-auto">
          {MODEL_GROUPS.map((group) => {
            const inGroup = all.filter((model) => groupOf(model) === group.id)
            if (inGroup.length === 0) return null
            return (
              <div key={group.id}>
                <div className="border-b border-border/50 bg-muted/35 px-5 py-2.5">
                  <p className="flex items-center justify-between text-xs font-semibold text-foreground">
                    {group.title}
                    <Badge variant="secondary" className="h-5 px-1.5 text-[10px] tabular-nums">
                      {inGroup.length}
                    </Badge>
                  </p>
                  <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">{group.note}</p>
                </div>
                <ul className="divide-y divide-border/50">
                  {inGroup.map((model) => (
                    <li
                      key={model.id}
                      className="flex items-center justify-between gap-3 px-5 py-2.5 transition-colors hover:bg-muted/25"
                    >
                      <span className="truncate font-mono text-xs text-foreground">{model.id}</span>
                      {group.id === 'provider' ? (
                        <Badge variant="outline" className="shrink-0 text-[10px] font-normal">
                          {model.provider}
                        </Badge>
                      ) : group.id === 'ollama-cloud' ? (
                        <Badge variant="destructive" className="shrink-0 text-[10px] font-normal">
                          leaves the machine
                        </Badge>
                      ) : (
                        <Badge variant="secondary" className="shrink-0 text-[10px] font-normal">
                          Local
                        </Badge>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )
          })}
        </div>
      )}
    </Panel>
  )
}
