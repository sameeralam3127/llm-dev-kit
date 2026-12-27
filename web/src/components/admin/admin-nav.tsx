'use client'

import {
  Activity,
  ArrowLeft,
  BarChart3,
  FileText,
  KeyRound,
  LayoutDashboard,
  ListTree,
  type LucideIcon,
  Package,
  Palette,
  ScrollText,
  ShieldCheck,
  ThumbsDown,
  Users,
} from 'lucide-react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'

import { BrandMark } from '@/components/brand/brand-mark'
import { useBranding } from '@/components/brand/branding-provider'
import { UserMenu } from '@/components/sidebar/user-menu'
import { ROUTES } from '@/lib/constants'
import { cn } from '@/lib/utils'
import type { ShellUser } from '@/types/user'

interface NavItem {
  href: string
  label: string
  icon: LucideIcon
}

const OVERVIEW: NavItem = { href: ROUTES.admin, label: 'Overview', icon: LayoutDashboard }

export const ADMIN_SECTIONS: { label: string; items: NavItem[] }[] = [
  { label: 'Overview', items: [OVERVIEW] },
  {
    label: 'Manage',
    items: [
      { href: ROUTES.adminUsers, label: 'Users', icon: Users },
      { href: ROUTES.adminApiKeys, label: 'API keys', icon: KeyRound },
      { href: ROUTES.adminDocuments, label: 'Documents', icon: FileText },
    ],
  },
  {
    label: 'Observability',
    items: [
      { href: ROUTES.adminObservability, label: 'Usage', icon: BarChart3 },
      { href: ROUTES.adminObsRequests, label: 'Requests', icon: ListTree },
      { href: ROUTES.adminObsFeedback, label: 'Feedback', icon: ThumbsDown },
    ],
  },
  {
    label: 'System',
    items: [
      { href: ROUTES.adminSso, label: 'Sign-in providers', icon: ShieldCheck },
      { href: ROUTES.adminBranding, label: 'Branding', icon: Palette },
      { href: ROUTES.adminMarketplace, label: 'Marketplace', icon: Package },
      { href: ROUTES.adminAudit, label: 'Audit log', icon: ScrollText },
      { href: ROUTES.adminSystem, label: 'Health & settings', icon: Activity },
    ],
  },
]

const ITEMS = ADMIN_SECTIONS.flatMap((section) => section.items)

const matches = (pathname: string, href: string) =>
  pathname === href || pathname.startsWith(`${href}/`)

/**
 * The item for `pathname`: an exact match for Overview, otherwise the longest
 * matching prefix, so /admin/observability/requests is Requests, not Usage.
 */
export function currentAdminItem(pathname: string): NavItem {
  let best: NavItem | undefined
  for (const item of ITEMS) {
    if (item.href === ROUTES.admin) continue
    if (matches(pathname, item.href) && item.href.length > (best?.href.length ?? 0)) best = item
  }
  return best ?? OVERVIEW
}

interface AdminNavProps {
  user: ShellUser
  /** Closes the mobile drawer after a link is followed. */
  onNavigate?: () => void
}

export function AdminNav({ user, onNavigate }: AdminNavProps) {
  const { appName } = useBranding()
  const current = currentAdminItem(usePathname())

  return (
    <div className="flex h-full flex-col text-sidebar-foreground">
      <div className="flex h-14 shrink-0 items-center gap-2.5 border-b border-sidebar-border px-4">
        <BrandMark size="sm" />
        <div className="min-w-0 leading-tight">
          <p className="truncate text-[0.9375rem] font-semibold tracking-tight">{appName}</p>
          <p className="text-xs text-muted-foreground">Admin console</p>
        </div>
      </div>

      <nav aria-label="Admin" className="scrollbar-thin flex-1 space-y-6 overflow-y-auto px-3 py-4">
        {ADMIN_SECTIONS.map((section) => (
          <div key={section.label}>
            <p className="px-2.5 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/80">
              {section.label}
            </p>
            <ul className="space-y-0.5">
              {section.items.map(({ href, label, icon: Icon }) => {
                const active = current.href === href
                return (
                  <li key={href}>
                    <Link
                      href={href}
                      onClick={onNavigate}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'relative flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-sm transition-colors',
                        active
                          ? 'bg-sidebar-accent font-medium text-foreground shadow-sm'
                          : 'text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground',
                      )}
                    >
                      {active && (
                        <span
                          aria-hidden="true"
                          className="absolute inset-y-2 left-0 w-[3px] animate-accent-in rounded-full bg-primary"
                        />
                      )}
                      <Icon className={cn('size-4 shrink-0', active && 'text-primary')} />
                      {label}
                    </Link>
                  </li>
                )
              })}
            </ul>
          </div>
        ))}
      </nav>

      <div className="space-y-2 border-t border-sidebar-border p-3">
        <Link
          href={ROUTES.home}
          onClick={onNavigate}
          className="flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-sm text-muted-foreground transition-colors hover:bg-foreground/[0.04] hover:text-foreground"
        >
          <ArrowLeft className="size-4" />
          Back to chat
        </Link>
        <UserMenu user={user} />
      </div>
    </div>
  )
}
