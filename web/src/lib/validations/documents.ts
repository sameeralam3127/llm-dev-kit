import { z } from 'zod'

export const CHUNKER_OPTIONS = [
  {
    value: 'fixed',
    label: 'Fixed (500 / 50 overlap)',
    shortLabel: 'Fixed',
    description: 'Uniform 500-character windows with 50-character overlap.',
  },
  {
    value: 'recursive',
    label: 'Recursive (paragraph-aware)',
    shortLabel: 'Recursive',
    description: 'Splits along paragraphs, lines, and sentences before falling back to length.',
  },
] as const

export const chunkerSchema = z.enum(['fixed', 'recursive'])

export type DocumentChunker = z.infer<typeof chunkerSchema>

export const DOCUMENT_STAGES = [
  'queued',
  'download',
  'parse',
  'chunk',
  'embed',
  'index',
  'ready',
  'failed',
] as const

export const documentStageSchema = z.enum(DOCUMENT_STAGES)

export type DocumentStage = z.infer<typeof documentStageSchema>

export const workspaceIdParamSchema = z.string().uuid()
export const documentIdParamSchema = z.string().uuid()

export const workspaceSlugSchema = z
  .string()
  .trim()
  .min(2, 'Slug must be at least 2 characters')
  .max(63, 'Slug must be at most 63 characters')
  .regex(
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/,
    'Use lowercase letters, numbers, and hyphens only',
  )

export const createWorkspaceSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(60, 'Name must be at most 60 characters'),
  slug: workspaceSlugSchema.optional(),
})

export const listChunksQuerySchema = z.object({
  workspaceId: workspaceIdParamSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
})

export type CreateWorkspaceInput = z.infer<typeof createWorkspaceSchema>

export const DOCX_MIME =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

export const ALLOWED_DOCUMENT_ACCEPT = `application/pdf,.pdf,${DOCX_MIME},.docx`

export function isAllowedDocumentFile(file: { type?: string; name: string }): boolean {
  const lower = file.name.toLowerCase()
  return (
    file.type === 'application/pdf' ||
    lower.endsWith('.pdf') ||
    file.type === DOCX_MIME ||
    lower.endsWith('.docx')
  )
}

/** Converts a display name into a valid workspace slug. */
export function slugifyWorkspaceName(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/, '')
  return base.length >= 2 ? base : 'workspace'
}

/** Sanitizes a web user ID into the slug for their personal core-api workspace. */
export function personalWorkspaceSlug(userId: string): string {
  const suffix = userId
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
  return `personal-${suffix}`.slice(0, 63).replace(/-+$/, '')
}
