'use client'

import { format } from 'date-fns'
import { Search, Users } from 'lucide-react'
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
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useAdminUsers, useSetRole } from '@/hooks/use-admin'
import { ROLES, type Role, SCOPES_BY_ROLE } from '@/lib/roles'
import type { AdminUser } from '@/types/admin'

const SIGN_IN_LABEL: Record<string, string> = {
  password: 'Password',
  github: 'GitHub',
  google: 'Google',
  keycloak: 'Internal SSO',
  oidc: 'Internal SSO',
}

export function UsersPanel({ currentUserId }: { currentUserId: string }) {
  const users = useAdminUsers()
  const setRole = useSetRole()
  const [demotingSelf, setDemotingSelf] = React.useState<Role | null>(null)

  const change = (user: AdminUser, role: Role) => {
    if (role === user.role) return
    if (user.id === currentUserId && role !== 'admin') {
      setDemotingSelf(role)
      return
    }
    setRole.mutate({ userId: user.id, role })
  }

  const [query, setQuery] = React.useState('')
  const [roleFilter, setRoleFilter] = React.useState<Role | 'all'>('all')
  const needle = query.trim().toLowerCase()
  const shown = (users.data ?? []).filter(
    (user) =>
      (roleFilter === 'all' || user.role === roleFilter) &&
      (!needle ||
        user.email.toLowerCase().includes(needle) ||
        (user.name ?? '').toLowerCase().includes(needle)),
  )

  return (
    <section aria-label="Users" className="space-y-4">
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
            placeholder="Search by name or email…"
            aria-label="Search users"
            className="h-9 pl-9 text-sm"
          />
        </div>
        <Select value={roleFilter} onValueChange={(value) => setRoleFilter(value as Role | 'all')}>
          <SelectTrigger className="h-9 sm:w-36" aria-label="Filter by role">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All roles</SelectItem>
            {ROLES.map((role) => (
              <SelectItem key={role} value={role} className="capitalize">
                {role}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {users.data && (
          <p className="text-xs tabular-nums text-muted-foreground sm:ml-auto">
            {shown.length === users.data.length
              ? `${users.data.length} user${users.data.length === 1 ? '' : 's'}`
              : `${shown.length} of ${users.data.length} users`}
          </p>
        )}
      </div>

      {users.isLoading ? (
        <TableSkeleton rows={5} columns={6} />
      ) : users.isError ? (
        <ErrorBanner
          title="Could not load users"
          message={users.error.message}
          onRetry={() => void users.refetch()}
        />
      ) : (
        <AdminTableShell>
          <table className="w-full text-sm">
            <thead className={TABLE_HEAD_CLASS}>
              <tr>
                <th scope="col" className={TABLE_TH_CLASS}>User</th>
                <th scope="col" className={TABLE_TH_CLASS}>Sign-in method</th>
                <th scope="col" className={TABLE_TH_CLASS}>Role</th>
                <th scope="col" className={`${TABLE_TH_CLASS} text-right`}>Chats</th>
                <th scope="col" className={`${TABLE_TH_CLASS} text-right`}>API keys</th>
                <th scope="col" className={TABLE_TH_CLASS}>Joined</th>
              </tr>
            </thead>
            <tbody className={TABLE_BODY_CLASS}>
              {shown.length === 0 ? (
                <tr>
                  <td colSpan={6}>
                    <EmptyState
                      icon={Users}
                      title="No users match"
                      description={
                        needle || roleFilter !== 'all'
                          ? 'Try clearing your search or role filter.'
                          : 'Accounts will appear here once people sign up.'
                      }
                    />
                  </td>
                </tr>
              ) : (
                shown.map((user) => (
                  <tr key={user.id} className={TABLE_TR_CLASS}>
                    <td className={TABLE_TD_CLASS}>
                      <div className="flex items-center gap-1.5">
                        <p className="font-medium text-foreground">{user.name ?? user.email}</p>
                        {user.id === currentUserId && (
                          <Badge variant="outline" className="px-1.5 py-0 text-[10px] font-normal">
                            You
                          </Badge>
                        )}
                      </div>
                      {user.name && (
                        <p className="text-xs text-muted-foreground">{user.email}</p>
                      )}
                    </td>
                    <td className={TABLE_TD_CLASS}>
                      <div className="flex flex-wrap gap-1">
                        {user.signIn.map((method) => (
                          <Badge key={method} variant="secondary" className="text-[11px] font-normal">
                            {SIGN_IN_LABEL[method] ?? method}
                          </Badge>
                        ))}
                      </div>
                    </td>
                    <td className={TABLE_TD_CLASS}>
                      <Select
                        value={user.role}
                        onValueChange={(value) => change(user, value as Role)}
                        disabled={setRole.isPending}
                      >
                        <SelectTrigger
                          className="h-8 w-28 text-xs capitalize"
                          aria-label={`Role of ${user.name ?? user.email}`}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {ROLES.map((role) => (
                            <SelectItem key={role} value={role} className="text-xs capitalize">
                              {role}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </td>
                    <td className={`${TABLE_TD_CLASS} text-right tabular-nums text-foreground`}>
                      {user.chatCount.toLocaleString('en-US')}
                    </td>
                    <td className={`${TABLE_TD_CLASS} text-right tabular-nums text-foreground`}>
                      {user.apiKeyCount.toLocaleString('en-US')}
                    </td>
                    <td className={`${TABLE_TD_CLASS} whitespace-nowrap text-xs tabular-nums text-muted-foreground`}>
                      {format(new Date(user.createdAt), 'd MMM yyyy')}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </AdminTableShell>
      )}

      <AlertDialog open={demotingSelf !== null} onOpenChange={(open) => !open && setDemotingSelf(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Give up your admin role?</AlertDialogTitle>
            <AlertDialogDescription>
              You will become a {demotingSelf} ({SCOPES_BY_ROLE[demotingSelf ?? 'viewer'].join(', ')})
              and lose access to this page. Another admin would have to give it back.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() =>
                demotingSelf &&
                setRole.mutate(
                  { userId: currentUserId, role: demotingSelf },
                  { onSuccess: () => window.location.assign('/') },
                )
              }
            >
              Become {demotingSelf}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
