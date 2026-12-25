'use client'

import * as React from 'react'

import { PluginsPanel } from '@/components/admin/plugins-panel'
import { useUpdatePlugin } from '@/hooks/use-admin'
import { pluginId } from '@/lib/plugins'
import type { AdminPlugin, PluginConfigValue } from '@/types/admin'

export function SystemPluginsSection() {
  const updatePlugin = useUpdatePlugin()
  const [pendingPluginId, setPendingPluginId] = React.useState<string | null>(null)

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
    <PluginsPanel
      onToggle={(plugin, enabled) => runPluginMutation(plugin, { enabled })}
      onSaveConfig={(plugin, config) => runPluginMutation(plugin, { config })}
      onReset={(plugin) => runPluginMutation(plugin, { reset: true })}
      isPending={updatePlugin.isPending}
      pendingPluginId={pendingPluginId}
    />
  )
}
