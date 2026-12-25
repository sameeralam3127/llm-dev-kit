import 'server-only'

import { db } from '@/lib/db'
import {
  getPluginLockReason,
  isAllowedConfigKey,
  isSecretConfigKey,
  isValidPluginConfigValue,
  PLUGIN_CONFIG_MAX_KEYS,
  PLUGIN_KEY_REGEX,
  pluginId,
  type PluginService,
} from '@/lib/plugins'
import type { UpdatePluginSettingInput } from '@/lib/validations/plugins'
import { type Actor, recordAudit } from '@/server/audit'
import { ApiError } from '@/server/http'
import type { AdminPlugin, PluginConfigValue } from '@/types/admin'

export interface PluginSettingRecord {
  id: string
  service: PluginService
  kind: string
  name: string
  enabled: boolean
  config: Record<string, PluginConfigValue> | null
  updatedAt: string
}

interface RawPluginSettingRow {
  id: string
  service: string
  kind: string
  name: string
  enabled: boolean
  configJson: string | null
  updatedAt: Date
}

function parseConfigJson(text: string | null): Record<string, PluginConfigValue> | null {
  if (!text) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null

  const clean: Record<string, PluginConfigValue> = {}
  let count = 0
  for (const [key, value] of Object.entries(parsed)) {
    if (count >= PLUGIN_CONFIG_MAX_KEYS) break
    if (!isAllowedConfigKey(key) || !isValidPluginConfigValue(value)) continue
    clean[key] = value
    count += 1
  }
  return count > 0 ? clean : null
}

function sanitizeConfigInput(
  config: Record<string, PluginConfigValue>,
): Record<string, PluginConfigValue> | null {
  const entries = Object.entries(config)
  if (entries.length > PLUGIN_CONFIG_MAX_KEYS) {
    throw new ApiError(
      'invalid_request',
      `At most ${PLUGIN_CONFIG_MAX_KEYS} configuration entries are allowed`,
    )
  }
  const clean: Record<string, PluginConfigValue> = {}
  for (const [key, value] of entries) {
    if (!PLUGIN_KEY_REGEX.test(key) || key === '__proto__' || key === 'constructor' || key === 'prototype') {
      throw new ApiError('invalid_request', `Invalid configuration key "${key}"`)
    }
    if (isSecretConfigKey(key)) {
      throw new ApiError(
        'invalid_request',
        `Configuration key "${key}" looks like a secret. Keep secrets in environment or Docker secrets.`,
      )
    }
    if (!isValidPluginConfigValue(value)) {
      throw new ApiError('invalid_request', `Invalid configuration value for "${key}"`)
    }
    clean[key] = value
  }
  return Object.keys(clean).length > 0 ? clean : null
}

function toRecord(row: RawPluginSettingRow): PluginSettingRecord {
  return {
    id: row.id,
    service: row.service as PluginService,
    kind: row.kind,
    name: row.name,
    enabled: row.enabled,
    config: parseConfigJson(row.configJson),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/**
 * Reads all persisted plugin overrides from the shared database. Malformed
 * `configJson` payloads are safely skipped instead of failing the read.
 */
export async function listPluginSettings(): Promise<Map<string, PluginSettingRecord>> {
  const rows = await db.pluginSetting.findMany()
  const map = new Map<string, PluginSettingRecord>()
  for (const row of rows) {
    const record = toRecord(row)
    map.set(record.id, record)
  }
  return map
}

/**
 * Merges persisted database overrides onto runtime plugin inventory rows.
 * Locked plugins (authentication) always remain enabled even if a stale
 * database row attempts to disable them.
 */
export async function mergePluginSettings(plugins: AdminPlugin[]): Promise<AdminPlugin[]> {
  const settings = await listPluginSettings()
  return plugins.map((plugin) => {
    const id = pluginId(plugin.service, plugin.kind, plugin.name)
    const override = settings.get(id)
    const lockReason = getPluginLockReason(plugin.kind, plugin.name)
    const locked = lockReason !== null
    const defaultEnabled = plugin.defaultEnabled ?? plugin.enabled
    const enabled = locked ? true : (override ? override.enabled : defaultEnabled)

    return {
      ...plugin,
      enabled,
      defaultEnabled,
      locked,
      lockReason,
      overridden: override !== undefined,
      config: override?.config ?? null,
      updatedAt: override?.updatedAt ?? null,
    }
  })
}

/**
 * Updates or resets a plugin's cluster-shared override atomically with its
 * audit event. Never writes secret configuration values to the DB or audit log.
 */
export async function updatePluginSetting(
  actor: Actor,
  input: UpdatePluginSettingInput,
): Promise<PluginSettingRecord | null> {
  const id = pluginId(input.service, input.kind, input.name)
  const lockReason = getPluginLockReason(input.kind, input.name)

  if (input.reset === true) {
    await db.$transaction(async (tx) => {
      const deleted = await tx.pluginSetting.deleteMany({ where: { id } })
      await recordAudit(
        actor,
        {
          action: 'plugin.reset',
          target: `plugin:${id}`,
          detail: {
            service: input.service,
            kind: input.kind,
            name: input.name,
            removed: deleted.count > 0,
          },
        },
        tx,
      )
    })
    return null
  }

  if (lockReason !== null && input.enabled === false) {
    throw new ApiError('conflict', lockReason)
  }

  const nextConfig = input.config !== undefined ? sanitizeConfigInput(input.config) : undefined

  return db.$transaction(async (tx) => {
    const existing = await tx.pluginSetting.findUnique({ where: { id } })
    const enabled = lockReason !== null ? true : (input.enabled ?? existing?.enabled ?? true)
    const configJson =
      nextConfig !== undefined
        ? (nextConfig ? JSON.stringify(nextConfig) : null)
        : (existing?.configJson ?? null)

    const saved = await tx.pluginSetting.upsert({
      where: { id },
      create: {
        id,
        service: input.service,
        kind: input.kind,
        name: input.name,
        enabled,
        configJson,
      },
      update: {
        enabled,
        configJson,
      },
    })

    const effectiveConfig = parseConfigJson(saved.configJson)
    const configKeys = Object.keys(effectiveConfig ?? {}).sort()

    await recordAudit(
      actor,
      {
        action: 'plugin.updated',
        target: `plugin:${id}`,
        detail: {
          service: input.service,
          kind: input.kind,
          name: input.name,
          enabled: saved.enabled,
          configKeys,
        },
      },
      tx,
    )

    return toRecord(saved)
  })
}
