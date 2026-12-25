export type MarketplaceSource = 'local' | 'remote'
export type SignatureScheme = 'ed25519' | 'cosign'

export interface MarketplaceCatalogEntry {
  id: string
  kind: string
  name: string
  version: string
  description: string
  permissions: string[]
  wheel: string
  sha256: string | null
  signature: string | null
  signatureScheme: SignatureScheme | null
  signerKeyId: string | null
  source: MarketplaceSource
  signed: boolean
  installed: boolean
  installedVersion: string | null
  approvedBy: string | null
  approvedAt: string | null
}

export interface InstalledPluginDTO {
  id: string
  kind: string
  name: string
  version: string
  description: string
  permissions: string[]
  source: MarketplaceSource
  sha256: string
  signatureScheme: SignatureScheme
  signerKeyId: string
  approvedBy: string
  approvedAt: string
  status: 'installed' | 'removed'
  updatedAt: string
}

export interface MarketplaceSnapshot {
  sovereignMode: boolean
  registrySource: MarketplaceSource
  signerKeyId: string | null
  entries: MarketplaceCatalogEntry[]
  installed: InstalledPluginDTO[]
  warning: string | null
}
