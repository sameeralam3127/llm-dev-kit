'use client'

import * as React from 'react'

import { PluginsPanel } from '@/components/admin/plugins-panel'
import { RateLimitsPanel } from '@/components/admin/rate-limits-panel'
import { useAdminRateLimits, useUpdatePlugin, useUpdateRateLimit } from '@/hooks/use-admin'
import { pluginId } from '@/lib/plugins'
import type { AdminPlugin, PluginConfigValue, RateLimitKey } from '@/types/admin'

export function SystemControls() {
  const rateLimits = useAdminRateLimits()
  const updateRateLimit = useUpdateRateLimit()
  const updatePlugin = useUpdatePlugin()
  const [pendingPluginId, setPendingPluginId] = React.useState<string | null>(null)

  const handleSaveRateLimit = (input: {
    key: RateLimitKey
    limit: number
    windowSeconds: number
  }) => {
    updateRateLimit.mutate(input)
  }

  const handleResetRateLimit = (key: RateLimitKey) => {
    updateRateLimit.mutate({ key, reset: true })
  }

  const runPluginMutation = async (
    plugin: AdminPlugin,
    payload:
      | { enabled: boolean }
      | { config: Record<string, PluginConfigValue> }
      | { reset: true },
  ) => {
    const id = pluginId(plugin.service, plugin.kind, plugin.name)
    setPendingPluginId(id)
    try {
      await updatePlugin.mutateAsync({
        service: plugin.service,
        kind: plugin.kind,
        name: plugin.name,
        ...payload,
      })
    } finally {
      setPendingPluginId(null)
    }
  }

  return (
    <>
      <RateLimitsPanel
        rules={rateLimits.data ?? []}
        onSave={handleSaveRateLimit}
        onReset={handleResetRateLimit}
        isPending={updateRateLimit.isPending}
        isLoading={rateLimits.isLoading}
        error={rateLimits.isError ? rateLimits.error.message : null}
      />
      <PluginsPanel
        onToggle={(plugin, enabled) => runPluginMutation(plugin, { enabled })}
        onSaveConfig={(plugin, config) => runPluginMutation(plugin, { config })}
        onReset={(plugin) => runPluginMutation(plugin, { reset: true })}
        isPending={updatePlugin.isPending}
        pendingPluginId={pendingPluginId}
      />
    </>
  )
}
