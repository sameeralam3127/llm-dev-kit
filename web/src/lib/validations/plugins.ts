import { z } from 'zod'

import {
  isSecretConfigKey,
  PLUGIN_CONFIG_MAX_KEYS,
  PLUGIN_CONFIG_STRING_MAX,
  PLUGIN_KEY_REGEX,
  PLUGIN_SERVICES,
} from '@/lib/plugins'

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export const pluginConfigValueSchema = z.union([
  z.string().max(PLUGIN_CONFIG_STRING_MAX, `Values must be at most ${PLUGIN_CONFIG_STRING_MAX} characters`),
  z.number().finite('Numbers must be finite'),
  z.boolean(),
])

export const pluginConfigSchema = z
  .record(z.string(), pluginConfigValueSchema)
  .superRefine((config, ctx) => {
    const entries = Object.keys(config)
    if (entries.length > PLUGIN_CONFIG_MAX_KEYS) {
      ctx.addIssue({
        code: 'custom',
        message: `At most ${PLUGIN_CONFIG_MAX_KEYS} configuration entries are allowed`,
      })
    }
    for (const key of entries) {
      if (!PLUGIN_KEY_REGEX.test(key) || FORBIDDEN_KEYS.has(key)) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: `Invalid configuration key "${key}"`,
        })
        continue
      }
      if (isSecretConfigKey(key)) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: `Configuration key "${key}" looks like a secret. Keep secrets in environment or Docker secrets.`,
        })
      }
    }
  })

export const updatePluginSettingSchema = z
  .strictObject({
    service: z.enum(PLUGIN_SERVICES),
    kind: z
      .string()
      .trim()
      .min(1, 'Plugin kind is required')
      .max(64, 'Plugin kind must be at most 64 characters')
      .regex(/^[a-z0-9_-]+$/i, 'Plugin kind may contain only letters, digits, underscores, and hyphens'),
    name: z
      .string()
      .trim()
      .min(1, 'Plugin name is required')
      .max(100, 'Plugin name must be at most 100 characters')
      .regex(/^[a-z0-9._-]+$/i, 'Plugin name may contain only letters, digits, dots, underscores, and hyphens'),
    enabled: z.boolean().optional(),
    config: pluginConfigSchema.optional(),
    reset: z.boolean().optional(),
  })
  .refine(
    (data) => data.reset === true || data.enabled !== undefined || data.config !== undefined,
    { message: 'Provide enabled, config, or reset: true' },
  )

export type UpdatePluginSettingInput = z.infer<typeof updatePluginSettingSchema>
