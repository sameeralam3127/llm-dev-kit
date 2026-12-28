'use client'

import { format, formatDistanceToNow } from 'date-fns'
import { KeyRound, Search } from 'lucide-react'
import * as React from 'react'

import {
  AdminTableShell,
  EmptyState,
  ErrorBanner,
  TABLE_BODY_CLASS,
  TABLE_HEAD_CLASS,
  TABLE_TD_CLASS,
  TABLE_TH_CLASS,
  TABLE_TR_CLASS,
  TableSkeleton,
} from '@/components/admin/admin-primitives'
import { StatusLabel } from '@/components/admin/status'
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
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useAdminApiKeys, useRevokeAnyApiKey } from '@/hooks/use-admin'
import type { AdminApiKey } from '@/types/admin'

type StateFilter = 'active' | 'revoked' | 'all'

export function AdminApiKeysPanel() {
  const keys = useAdminApiKeys()
  const revoke = useRevokeAnyApiKey()
  const [query, setQuery] = React.useState('')
  const [state, setState] = React.useState<StateFilter>('active')
  const [confirming, setConfirming] = React.useState<AdminApiKey | null>(null)

  const needle = query.trim().toLowerCase()
  const all = keys.data ?? []
  const shown = all.filter(
    (key) =>
      (state === 'all' || (state === 'active') === (key.revokedAt === null)) &&
      (!needle ||
        key.name.toLowerCase().includes(needle) ||
        key.prefix.toLowerCase().includes(needle) ||
        key.owner.email.toLowerCase().includes(needle) ||
        (key.owner.name ?? '').toLowerCase().includes(needle)),
  )

  return (
    <section aria-label="API keys" className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative sm:w-80">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search by key, prefix, or owner…"
            aria-label="Search API keys"
            className="h-9 pl-9 text-sm"
          />
        </div>
        <Select value={state} onValueChange={(value) => setState(value as StateFilter)}>
          <SelectTrigger className="h-9 sm:w-36" aria-label="Filter by state">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="active">Active</SelectItem>
            <SelectItem value="revoked">Revoked</SelectItem>
            <SelectItem value="all">All keys</SelectItem>
          </SelectContent>
        </Select>
        {keys.data && (
          <p className="text-xs tabular-nums text-muted-foreground sm:ml-auto">
            {all.filter((key) => !key.revokedAt).length} active of {all.length}
          </p>
        )}
      </div>

      {keys.isLoading ? (
        <TableSkeleton rows={5} columns={6} />
      ) : keys.isError ? (
        <ErrorBanner
          title="Could not load API keys"
          message={keys.error.message}
          onRetry={() => void keys.refetch()}
        />
      ) : (
        <AdminTableShell>
          <table className="w-full text-sm">
            <thead className={TABLE_HEAD_CLASS}>
              <tr>
                <th scope="col" className={TABLE_TH_CLASS}>Key</th>
                <th scope="col" className={TABLE_TH_CLASS}>Owner</th>
                <th scope="col" className={TABLE_TH_CLASS}>Created</th>
                <th scope="col" className={TABLE_TH_CLASS}>Last used</th>
                <th scope="col" className={TABLE_TH_CLASS}>Status</th>
                <th scope="col" className={TABLE_TH_CLASS}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className={TABLE_BODY_CLASS}>
              {shown.length === 0 ? (
                <tr>
                  <td colSpan={6}>
                    <EmptyState
                      icon={KeyRound}
                      title={all.length === 0 ? 'No API keys yet' : 'No keys match'}
                      description={
                        all.length === 0
                          ? 'Users can generate personal API keys from the account menu.'
                          : 'Try adjusting your search query or state filter.'
                      }
                    />
                  </td>
                </tr>
              ) : (
                shown.map((key) => (
                  <tr key={key.id} className={TABLE_TR_CLASS}>
                    <td className={TABLE_TD_CLASS}>
                      <p className="font-medium text-foreground">{key.name}</p>
                      <p className="font-mono text-xs text-muted-foreground">{key.prefix}…</p>
                    </td>
                    <td className={TABLE_TD_CLASS}>
                      <p className="text-foreground">{key.owner.name ?? key.owner.email}</p>
                      {key.owner.name && (
                        <p className="text-xs text-muted-foreground">{key.owner.email}</p>
                      )}
                    </td>
                    <td className={`${TABLE_TD_CLASS} whitespace-nowrap text-xs tabular-nums text-muted-foreground`}>
                      {format(new Date(key.createdAt), 'd MMM yyyy')}
                    </td>
                    <td className={`${TABLE_TD_CLASS} whitespace-nowrap text-xs text-muted-foreground`}>
                      {key.lastUsedAt
                        ? formatDistanceToNow(new Date(key.lastUsedAt), { addSuffix: true })
                        : 'Never'}
                    </td>
                    <td className={TABLE_TD_CLASS}>
                      {key.revokedAt ? (
                        <StatusLabel
                          status="off"
                          label={`Revoked ${format(new Date(key.revokedAt), 'd MMM')}`}
                        />
                      ) : (
                        <StatusLabel status="ok" label="Active" />
                      )}
                    </td>
                    <td className={`${TABLE_TD_CLASS} text-right`}>
                      {!key.revokedAt && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-8 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                          onClick={() => setConfirming(key)}
                        >
                          Revoke
                        </Button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </AdminTableShell>
      )}

      <AlertDialog open={confirming !== null} onOpenChange={(open) => !open && setConfirming(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke “{confirming?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              Anything using this key for {confirming?.owner.name ?? confirming?.owner.email} stops
              working within a minute. This cannot be undone; they can create a new key.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => confirming && revoke.mutate({ id: confirming.id, name: confirming.name })}
            >
              Revoke key
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
