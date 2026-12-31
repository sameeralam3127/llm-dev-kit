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

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d] as const // %PDF-
const DOCX_MAGIC = [0x50, 0x4b, 0x03, 0x04] as const // PK\x03\x04
const MAX_FILENAME_LENGTH = 200

function hasPrefix(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.length < prefix.length) return false
  for (let i = 0; i < prefix.length; i += 1) {
    if (bytes[i] !== prefix[i]) return false
  }
  return true
}

export function isAllowedDocumentFile(file: { type?: string; name: string }): boolean {
  const lower = file.name.toLowerCase()
  return (
    file.type === 'application/pdf' ||
    lower.endsWith('.pdf') ||
    file.type === DOCX_MIME ||
    lower.endsWith('.docx')
  )
}

/**
 * Inspect the leading file bytes to verify PDF (`%PDF-`) or DOCX (`PK\x03\x04`)
 * magic signatures, matching the declared type/extension.
 */
export async function hasAllowedDocumentMagicBytes(file: {
  type?: string
  name: string
  slice: (start?: number, end?: number) => Blob
}): Promise<boolean> {
  const lower = file.name.toLowerCase()
  const looksPdf =
    lower.endsWith('.pdf') || (!lower.endsWith('.docx') && file.type === 'application/pdf')
  const looksDocx =
    lower.endsWith('.docx') || (!lower.endsWith('.pdf') && file.type === DOCX_MIME)
  if (!looksPdf && !looksDocx) return false
  const bytes = new Uint8Array(await file.slice(0, 5).arrayBuffer())
  if (looksPdf && hasPrefix(bytes, PDF_MAGIC)) return true
  if (looksDocx && hasPrefix(bytes, DOCX_MAGIC)) return true
  return false
}

/**
 * Strip path separators, control/bidi characters, and markup delimiters from
 * an uploaded document filename before storing, auditing, or forwarding it.
 */
export function sanitizeDocumentFilename(raw: string): string {
  const base = raw.replaceAll('\\', '/').split('/').pop() ?? ''
  const cleaned = base
    .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069<>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
  if (!cleaned) return 'document'
  if (cleaned.length <= MAX_FILENAME_LENGTH) return cleaned
  const dot = cleaned.lastIndexOf('.')
  const ext = dot > 0 && cleaned.length - dot <= 10 ? cleaned.slice(dot) : ''
  return `${cleaned.slice(0, MAX_FILENAME_LENGTH - ext.length).trim()}${ext}`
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
