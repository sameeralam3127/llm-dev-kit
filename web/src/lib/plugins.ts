import type { PluginConfigValue } from '@/types/admin'

export const PLUGIN_SERVICES = ['llm-service', 'rag-service', 'core-api'] as const

export type PluginService = (typeof PLUGIN_SERVICES)[number]

export const PLUGIN_KEY_REGEX = /^[a-zA-Z0-9_.-]{1,64}$/
export const PLUGIN_CONFIG_MAX_KEYS = 20
export const PLUGIN_CONFIG_STRING_MAX = 500

const SECRET_CONFIG_KEY_PATTERN =
  /(secret|api[_-]?key|token|password|credential|private[_-]?key|auth)/i

const FORBIDDEN_CONFIG_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/** Canonical composite key matching `PluginSetting.id`. */
export function pluginId(service: string, kind: string, name: string): string {
  return `${service}:${kind}:${name}`
}

/**
 * Returns a human-readable lock reason for plugins that must never be disabled
 * from the admin console, or `null` when the plugin may be toggled.
 */
export function getPluginLockReason(kind: string, name: string): string | null {
  if (kind.trim().toLowerCase() === 'auth') {
    const label = name.trim()
    return label
      ? `Authentication plugin "${label}" cannot be disabled.`
      : 'Authentication plugins cannot be disabled.'
  }
  return null
}

/**
 * Rejects configuration keys that look like credentials or secrets. Secrets
 * belong in environment variables or Docker secrets, never in the database.
 */
export function isSecretConfigKey(key: string): boolean {
  return SECRET_CONFIG_KEY_PATTERN.test(key)
}

/** True when a key is syntactically valid and safe to store as a config entry. */
export function isAllowedConfigKey(key: string): boolean {
  return (
    PLUGIN_KEY_REGEX.test(key) &&
    !FORBIDDEN_CONFIG_KEYS.has(key) &&
    !isSecretConfigKey(key)
  )
}

/** True when a value is a safe non-secret scalar supported by plugin settings. */
export function isValidPluginConfigValue(value: unknown): value is PluginConfigValue {
  if (typeof value === 'string') return value.length <= PLUGIN_CONFIG_STRING_MAX
  if (typeof value === 'number') return Number.isFinite(value)
  return typeof value === 'boolean'
}
