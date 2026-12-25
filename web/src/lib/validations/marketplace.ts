import { z } from 'zod'

const KIND_REGEX = /^[a-z0-9_-]+$/i
const NAME_REGEX = /^[a-z0-9._-]+$/i

export const marketplaceSourceSchema = z.enum(['local', 'remote'])

const pluginKindSchema = z
  .string()
  .trim()
  .min(1, 'Plugin kind is required')
  .max(64, 'Plugin kind must be at most 64 characters')
  .regex(KIND_REGEX, 'Plugin kind may contain only letters, digits, underscores, and hyphens')

const pluginNameSchema = z
  .string()
  .trim()
  .min(1, 'Plugin name is required')
  .max(100, 'Plugin name must be at most 100 characters')
  .regex(NAME_REGEX, 'Plugin name may contain only letters, digits, dots, underscores, and hyphens')

export const installMarketplacePluginSchema = z.strictObject({
  kind: pluginKindSchema,
  name: pluginNameSchema,
  version: z
    .string()
    .trim()
    .min(1, 'Plugin version is required')
    .max(64, 'Plugin version must be at most 64 characters'),
  approvedPermissions: z
    .array(z.string().trim().min(1, 'Permission cannot be empty').max(64))
    .max(20, 'At most 20 permissions may be approved'),
  acknowledgeUnsandboxed: z.literal(true, {
    message: 'You must acknowledge that plugins run unsandboxed in-process before installing.',
  }),
  source: marketplaceSourceSchema.optional(),
})

export const uninstallMarketplacePluginSchema = z.strictObject({
  kind: pluginKindSchema,
  name: pluginNameSchema,
})

export type InstallMarketplacePluginInput = z.infer<typeof installMarketplacePluginSchema>
export type UninstallMarketplacePluginInput = z.infer<typeof uninstallMarketplacePluginSchema>
