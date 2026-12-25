'use client'

import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { Panel } from '@/components/admin/page-header'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import type {
  InstallMarketplacePluginInput,
  UninstallMarketplacePluginInput,
} from '@/lib/validations/marketplace'
import { cn } from '@/lib/utils'
import type {
  InstalledPluginDTO,
  MarketplaceCatalogEntry,
  MarketplaceSnapshot,
} from '@/types/marketplace'

export interface MarketplacePanelProps {
  /** Controlled snapshot (e.g. from React Query). When omitted, uses `initialSnapshot` and local fetch. */
  snapshot?: MarketplaceSnapshot
  /** Server-loaded snapshot for standalone rendering before external hooks are wired. */
  initialSnapshot?: MarketplaceSnapshot
  /** Called when an admin confirms installing a signed plugin. */
  onInstall?: (input: InstallMarketplacePluginInput) => void | Promise<unknown>
  /** Called when an admin confirms uninstalling a plugin. */
  onUninstall?: (input: UninstallMarketplacePluginInput) => void | Promise<unknown>
  /** Disables mutation controls while a request is in flight. */
  isPending?: boolean
  /** Shows loading skeletons while data is fetching. */
  isLoading?: boolean
  /** Optional error message to show when loading fails. */
  error?: string | null
}

function formatTimestamp(iso: string | null): string {
  if (!iso) return ''
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(iso))
  } catch {
    return iso
  }
}

async function readApiError(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { error?: { message?: string } }
    if (body?.error?.message) return body.error.message
  } catch {
    // ignore malformed error bodies
  }
  return fallback
}

/**
 * Admin marketplace catalog and install manager.
 * Enforces signed-only installs, explicit per-permission approval, and an
 * unsandboxed in-process execution acknowledgment before submitting.
 */
export function MarketplacePanel({
  snapshot: controlledSnapshot,
  initialSnapshot,
  onInstall,
  onUninstall,
  isPending: controlledPending = false,
  isLoading = false,
  error: controlledError = null,
}: MarketplacePanelProps = {}) {
  const [localSnapshot, setLocalSnapshot] = useState<MarketplaceSnapshot | undefined>(
    initialSnapshot,
  )
  const [localPending, setLocalPending] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)

  const [approving, setApproving] = useState<MarketplaceCatalogEntry | null>(null)
  const [approvedPermissions, setApprovedPermissions] = useState<Record<string, boolean>>({})
  const [acknowledgedUnsandboxed, setAcknowledgedUnsandboxed] = useState(false)
  const [dialogError, setDialogError] = useState<string | null>(null)

  const [removing, setRemoving] = useState<{ kind: string; name: string; id: string } | null>(null)

  const snapshot = controlledSnapshot ?? localSnapshot
  const isPending = controlledPending || localPending
  const errorMessage = controlledError ?? localError

  const refreshLocalSnapshot = async () => {
    const response = await fetch('/api/admin/marketplace', { cache: 'no-store' })
    if (!response.ok) {
      throw new Error(await readApiError(response, 'Could not refresh marketplace catalog.'))
    }
    const body = (await response.json()) as { data: MarketplaceSnapshot }
    setLocalSnapshot(body.data)
    setLocalError(null)
  }

  const openInstallDialog = (entry: MarketplaceCatalogEntry) => {
    if (!entry.signed) return
    const initialChecks: Record<string, boolean> = {}
    for (const perm of entry.permissions) {
      initialChecks[perm] = false
    }
    setApproving(entry)
    setApprovedPermissions(initialChecks)
    setAcknowledgedUnsandboxed(false)
    setDialogError(null)
  }

  const closeInstallDialog = () => {
    setApproving(null)
    setApprovedPermissions({})
    setAcknowledgedUnsandboxed(false)
    setDialogError(null)
  }

  const allPermissionsApproved = approving
    ? approving.permissions.every((perm) => approvedPermissions[perm] === true)
    : false

  const canConfirmInstall =
    Boolean(approving?.signed) && allPermissionsApproved && acknowledgedUnsandboxed && !isPending

  const handleConfirmInstall = async () => {
    if (!approving || !canConfirmInstall) return
    setDialogError(null)

    const payload: InstallMarketplacePluginInput = {
      kind: approving.kind,
      name: approving.name,
      version: approving.version,
      approvedPermissions: approving.permissions.filter((perm) => approvedPermissions[perm] === true),
      acknowledgeUnsandboxed: true,
      source: approving.source,
    }

    if (onInstall) {
      try {
        await onInstall(payload)
        closeInstallDialog()
      } catch (err) {
        setDialogError(err instanceof Error ? err.message : 'Could not install plugin.')
      }
      return
    }

    setLocalPending(true)
    try {
      const response = await fetch('/api/admin/marketplace', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!response.ok) {
        throw new Error(await readApiError(response, 'Could not install plugin.'))
      }
      const body = (await response.json()) as { data: InstalledPluginDTO }
      await refreshLocalSnapshot()
      toast.success(`Installed ${body.data.id} (${body.data.version})`)
      closeInstallDialog()
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not install plugin.'
      setDialogError(message)
      toast.error('Install failed', { description: message })
    } finally {
      setLocalPending(false)
    }
  }

  const handleConfirmUninstall = async () => {
    if (!removing) return
    const payload: UninstallMarketplacePluginInput = {
      kind: removing.kind,
      name: removing.name,
    }

    if (onUninstall) {
      try {
        await onUninstall(payload)
        setRemoving(null)
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Could not uninstall plugin.'
        toast.error('Uninstall failed', { description: message })
      }
      return
    }

    setLocalPending(true)
    try {
      const response = await fetch('/api/admin/marketplace', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!response.ok) {
        throw new Error(await readApiError(response, 'Could not uninstall plugin.'))
      }
      await refreshLocalSnapshot()
      toast.success(`Uninstalled ${removing.id}`)
      setRemoving(null)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not uninstall plugin.'
      toast.error('Uninstall failed', { description: message })
    } finally {
      setLocalPending(false)
    }
  }

  if (isLoading && !snapshot) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-14 w-full rounded-xl" />
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    )
  }

  if (errorMessage && !snapshot) {
    return (
      <Panel title="Plugin marketplace">
        <div className="flex items-start gap-3 px-5 py-6 text-sm text-red-700 dark:text-red-400">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <p>{errorMessage}</p>
        </div>
      </Panel>
    )
  }

  const entries = snapshot?.entries ?? []
  const sovereignMode = snapshot?.sovereignMode ?? true
  const warning = snapshot?.warning ?? null

  return (
    <TooltipProvider>
      <div className="space-y-6">
        <div
          className={cn(
            'flex flex-col gap-2 rounded-xl border px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between',
            sovereignMode
              ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
              : 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300',
          )}
        >
          <div className="flex items-center gap-2.5 font-medium">
            {sovereignMode ? (
              <Lock className="size-4 shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
            )}
            <span>
              {sovereignMode
                ? 'Bundled local catalog · Remote registries blocked'
                : 'Sovereign mode off · Local catalog active'}
            </span>
          </div>
          {snapshot?.signerKeyId && (
            <span className="font-mono text-xs opacity-90">
              Signer key: {snapshot.signerKeyId}
            </span>
          )}
        </div>

        {warning && (
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-800 dark:text-amber-300"
          >
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <p>{warning}</p>
          </div>
        )}

        <Panel
          title="Catalog"
          description="Only cryptographically signed plugins with explicit permission approval can be installed. Wheels must be verified offline before enabling."
        >
          {entries.length === 0 ? (
            <div className="px-5 py-10 text-center text-sm text-muted-foreground">
              No marketplace plugins are listed in the bundled local catalog.
            </div>
          ) : (
            <div className="divide-y divide-border/70">
              {entries.map((entry) => {
                const installDisabled = !entry.signed || isPending
                return (
                  <div
                    key={`${entry.id}@${entry.version}`}
                    className="flex flex-col gap-4 px-5 py-4 lg:flex-row lg:items-start lg:justify-between"
                  >
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-semibold">{entry.id}</span>
                        <Badge variant="outline" className="font-mono text-[11px]">
                          v{entry.version}
                        </Badge>
                        {entry.signed && entry.signatureScheme ? (
                          <Badge className="gap-1 border-emerald-500/25 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-400">
                            <ShieldCheck className="size-3" aria-hidden="true" />
                            Signed ({entry.signatureScheme})
                          </Badge>
                        ) : (
                          <Badge className="gap-1 border-red-500/25 bg-red-500/10 text-red-700 hover:bg-red-500/15 dark:text-red-400">
                            <ShieldAlert className="size-3" aria-hidden="true" />
                            Unsigned
                          </Badge>
                        )}
                        {entry.installed && (
                          <Badge className="gap-1 border-sky-500/25 bg-sky-500/10 text-sky-700 hover:bg-sky-500/15 dark:text-sky-400">
                            <CheckCircle2 className="size-3" aria-hidden="true" />
                            Installed
                          </Badge>
                        )}
                      </div>

                      {entry.description && (
                        <p className="text-sm text-muted-foreground">{entry.description}</p>
                      )}

                      <div className="flex flex-wrap items-center gap-1.5">
                        {entry.permissions.length > 0 ? (
                          entry.permissions.map((perm) => (
                            <Badge
                              key={perm}
                              variant="secondary"
                              className="font-mono text-[11px] font-normal"
                            >
                              {perm}
                            </Badge>
                          ))
                        ) : (
                          <span className="text-xs text-muted-foreground">
                            No extra permissions declared
                          </span>
                        )}
                      </div>

                      {entry.installed && (entry.approvedBy || entry.approvedAt) && (
                        <p className="text-xs text-muted-foreground">
                          Approved
                          {entry.approvedBy ? ` by ${entry.approvedBy}` : ''}
                          {entry.approvedAt ? ` on ${formatTimestamp(entry.approvedAt)}` : ''}
                          {entry.installedVersion ? ` · v${entry.installedVersion}` : ''}
                        </p>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {entry.installed ? (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={isPending}
                          onClick={() =>
                            setRemoving({ kind: entry.kind, name: entry.name, id: entry.id })
                          }
                          className="text-red-600 hover:bg-red-500/10 hover:text-red-700 dark:text-red-400"
                        >
                          <Trash2 className="mr-1.5 size-3.5" aria-hidden="true" />
                          Uninstall
                        </Button>
                      ) : !entry.signed ? (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span className="inline-flex">
                              <Button variant="outline" size="sm" disabled>
                                <ShieldAlert className="mr-1.5 size-3.5" aria-hidden="true" />
                                Unsigned
                              </Button>
                            </span>
                          </TooltipTrigger>
                          <TooltipContent>
                            Unsigned plugins cannot be installed. Sign and verify the plugin offline
                            first.
                          </TooltipContent>
                        </Tooltip>
                      ) : (
                        <Button
                          size="sm"
                          disabled={installDisabled}
                          onClick={() => openInstallDialog(entry)}
                        >
                          <Download className="mr-1.5 size-3.5" aria-hidden="true" />
                          Install
                        </Button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </Panel>
      </div>

      <Dialog open={approving !== null} onOpenChange={(open) => !open && closeInstallDialog()}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>Approve plugin installation</DialogTitle>
            <DialogDescription>
              Review the signature provenance and approve every declared permission for{' '}
              <span className="font-mono font-medium text-foreground">
                {approving ? `${approving.id} v${approving.version}` : ''}
              </span>
              .
            </DialogDescription>
          </DialogHeader>

          {approving && (
            <div className="space-y-4">
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-lg border border-red-500/35 bg-red-500/10 p-3 text-sm text-red-800 dark:text-red-300"
              >
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <p className="font-medium">
                  Plugins run in-process with the host service&apos;s full permissions and are NOT
                  sandboxed.
                </p>
              </div>

              <div className="rounded-lg border border-border/80 bg-muted/40 p-3 text-xs">
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
                  <dt className="text-muted-foreground">Scheme</dt>
                  <dd className="font-mono font-medium">{approving.signatureScheme ?? '—'}</dd>
                  <dt className="text-muted-foreground">Signer key</dt>
                  <dd className="break-all font-mono">{approving.signerKeyId ?? '—'}</dd>
                  <dt className="text-muted-foreground">SHA-256</dt>
                  <dd className="break-all font-mono">{approving.sha256 ?? '—'}</dd>
                </dl>
              </div>

              <div className="space-y-2">
                <p className="text-sm font-medium">Declared permissions</p>
                {approving.permissions.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    This plugin declares no extra permissions.
                  </p>
                ) : (
                  <div className="space-y-2 rounded-lg border border-border/80 p-3">
                    {approving.permissions.map((perm) => {
                      const checkboxId = `perm-${perm.replace(/[^a-z0-9_-]/gi, '-')}`
                      return (
                        <div key={perm} className="flex items-start gap-2.5">
                          <input
                            id={checkboxId}
                            type="checkbox"
                            checked={approvedPermissions[perm] === true}
                            onChange={(event) =>
                              setApprovedPermissions((prev) => ({
                                ...prev,
                                [perm]: event.target.checked,
                              }))
                            }
                            className="mt-0.5 size-4 rounded border-border accent-primary"
                          />
                          <Label
                            htmlFor={checkboxId}
                            className="cursor-pointer font-mono text-xs font-normal leading-5"
                          >
                            {perm}
                          </Label>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/35 bg-amber-500/10 p-3">
                <input
                  id="acknowledge-unsandboxed"
                  type="checkbox"
                  checked={acknowledgedUnsandboxed}
                  onChange={(event) => setAcknowledgedUnsandboxed(event.target.checked)}
                  className="mt-0.5 size-4 rounded border-border accent-amber-600"
                />
                <Label
                  htmlFor="acknowledge-unsandboxed"
                  className="cursor-pointer text-xs font-medium leading-5 text-amber-900 dark:text-amber-200"
                >
                  I understand this plugin runs unsandboxed in-process with the host service&apos;s
                  full permissions and approve installing this signed release.
                </Label>
              </div>

              {dialogError && (
                <p className="text-xs font-medium text-red-600 dark:text-red-400">{dialogError}</p>
              )}
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={closeInstallDialog} disabled={isPending}>
              Cancel
            </Button>
            <Button onClick={handleConfirmInstall} disabled={!canConfirmInstall}>
              Approve &amp; install
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={removing !== null} onOpenChange={(open) => !open && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Uninstall plugin?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes <span className="font-mono font-medium text-foreground">{removing?.id}</span>{' '}
              from the approved marketplace installs and records the removal in the audit log.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleConfirmUninstall}
              disabled={isPending}
              className="bg-red-600 text-white hover:bg-red-700"
            >
              Uninstall
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </TooltipProvider>
  )
}
