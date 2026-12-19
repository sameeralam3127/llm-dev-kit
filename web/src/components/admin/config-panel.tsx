'use client'

import Link from 'next/link'
import * as React from 'react'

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
    <div className="grid gap-1 px-4 py-3 sm:grid-cols-[14rem_1fr] sm:gap-4">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm">
        {children}
        {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
      </dd>
    </div>
  )
}

function Days({ days }: { days: number }) {
  return <span>{days > 0 ? plural(days, 'day') : 'Kept forever'}</span>
}

function OnOff({ on }: { on: boolean }) {
  return <StatusLabel status={on ? 'ok' : 'off'} label={on ? 'On' : 'Off'} className="text-sm text-foreground" />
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
      description="Read from the environment. Change these in .env, then run docker compose up -d."
    >
      <dl className="divide-y">
        <Row label="Public address" hint="WEB_PUBLIC_URL: what people type into their browser.">
          <span className="font-mono text-xs">{config.publicUrl ?? 'Not set (uses the request host)'}</span>
        </Row>
        <Row label="Open registration" hint="ALLOW_REGISTRATION controls account creation through passwords and external providers. AUTH_SSO_CREATE_USERS can allow first-time internal SSO users when registration is closed.">
          <OnOff on={config.registrationOpen} />
        </Row>
        <Row
          label="Sovereign mode"
          hint="SOVEREIGN_MODE: when enabled, cloud models and remote egress are blocked so prompts stay on this machine."
        >
          <StatusLabel
            status={config.sovereignMode ? 'ok' : 'off'}
            label={config.sovereignMode ? 'Enabled' : 'Disabled'}
            className="text-sm text-foreground"
          />
        </Row>
        <Row label="Sign-in methods">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary" className="font-normal">Password</Badge>
            <Link href={ROUTES.adminSso} className="text-primary underline underline-offset-4">
              Manage sign-in providers
            </Link>
          </div>
        </Row>
        <Row label="Default model" hint="DEFAULT_MODEL: used when a chat has not picked one.">
          <span className="font-mono text-xs">{config.defaultModel}</span>
        </Row>
        <Row label="Token issuer and audience" hint="Must match the Python services.">
          <span className="font-mono text-xs">
            {config.identity.issuer} → {config.identity.audience}
          </span>
        </Row>
        <Row label="Services">
          {config.services.map((service) => (
            <span key={service.name} className="block font-mono text-xs">
              {service.name} {service.url}
            </span>
          ))}
        </Row>
        <Row
          label="Rate limits"
          hint="Token-bucket limits shared via Redis when configured. Changes apply at runtime."
        >
          {editing ? (
            <form onSubmit={(e) => void saveLimits(e)} className="space-y-2">
              <div className="space-y-1.5">
                {rules.map((rule, index) => (
                  <div key={rule.name} className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="w-44 text-muted-foreground">{rule.name}</span>
                    <Input
                      type="number"
                      min={1}
                      aria-label={`${rule.name} limit`}
                      className="h-7 w-20 text-xs"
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
                      className="h-7 w-20 text-xs"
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
              {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
              <div className="flex items-center gap-2 pt-1">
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
            <div className="space-y-1.5">
              <ul className="space-y-0.5">
                {rules.map((rule) => (
                  <li key={rule.name}>
                    {rule.name}: {rule.limit} per {formatWindow(rule.windowSeconds)} per {rule.per}
                  </li>
                ))}
              </ul>
              <div className="flex items-center gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => { setEditing(true); setSavedNotice(false) }}>
                  Edit rate limits
                </Button>
                {savedNotice && <span className="text-xs text-muted-foreground">Saved</span>}
              </div>
            </div>
          )}
        </Row>
        <Row label="Dashboards" hint="GRAFANA_URL: a link shown on the health panel.">
          {config.dashboardUrl ? (
            <span className="font-mono text-xs">{config.dashboardUrl}</span>
          ) : (
            <span className="text-muted-foreground">Not set</span>
          )}
        </Row>
        <Row label="Chat retention" hint="RETENTION_CHAT_DAYS: chats untouched this long are deleted, with their messages.">
          <Days days={config.retention.chatDays} />
        </Row>
        <Row label="Share link lifetime" hint="SHARE_LINK_TTL_DAYS: a share link stops working this long after the chat was shared.">
          <Days days={config.retention.shareLinkDays} />
        </Row>
        <Row label="API key lifetime" hint="API_KEY_MAX_AGE_DAYS: a key stops working this long after it was created.">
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
    <Panel title="Models" description={models.data ? plural(all.length, 'model') : 'From the model service'}>
      {models.isLoading ? (
        <div className="space-y-2 p-4">
          <Skeleton className="h-4 w-1/3" />
          <Skeleton className="h-4 w-1/4" />
        </div>
      ) : models.isError ? (
        <p role="alert" className="px-4 py-3 text-sm text-destructive">
          Could not list models: {models.error.message}
        </p>
      ) : all.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted-foreground">
          No models yet. Pull one on the host, for example ollama pull llama3.1.
        </p>
      ) : (
        <div className="scrollbar-thin max-h-[32rem] divide-y overflow-y-auto">
          {MODEL_GROUPS.map((group) => {
            const inGroup = all.filter((model) => groupOf(model) === group.id)
            if (inGroup.length === 0) return null
            return (
              <div key={group.id}>
                <div className="bg-muted/40 px-4 py-2">
                  <p className="flex items-center justify-between text-xs font-medium">
                    {group.title}
                    <span className="tabular-nums text-muted-foreground">{inGroup.length}</span>
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{group.note}</p>
                </div>
                <ul className="divide-y">
                  {inGroup.map((model) => (
                    <li key={model.id} className="flex items-center justify-between gap-3 px-4 py-2">
                      <span className="truncate font-mono text-xs">{model.id}</span>
                      {group.id === 'provider' ? (
                        <Badge variant="outline" className="shrink-0 font-normal">
                          {model.provider}
                        </Badge>
                      ) : group.id === 'ollama-cloud' ? (
                        <Badge variant="destructive" className="shrink-0 font-normal">
                          leaves the machine
                        </Badge>
                      ) : null}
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
