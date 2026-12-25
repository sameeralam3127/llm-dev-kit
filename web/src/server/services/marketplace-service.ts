import 'server-only'

import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { db } from '@/lib/db'
import type {
  InstallMarketplacePluginInput,
  UninstallMarketplacePluginInput,
} from '@/lib/validations/marketplace'
import { type Actor, recordAudit } from '@/server/audit'
import { ApiError, badRequest, notFound } from '@/server/http'
import type {
  InstalledPluginDTO,
  MarketplaceCatalogEntry,
  MarketplaceSnapshot,
  MarketplaceSource,
  SignatureScheme,
} from '@/types/marketplace'

export interface MarketplaceOptions {
  /** Override the bundled local catalog JSON path (useful in tests and custom mounts). */
  catalogPath?: string
  /** Override sovereign mode check (defaults to `process.env.SOVEREIGN_MODE !== 'false'`). */
  sovereignMode?: boolean
}

interface RawInstallRow {
  id: string
  kind: string
  name: string
  version: string
  description: string
  permissionsJson: string
  source: string
  sha256: string
  signatureScheme: string
  signerKeyId: string
  approvedBy: string
  approvedAt: Date
  status: string
  updatedAt: Date
}

interface ParsedCatalog {
  entries: MarketplaceCatalogEntry[]
  signerKeyId: string | null
  warning: string | null
}

/** Fail-closed sovereign mode flag: enabled unless explicitly set to `false`. */
export function isSovereignMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.SOVEREIGN_MODE?.trim().toLowerCase() !== 'false'
}

export function defaultCatalogPath(): string {
  const configured = process.env.MARKETPLACE_CATALOG_PATH?.trim()
  if (configured) return resolve(configured)
  return resolve(process.cwd(), '..', 'plugins', 'marketplace', 'index.json')
}

export function marketplacePluginId(kind: string, name: string): string {
  return `${kind}.${name}`
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function normalizeSignatureScheme(value: unknown): SignatureScheme | null {
  return value === 'ed25519' || value === 'cosign' ? value : null
}

function normalizeSource(value: unknown): MarketplaceSource {
  return value === 'remote' ? 'remote' : 'local'
}

function parsePermissions(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of value) {
    const perm = nonEmptyString(item)
    if (!perm || seen.has(perm)) continue
    seen.add(perm)
    result.push(perm)
  }
  return result
}

function parsePermissionsJson(text: string): string[] {
  try {
    return parsePermissions(JSON.parse(text))
  } catch {
    return []
  }
}

function hasCompleteSignature(entry: {
  sha256: string | null
  signature: string | null
  signatureScheme: SignatureScheme | null
  signerKeyId: string | null
}): entry is {
  sha256: string
  signature: string
  signatureScheme: SignatureScheme
  signerKeyId: string
} {
  return (
    entry.sha256 !== null &&
    entry.signature !== null &&
    entry.signatureScheme !== null &&
    entry.signerKeyId !== null
  )
}

function parseCatalogEntry(raw: unknown): MarketplaceCatalogEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>

  const kind = nonEmptyString(record.kind)
  const name = nonEmptyString(record.name)
  const version = nonEmptyString(record.version)
  if (!kind || !name || !version) return null

  const id = marketplacePluginId(kind, name)
  const description = nonEmptyString(record.description) ?? ''
  const permissions = parsePermissions(record.permissions)
  const wheel = nonEmptyString(record.wheel) ?? ''
  const sha256 = nonEmptyString(record.sha256)
  const signature = nonEmptyString(record.signature)
  const signatureScheme = normalizeSignatureScheme(
    record.signatureScheme ?? record.signature_scheme,
  )
  const signerKeyId = nonEmptyString(record.signerKeyId ?? record.signer_key_id)
  const source = normalizeSource(record.source)

  const signed = hasCompleteSignature({
    sha256,
    signature,
    signatureScheme,
    signerKeyId,
  })

  return {
    id,
    kind,
    name,
    version,
    description,
    permissions,
    wheel,
    sha256,
    signature,
    signatureScheme,
    signerKeyId,
    source,
    signed,
    installed: false,
    installedVersion: null,
    approvedBy: null,
    approvedAt: null,
  }
}

async function readLocalCatalog(catalogPath: string): Promise<ParsedCatalog> {
  let rawText: string
  try {
    rawText = await readFile(catalogPath, 'utf8')
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
    if (code === 'ENOENT') {
      return {
        entries: [],
        signerKeyId: null,
        warning:
          'Bundled local plugin catalog (plugins/marketplace/index.json) was not found in this deployment.',
      }
    }
    return {
      entries: [],
      signerKeyId: null,
      warning: 'Could not read the bundled local plugin catalog.',
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return {
      entries: [],
      signerKeyId: null,
      warning: 'Bundled local plugin catalog is not valid JSON.',
    }
  }

  let rawEntries: unknown[] | null = null
  let catalogSignerKeyId: string | null = null

  if (Array.isArray(parsed)) {
    rawEntries = parsed
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>
    catalogSignerKeyId = nonEmptyString(obj.signerKeyId ?? obj.signer_key_id)
    if (Array.isArray(obj.entries)) rawEntries = obj.entries
    else if (Array.isArray(obj.plugins)) rawEntries = obj.plugins
  }

  if (!rawEntries) {
    return {
      entries: [],
      signerKeyId: catalogSignerKeyId,
      warning: 'Bundled local plugin catalog has an unexpected format.',
    }
  }

  const entries: MarketplaceCatalogEntry[] = []
  for (const item of rawEntries) {
    const entry = parseCatalogEntry(item)
    if (entry) entries.push(entry)
  }

  const signerKeyId =
    catalogSignerKeyId ?? entries.find((entry) => entry.signerKeyId !== null)?.signerKeyId ?? null

  return { entries, signerKeyId, warning: null }
}

function toInstalledDTO(row: RawInstallRow): InstalledPluginDTO {
  const scheme = normalizeSignatureScheme(row.signatureScheme) ?? 'ed25519'
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    version: row.version,
    description: row.description,
    permissions: parsePermissionsJson(row.permissionsJson),
    source: normalizeSource(row.source),
    sha256: row.sha256,
    signatureScheme: scheme,
    signerKeyId: row.signerKeyId,
    approvedBy: row.approvedBy,
    approvedAt: row.approvedAt.toISOString(),
    status: row.status === 'removed' ? 'removed' : 'installed',
    updatedAt: row.updatedAt.toISOString(),
  }
}

/**
 * Returns the local plugin marketplace catalog merged with installed records.
 * Fails closed on signatures: entries missing any digest or signature metadata
 * field are marked `signed: false` and cannot be installed.
 */
export async function getMarketplaceSnapshot(
  options: MarketplaceOptions = {},
): Promise<MarketplaceSnapshot> {
  const sovereignMode = options.sovereignMode ?? isSovereignMode()
  const catalogPath = options.catalogPath ?? defaultCatalogPath()

  const [catalog, installedRows] = await Promise.all([
    readLocalCatalog(catalogPath),
    db.pluginInstall.findMany({
      where: { status: 'installed' },
      orderBy: [{ kind: 'asc' }, { name: 'asc' }],
    }),
  ])

  const installed = installedRows.map(toInstalledDTO)
  const installedById = new Map(installed.map((item) => [item.id, item]))

  const entries = catalog.entries.map((entry) => {
    const match = installedById.get(entry.id)
    if (!match) return entry
    return {
      ...entry,
      installed: true,
      installedVersion: match.version,
      approvedBy: match.approvedBy,
      approvedAt: match.approvedAt,
    }
  })

  return {
    sovereignMode,
    registrySource: 'local',
    signerKeyId: catalog.signerKeyId,
    entries,
    installed,
    warning: catalog.warning,
  }
}

/**
 * Validates signature metadata, sovereign-mode policy, permission approval, and
 * unsandboxed execution acknowledgment before recording an installed plugin and
 * its audit event in a single database transaction.
 */
export async function installMarketplacePlugin(
  actor: Actor,
  input: InstallMarketplacePluginInput,
  options: MarketplaceOptions = {},
): Promise<InstalledPluginDTO> {
  const sovereignMode = options.sovereignMode ?? isSovereignMode()
  const catalogPath = options.catalogPath ?? defaultCatalogPath()

  if (sovereignMode && input.source === 'remote') {
    throw new ApiError(
      'forbidden',
      'Remote plugin registries are blocked while sovereign mode is enabled.',
    )
  }

  if (input.acknowledgeUnsandboxed !== true) {
    throw badRequest(
      'You must acknowledge that plugins run unsandboxed in-process before installing.',
    )
  }

  const catalog = await readLocalCatalog(catalogPath)
  const entry = catalog.entries.find(
    (item) =>
      item.kind === input.kind &&
      item.name === input.name &&
      item.version === input.version,
  )
  if (!entry) {
    throw notFound(`Plugin ${input.kind}.${input.name}@${input.version}`)
  }

  if (sovereignMode && entry.source === 'remote') {
    throw new ApiError(
      'forbidden',
      'Remote plugin registries are blocked while sovereign mode is enabled.',
    )
  }

  if (
    !entry.signed ||
    !hasCompleteSignature({
      sha256: entry.sha256,
      signature: entry.signature,
      signatureScheme: entry.signatureScheme,
      signerKeyId: entry.signerKeyId,
    })
  ) {
    throw new ApiError(
      'conflict',
      'Unsigned plugins cannot be installed. Sign the plugin and verify it offline first.',
    )
  }

  const approvedSet = new Set(input.approvedPermissions)
  const missingPermissions = entry.permissions.filter((perm) => !approvedSet.has(perm))
  if (missingPermissions.length > 0) {
    throw badRequest(
      `All declared permissions must be approved before installing. Missing: ${missingPermissions.join(', ')}`,
    )
  }

  const id = marketplacePluginId(entry.kind, entry.name)
  const effectiveSource: MarketplaceSource = input.source ?? entry.source
  const permissionsJson = JSON.stringify(entry.permissions)

  return db.$transaction(async (tx) => {
    const approvedAt = new Date()
    const saved = await tx.pluginInstall.upsert({
      where: { id },
      create: {
        id,
        kind: entry.kind,
        name: entry.name,
        version: entry.version,
        description: entry.description,
        permissionsJson,
        source: effectiveSource,
        sha256: entry.sha256!,
        signatureScheme: entry.signatureScheme!,
        signerKeyId: entry.signerKeyId!,
        approvedBy: actor.email,
        approvedAt,
        status: 'installed',
      },
      update: {
        version: entry.version,
        description: entry.description,
        permissionsJson,
        source: effectiveSource,
        sha256: entry.sha256!,
        signatureScheme: entry.signatureScheme!,
        signerKeyId: entry.signerKeyId!,
        approvedBy: actor.email,
        approvedAt,
        status: 'installed',
      },
    })

    await recordAudit(
      actor,
      {
        action: 'marketplace.plugin_installed',
        target: `plugin:${id}`,
        detail: {
          kind: entry.kind,
          name: entry.name,
          version: entry.version,
          permissions: entry.permissions,
          signatureScheme: entry.signatureScheme,
          signerKeyId: entry.signerKeyId,
          sha256: entry.sha256,
          source: effectiveSource,
        },
      },
      tx,
    )

    return toInstalledDTO(saved)
  })
}

/**
 * Marks an installed marketplace plugin as removed and writes an audit event in
 * the same transaction.
 */
export async function uninstallMarketplacePlugin(
  actor: Actor,
  input: UninstallMarketplacePluginInput,
): Promise<void> {
  const id = marketplacePluginId(input.kind, input.name)

  await db.$transaction(async (tx) => {
    const existing = await tx.pluginInstall.findUnique({ where: { id } })
    if (!existing || existing.status !== 'installed') {
      throw notFound(`Installed plugin ${id}`)
    }

    await tx.pluginInstall.update({
      where: { id },
      data: { status: 'removed' },
    })

    await recordAudit(
      actor,
      {
        action: 'marketplace.plugin_uninstalled',
        target: `plugin:${id}`,
        detail: {
          kind: existing.kind,
          name: existing.name,
          version: existing.version,
        },
      },
      tx,
    )
  })
}
