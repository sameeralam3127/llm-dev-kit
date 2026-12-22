import type { DocumentChunker, DocumentStage } from '@/lib/validations/documents'
import type { DocumentBackend, TeamDocumentDTO } from '@/types/admin'

export type { DocumentChunker, DocumentStage }

export type WorkspaceRole = 'owner' | 'editor' | 'reader'

export interface WorkspaceDTO {
  id: string
  slug: string
  name: string
  role: WorkspaceRole
  createdAt: string
}

export interface WorkspacesResponse {
  backend: DocumentBackend
  workspaces: WorkspaceDTO[]
  personalWorkspaceId: string | null
}

export interface WorkspaceDocumentsResponse {
  backend: DocumentBackend
  workspaceId: string | null
  documents: TeamDocumentDTO[]
}

export interface DocumentUploadResponse {
  document: TeamDocumentDTO
  duplicate: boolean
}

export interface DocumentChunkDTO {
  id: string
  ord: number
  page: number | null
  text: string
  embedModel: string
}

export interface DocumentChunksPageDTO {
  documentId: string
  title: string | null
  total: number
  limit: number
  offset: number
  chunks: DocumentChunkDTO[]
}
