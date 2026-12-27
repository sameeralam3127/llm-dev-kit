'use client'

import { Lock, Plus, RotateCcw, Settings2, Trash2 } from 'lucide-react'
import { useState } from 'react'

import {
  EmptyState,
  ErrorBanner,
  TABLE_BODY_CLASS,
  TABLE_HEAD_CLASS,
  TABLE_TD_CLASS,
  TABLE_TH_CLASS,
  TABLE_TR_CLASS,
} from '@/components/admin/admin-primitives'
import { Panel } from '@/components/admin/page-header'
import { StatusLabel } from '@/components/admin/status'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { usePluginInventory } from '@/hooks/use-admin'
import {
  getPluginLockReason,
  isSecretConfigKey,
  PLUGIN_CONFIG_MAX_KEYS,
  PLUGIN_CONFIG_STRING_MAX,
  PLUGIN_KEY_REGEX,
  pluginId,
} from '@/lib/plugins'
import type { AdminPlugin, PluginConfigValue } from '@/types/admin'

type ConfigValueType = 'string' | 'number' | 'boolean'

interface ConfigEntryDraft {
  id: string
  key: string
  type: ConfigValueType
  value: string
}

export interface PluginsPanelProps {
  /** Called when an admin toggles a plugin's enabled state. */
  onToggle?: (plugin: AdminPlugin, enabled: boolean) => void | Promise<unknown>
  /** Called when an admin saves non-secret scalar configuration entries. */
  onSaveConfig?: (
    plugin: AdminPlugin,
    config: Record<string, PluginConfigValue>,
  ) => void | Promise<unknown>
  /** Called when an admin resets a plugin override back to its runtime default. */
  onReset?: (plugin: AdminPlugin) => void | Promise<unknown>
  /** Disables controls while a plugin update is in flight. */
  isPending?: boolean
  /** Optional plugin id currently being updated. */
  pendingPluginId?: string | null
}

function toDraftEntries(config: Record<string, PluginConfigValue> | null | undefined): ConfigEntryDraft[] {
  if (!config) return []
  return Object.entries(config).map(([key, value], index) => {
    const type: ConfigValueType =
      typeof value === 'boolean' ? 'boolean' : typeof value === 'number' ? 'number' : 'string'
    return {
      id: `${index}-${key}`,
      key,
      type,
      value: String(value),
    }
  })
}

function validateDraftEntries(entries: ConfigEntryDraft[]): {
  config: Record<string, PluginConfigValue> | null
  rowErrors: Record<string, string>
  formError: string | null
} {
  const rowErrors: Record<string, string> = {}
  const seen = new Set<string>()
  const config: Record<string, PluginConfigValue> = {}

  if (entries.length > PLUGIN_CONFIG_MAX_KEYS) {
    return {
      config: null,
      rowErrors,
      formError: `At most ${PLUGIN_CONFIG_MAX_KEYS} configuration entries are allowed.`,
    }
  }

  for (const entry of entries) {
    const key = entry.key.trim()
    if (!key) {
      rowErrors[entry.id] = 'Key is required.'
      continue
    }
    if (!PLUGIN_KEY_REGEX.test(key) || key === '__proto__' || key === 'constructor' || key === 'prototype') {
      rowErrors[entry.id] = 'Use letters, digits, dots, underscores, or hyphens (1–64 chars).'
      continue
    }
    if (isSecretConfigKey(key)) {
      rowErrors[entry.id] = 'Secret-like keys are blocked. Keep secrets in environment or Docker secrets.'
      continue
    }
    if (seen.has(key)) {
      rowErrors[entry.id] = `Duplicate key "${key}".`
      continue
    }
    seen.add(key)

    if (entry.type === 'boolean') {
      config[key] = entry.value === 'true'
    } else if (entry.type === 'number') {
      if (entry.value.trim() === '') {
        rowErrors[entry.id] = 'Enter a number.'
        continue
      }
      const num = Number(entry.value)
      if (!Number.isFinite(num)) {
        rowErrors[entry.id] = 'Enter a finite number.'
        continue
      }
      config[key] = num
    } else {
      if (entry.value.length > PLUGIN_CONFIG_STRING_MAX) {
        rowErrors[entry.id] = `Values must be at most ${PLUGIN_CONFIG_STRING_MAX} characters.`
        continue
      }
      config[key] = entry.value
    }
  }

  if (Object.keys(rowErrors).length > 0) {
    return { config: null, rowErrors, formError: null }
  }
  return { config, rowErrors: {}, formError: null }
}

/**
 * Cluster-shared plugin inventory and controls. Changes persist in the shared
 * database across replicas and survive restarts; authentication plugins stay
 * locked on and secret-like configuration keys are rejected.
 */
export function PluginsPanel({
  onToggle,
  onSaveConfig,
  onReset,
  isPending = false,
  pendingPluginId = null,
}: PluginsPanelProps = {}) {
  const inventory = usePluginInventory()
  const data = inventory.data

  const [editing, setEditing] = useState<AdminPlugin | null>(null)
  const [entries, setEntries] = useState<ConfigEntryDraft[]>([])
  const [nextRowSeq, setNextRowSeq] = useState(1)
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState<string | null>(null)

  const openConfigure = (plugin: AdminPlugin) => {
    setEditing(plugin)
    setEntries(toDraftEntries(plugin.config))
    setRowErrors({})
    setFormError(null)
  }

  const closeConfigure = () => {
    setEditing(null)
    setRowErrors({})
    setFormError(null)
  }

  const addEntry = () => {
    if (entries.length >= PLUGIN_CONFIG_MAX_KEYS) return
    setEntries((prev) => [
      ...prev,
      { id: `new-${nextRowSeq}`, key: '', type: 'string', value: '' },
    ])
    setNextRowSeq((seq) => seq + 1)
  }

  const updateEntry = (id: string, patch: Partial<ConfigEntryDraft>) => {
    setEntries((prev) =>
      prev.map((entry) => {
        if (entry.id !== id) return entry
        const updated = { ...entry, ...patch }
        if (patch.type && patch.type !== entry.type) {
          updated.value = patch.type === 'boolean' ? 'true' : ''
        }
        return updated
      }),
    )
    setRowErrors((prev) => {
      if (!(id in prev)) return prev
      const copy = { ...prev }
      delete copy[id]
      return copy
    })
    setFormError(null)
  }

  const removeEntry = (id: string) => {
    setEntries((prev) => prev.filter((entry) => entry.id !== id))
    setRowErrors((prev) => {
      if (!(id in prev)) return prev
      const copy = { ...prev }
      delete copy[id]
      return copy
    })
    setFormError(null)
  }

  const handleSave = async () => {
    if (!editing || !onSaveConfig) return
    const result = validateDraftEntries(entries)
    setRowErrors(result.rowErrors)
    setFormError(result.formError)
    if (!result.config) return

    try {
      await onSaveConfig(editing, result.config)
      closeConfigure()
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Could not save plugin settings.')
    }
  }

  const handleReset = async (plugin: AdminPlugin) => {
    if (!onReset) return
    try {
      await onReset(plugin)
      if (editing && pluginId(editing.service, editing.kind, editing.name) === pluginId(plugin.service, plugin.kind, plugin.name)) {
        closeConfigure()
      }
    } catch (error) {
      if (editing) {
        setFormError(error instanceof Error ? error.message : 'Could not reset plugin settings.')
      }
    }
  }

  const isRowPending = (plugin: AdminPlugin) => {
    if (!isPending) return false
    if (!pendingPluginId) return true
    return pendingPluginId === pluginId(plugin.service, plugin.kind, plugin.name)
  }

  const editingLockReason = editing
    ? (editing.lockReason ?? getPluginLockReason(editing.kind, editing.name))
    : null
  const editingPending = editing ? isRowPending(editing) : false

  return (
    <TooltipProvider delayDuration={150}>
      <Panel
        title="Plugins"
        description="Installed in each service, read from its plugin registry. Changes are persisted in the shared database across replicas and survive restarts. Authentication plugins cannot be disabled, and secrets stay in environment or Docker secrets."
      >
        {inventory.isLoading ? (
          <div className="space-y-3 p-5">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-2/3" />
          </div>
        ) : inventory.isError ? (
          <div className="p-5">
            <ErrorBanner
              title="Could not load plugins"
              message={inventory.error.message}
              onRetry={() => void inventory.refetch()}
            />
          </div>
        ) : (
          <>
            {data && data.unreachable.length > 0 && (
              <p role="alert" className="border-b border-destructive/25 bg-destructive/5 px-5 py-2.5 text-xs text-destructive">
                Could not reach {data.unreachable.join(' and ')}, so its plugins are missing from this list.
              </p>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <caption className="sr-only">Installed plugins</caption>
                <thead className={TABLE_HEAD_CLASS}>
                  <tr>
                    <th scope="col" className={TABLE_TH_CLASS}>Plugin</th>
                    <th scope="col" className={TABLE_TH_CLASS}>Service</th>
                    <th scope="col" className={TABLE_TH_CLASS}>State</th>
                    <th scope="col" className={TABLE_TH_CLASS}>Permissions</th>
                    <th scope="col" className={`${TABLE_TH_CLASS} text-right`}>Actions</th>
                  </tr>
                </thead>
                <tbody className={TABLE_BODY_CLASS}>
                  {data?.plugins.length === 0 && (
                    <tr>
                      <td colSpan={5}>
                        <EmptyState
                          icon={Settings2}
                          title="No plugins reported"
                          description="Installed service plugins will appear here automatically."
                        />
                      </td>
                    </tr>
                  )}
                  {data?.plugins.map((plugin) => {
                    const id = pluginId(plugin.service, plugin.kind, plugin.name)
                    const lockReason = plugin.lockReason ?? getPluginLockReason(plugin.kind, plugin.name)
                    const locked = plugin.locked ?? lockReason !== null
                    const busy = isRowPending(plugin)
                    const configCount = plugin.config ? Object.keys(plugin.config).length : 0

                    return (
                      <tr key={id} className={TABLE_TR_CLASS}>
                        <th scope="row" className={`${TABLE_TD_CLASS} font-medium`}>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-xs">
                              {plugin.kind}.{plugin.name}
                            </span>
                            <span className="text-xs font-normal text-muted-foreground">v{plugin.version}</span>
                            {plugin.overridden && (
                              <Badge variant="secondary" className="font-normal">
                                Overridden
                              </Badge>
                            )}
                            {configCount > 0 && (
                              <Badge variant="outline" className="font-normal">
                                {configCount} setting{configCount === 1 ? '' : 's'}
                              </Badge>
                            )}
                          </div>
                          <span className="mt-0.5 block max-w-md text-xs font-normal text-muted-foreground">
                            {plugin.description}
                          </span>
                        </th>
                        <td className="whitespace-nowrap px-4 py-2.5 text-muted-foreground">
                          {plugin.service}
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="flex items-center gap-2.5">
                            {locked ? (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <span className="inline-flex items-center gap-1.5">
                                    <Switch
                                      checked
                                      disabled
                                      aria-label={`${plugin.kind}.${plugin.name} is locked on`}
                                    />
                                    <Lock className="size-3.5 text-muted-foreground" aria-hidden="true" />
                                  </span>
                                </TooltipTrigger>
                                <TooltipContent>
                                  {lockReason ?? 'This plugin cannot be disabled.'}
                                </TooltipContent>
                              </Tooltip>
                            ) : (
                              <Switch
                                checked={plugin.enabled}
                                disabled={busy || !onToggle}
                                aria-label={`Toggle ${plugin.kind}.${plugin.name}`}
                                onCheckedChange={(checked) => {
                                  void onToggle?.(plugin, checked)
                                }}
                              />
                            )}
                            <StatusLabel
                              status={locked || plugin.enabled ? 'ok' : 'off'}
                              label={locked ? 'Locked on' : plugin.enabled ? 'Enabled' : 'Disabled'}
                              className="text-sm text-foreground"
                            />
                          </div>
                        </td>
                        <td className="px-4 py-2.5">
                          {plugin.permissions.length ? (
                            <div className="flex flex-wrap gap-1">
                              {plugin.permissions.map((permission) => (
                                <Badge key={permission} variant="outline" className="font-normal">
                                  {permission}
                                </Badge>
                              ))}
                            </div>
                          ) : (
                            <span className="text-muted-foreground">Nothing</span>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2.5 text-right">
                          <div className="inline-flex items-center gap-1">
                            {plugin.overridden && onReset && (
                              <Button
                                variant="ghost"
                                size="sm"
                                disabled={busy}
                                onClick={() => void handleReset(plugin)}
                              >
                                <RotateCcw className="size-3.5" aria-hidden="true" />
                                Reset
                              </Button>
                            )}
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={busy}
                              onClick={() => openConfigure(plugin)}
                            >
                              <Settings2 className="size-3.5" aria-hidden="true" />
                              Configure
                            </Button>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Panel>

      <Dialog open={editing !== null} onOpenChange={(open) => !open && closeConfigure()}>
        <DialogContent className="max-w-2xl">
          {editing && (
            <>
              <DialogHeader>
                <DialogTitle className="flex flex-wrap items-center gap-2">
                  <span>Configure</span>
                  <span className="font-mono text-base font-medium">
                    {editing.kind}.{editing.name}
                  </span>
                  <Badge variant="outline" className="font-normal">
                    {editing.service}
                  </Badge>
                  {editing.overridden && (
                    <Badge variant="secondary" className="font-normal">
                      Overridden
                    </Badge>
                  )}
                </DialogTitle>
                <DialogDescription>
                  Non-secret scalar settings are persisted in the shared database across replicas and survive restarts. Do not enter API keys, tokens, or passwords here; keep secrets in environment or Docker secrets.
                </DialogDescription>
              </DialogHeader>

              {editingLockReason && (
                <div className="flex items-start gap-2 rounded-lg border border-border/80 bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
                  <Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  <span>{editingLockReason} You may still manage non-secret configuration values below.</span>
                </div>
              )}

              <div className="max-h-[50vh] space-y-3 overflow-y-auto pr-1">
                {entries.length === 0 ? (
                  <p className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
                    No configuration overrides set.
                  </p>
                ) : (
                  entries.map((entry) => {
                    const keyError = rowErrors[entry.id]
                    const liveSecretWarning =
                      !keyError && entry.key.trim() !== '' && isSecretConfigKey(entry.key.trim())
                        ? 'Secret-like keys are blocked. Keep secrets in environment or Docker secrets.'
                        : null
                    const errorMessage = keyError ?? liveSecretWarning

                    return (
                      <div key={entry.id} className="space-y-1">
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1.2fr)_7.5rem_minmax(0,1.3fr)_auto] sm:items-end">
                          <div className="space-y-1">
                            <Label htmlFor={`plugin-key-${entry.id}`} className="text-xs">
                              Key
                            </Label>
                            <Input
                              id={`plugin-key-${entry.id}`}
                              value={entry.key}
                              maxLength={64}
                              placeholder="timeout_seconds"
                              className="font-mono text-xs"
                              aria-invalid={Boolean(errorMessage)}
                              onChange={(event) => updateEntry(entry.id, { key: event.target.value })}
                            />
                          </div>

                          <div className="space-y-1">
                            <Label htmlFor={`plugin-type-${entry.id}`} className="text-xs">
                              Type
                            </Label>
                            <Select
                              value={entry.type}
                              onValueChange={(value) =>
                                updateEntry(entry.id, { type: value as ConfigValueType })
                              }
                            >
                              <SelectTrigger id={`plugin-type-${entry.id}`}>
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="string">String</SelectItem>
                                <SelectItem value="number">Number</SelectItem>
                                <SelectItem value="boolean">Boolean</SelectItem>
                              </SelectContent>
                            </Select>
                          </div>

                          <div className="space-y-1">
                            <Label htmlFor={`plugin-value-${entry.id}`} className="text-xs">
                              Value
                            </Label>
                            {entry.type === 'boolean' ? (
                              <Select
                                value={entry.value === 'true' ? 'true' : 'false'}
                                onValueChange={(value) => updateEntry(entry.id, { value })}
                              >
                                <SelectTrigger id={`plugin-value-${entry.id}`}>
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="true">true</SelectItem>
                                  <SelectItem value="false">false</SelectItem>
                                </SelectContent>
                              </Select>
                            ) : (
                              <Input
                                id={`plugin-value-${entry.id}`}
                                type={entry.type === 'number' ? 'number' : 'text'}
                                step={entry.type === 'number' ? 'any' : undefined}
                                maxLength={entry.type === 'string' ? PLUGIN_CONFIG_STRING_MAX : undefined}
                                value={entry.value}
                                placeholder={entry.type === 'number' ? '30' : 'value'}
                                onChange={(event) => updateEntry(entry.id, { value: event.target.value })}
                              />
                            )}
                          </div>

                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Remove setting ${entry.key || 'row'}`}
                            onClick={() => removeEntry(entry.id)}
                          >
                            <Trash2 className="size-4 text-muted-foreground" aria-hidden="true" />
                          </Button>
                        </div>

                        {errorMessage && (
                          <p role="alert" className="text-xs text-destructive">
                            {errorMessage}
                          </p>
                        )}
                      </div>
                    )
                  })
                )}

                <div className="flex items-center justify-between pt-1">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={entries.length >= PLUGIN_CONFIG_MAX_KEYS || editingPending}
                    onClick={addEntry}
                  >
                    <Plus className="size-3.5" aria-hidden="true" />
                    Add setting
                  </Button>
                  <span className="text-xs text-muted-foreground">
                    {entries.length} / {PLUGIN_CONFIG_MAX_KEYS}
                  </span>
                </div>
              </div>

              {formError && (
                <p role="alert" className="text-sm text-destructive">
                  {formError}
                </p>
              )}

              <DialogFooter className="sm:justify-between">
                <div>
                  {editing.overridden && onReset && (
                    <Button
                      variant="ghost"
                      disabled={editingPending}
                      onClick={() => void handleReset(editing)}
                    >
                      <RotateCcw className="size-3.5" aria-hidden="true" />
                      Reset to default
                    </Button>
                  )}
                </div>
                <div className="flex flex-col-reverse gap-2 sm:flex-row">
                  <Button variant="outline" disabled={editingPending} onClick={closeConfigure}>
                    Cancel
                  </Button>
                  <Button
                    disabled={editingPending || !onSaveConfig}
                    onClick={() => void handleSave()}
                  >
                    Save settings
                  </Button>
                </div>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </TooltipProvider>
  )
}
