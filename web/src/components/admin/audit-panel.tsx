'use client'

import { format } from 'date-fns'
import { ScrollText } from 'lucide-react'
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
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useAuditLog } from '@/hooks/use-admin'
import { AUDIT_ACTION_LABELS, AUDIT_FILTERS, describeAudit } from '@/lib/admin-format'

export function AuditPanel() {
  const [prefix, setPrefix] = React.useState('')
  const log = useAuditLog(prefix)
  const events = log.data?.pages.flatMap((page) => page.events) ?? []

  return (
    <section aria-label="Audit log" className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Select value={prefix || 'all'} onValueChange={(value) => setPrefix(value === 'all' ? '' : value)}>
          <SelectTrigger className="h-9 sm:w-48" aria-label="Filter by kind of action">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {AUDIT_FILTERS.map((filter) => (
              <SelectItem key={filter.prefix || 'all'} value={filter.prefix || 'all'}>
                {filter.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {log.data && (
          <p className="text-xs tabular-nums text-muted-foreground sm:ml-auto">
            {events.length} {events.length === 1 ? 'entry' : 'entries'} shown, newest first
          </p>
        )}
      </div>

      {log.isLoading ? (
        <TableSkeleton rows={6} columns={4} />
      ) : log.isError ? (
        <ErrorBanner
          title="Could not load the audit log"
          message={log.error.message}
          onRetry={() => void log.refetch()}
        />
      ) : (
        <AdminTableShell>
          <table className="w-full text-sm">
            <thead className={TABLE_HEAD_CLASS}>
              <tr>
                <th scope="col" className={TABLE_TH_CLASS}>When</th>
                <th scope="col" className={TABLE_TH_CLASS}>Actor</th>
                <th scope="col" className={TABLE_TH_CLASS}>Action</th>
                <th scope="col" className={TABLE_TH_CLASS}>Details</th>
              </tr>
            </thead>
            <tbody className={TABLE_BODY_CLASS}>
              {events.length === 0 ? (
                <tr>
                  <td colSpan={4}>
                    <EmptyState
                      icon={ScrollText}
                      title="No audit events yet"
                      description="Role changes, key revocations, document uploads, branding edits, and clears are recorded here."
                    />
                  </td>
                </tr>
              ) : (
                events.map((event) => (
                  <tr key={event.id} className={TABLE_TR_CLASS}>
                    <td className={`${TABLE_TD_CLASS} whitespace-nowrap text-xs tabular-nums text-muted-foreground`}>
                      <time dateTime={event.at}>
                        {format(new Date(event.at), 'd MMM yyyy, HH:mm:ss')}
                      </time>
                    </td>
                    <td className={`${TABLE_TD_CLASS} text-foreground`}>
                      {event.actorEmail ?? 'Unknown'}
                    </td>
                    <td className={TABLE_TD_CLASS}>
                      <p className="font-medium text-foreground">
                        {AUDIT_ACTION_LABELS[event.action] ?? event.action}
                      </p>
                      {event.target && (
                        <p className="max-w-[18rem] truncate font-mono text-[11px] text-muted-foreground">
                          {event.target}
                        </p>
                      )}
                    </td>
                    <td className={`${TABLE_TD_CLASS} text-xs text-muted-foreground`}>
                      {describeAudit(event)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </AdminTableShell>
      )}

      {log.hasNextPage && (
        <div className="flex justify-center pt-1">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void log.fetchNextPage()}
            disabled={log.isFetchingNextPage}
          >
            {log.isFetchingNextPage ? 'Loading…' : 'Load older entries'}
          </Button>
        </div>
      )}
    </section>
  )
}
