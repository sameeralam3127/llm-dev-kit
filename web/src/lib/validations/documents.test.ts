import { describe, expect, it } from 'vitest'

import {
  DOCX_MIME,
  chunkerSchema,
  createWorkspaceSchema,
  hasAllowedDocumentMagicBytes,
  isAllowedDocumentFile,
  personalWorkspaceSlug,
  sanitizeDocumentFilename,
  slugifyWorkspaceName,
} from './documents'

describe('documents validations', () => {
  it('accepts fixed and recursive chunkers only', () => {
    expect(chunkerSchema.parse('fixed')).toBe('fixed')
    expect(chunkerSchema.parse('recursive')).toBe('recursive')
    expect(chunkerSchema.safeParse('semantic').success).toBe(false)
  })

  it('allows PDF and DOCX files by mime type or extension', () => {
    expect(isAllowedDocumentFile({ name: 'a.pdf', type: 'application/pdf' })).toBe(true)
    expect(isAllowedDocumentFile({ name: 'a.PDF', type: '' })).toBe(true)
    expect(isAllowedDocumentFile({ name: 'notes.docx', type: DOCX_MIME })).toBe(true)
    expect(isAllowedDocumentFile({ name: 'notes.DOCX', type: '' })).toBe(true)
    expect(isAllowedDocumentFile({ name: 'script.sh', type: 'text/plain' })).toBe(false)
  })

  it('validates workspace names and slugs', () => {
    expect(createWorkspaceSchema.parse({ name: 'Research' })).toEqual({ name: 'Research' })
    expect(createWorkspaceSchema.parse({ name: 'Lab', slug: 'ai-lab-1' })).toEqual({
      name: 'Lab',
      slug: 'ai-lab-1',
    })
    expect(createWorkspaceSchema.safeParse({ name: 'Lab', slug: 'Bad Slug!' }).success).toBe(false)
  })

  it('slugifies workspace names and personal workspace slugs safely', () => {
    expect(slugifyWorkspaceName('  Q4 Research & Notes!  ')).toBe('q4-research-notes')
    expect(slugifyWorkspaceName('!')).toBe('workspace')
    expect(personalWorkspaceSlug('cm0User_123')).toBe('personal-cm0user-123')
  })

  it('verifies PDF and DOCX magic bytes matching declared type or extension', async () => {
    expect(
      await hasAllowedDocumentMagicBytes(new File(['%PDF-1.7 body'], 'a.pdf', { type: 'application/pdf' })),
    ).toBe(true)
    expect(
      await hasAllowedDocumentMagicBytes(new File(['not a pdf'], 'a.pdf', { type: 'application/pdf' })),
    ).toBe(false)
    expect(
      await hasAllowedDocumentMagicBytes(
        new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14])], 'a.pdf', { type: 'application/pdf' }),
      ),
    ).toBe(false)
    expect(
      await hasAllowedDocumentMagicBytes(
        new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14])], 'notes.docx', { type: DOCX_MIME }),
      ),
    ).toBe(true)
    expect(
      await hasAllowedDocumentMagicBytes(new File(['%PDF-1.4'], 'notes.docx', { type: DOCX_MIME })),
    ).toBe(false)
  })

  it('sanitizes uploaded document filenames', () => {
    expect(sanitizeDocumentFilename('handbook.pdf')).toBe('handbook.pdf')
    expect(sanitizeDocumentFilename('../../etc/evil\r\n<script>.pdf')).toBe('evil script .pdf')
    expect(sanitizeDocumentFilename('C:\\temp\\notes\u202e.pdf')).toBe('notes .pdf')
    expect(sanitizeDocumentFilename('...')).toBe('document')
    const longName = `${'a'.repeat(250)}.pdf`
    const sanitized = sanitizeDocumentFilename(longName)
    expect(sanitized.length).toBeLessThanOrEqual(200)
    expect(sanitized.endsWith('.pdf')).toBe(true)
  })
})
