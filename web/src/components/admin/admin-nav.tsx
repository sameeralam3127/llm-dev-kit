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
  PanelLeftClose,
  PanelLeftOpen,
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
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ROUTES } from '@/lib/constants'
import { cn } from '@/lib/utils'
import type { ShellUser } from '@/types/user'

export interface NavItem {
  href: string
  label: string
  icon: LucideIcon
}

const OVERVIEW: NavItem = { href: ROUTES.admin, label: 'Overview', icon: LayoutDashboard }

export const ADMIN_SECTIONS: { label: string; items: NavItem[] }[] = [
  { label: 'Overview', items: [OVERVIEW] },
  {
    label: 'People & Access',
    items: [
      { href: ROUTES.adminUsers, label: 'Users', icon: Users },
      { href: ROUTES.adminApiKeys, label: 'API keys', icon: KeyRound },
      { href: ROUTES.adminSso, label: 'Sign-in providers', icon: ShieldCheck },
    ],
  },
  {
    label: 'Knowledge & Extensions',
    items: [
      { href: ROUTES.adminDocuments, label: 'Documents', icon: FileText },
      { href: ROUTES.adminMarketplace, label: 'Marketplace', icon: Package },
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
    label: 'Platform',
    items: [
      { href: ROUTES.adminAudit, label: 'Audit log', icon: ScrollText },
      { href: ROUTES.adminBranding, label: 'Branding', icon: Palette },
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

/** The section label that contains `href`, used in top-bar breadcrumbs. */
export function currentAdminSection(pathname: string): string {
  const item = currentAdminItem(pathname)
  for (const section of ADMIN_SECTIONS) {
    if (section.items.some((entry) => entry.href === item.href)) return section.label
  }
  return 'Overview'
}

interface AdminNavProps {
  user: ShellUser
  collapsed?: boolean
  onToggleCollapsed?: () => void
  /** Closes the mobile drawer after a link is followed. */
  onNavigate?: () => void
}

export function AdminNav({
  user,
  collapsed = false,
  onToggleCollapsed,
  onNavigate,
}: AdminNavProps) {
  const { appName } = useBranding()
  const current = currentAdminItem(usePathname())

  return (
    <div className="flex h-full flex-col text-sidebar-foreground">
      <div
        className={cn(
          'flex h-14 shrink-0 items-center border-b border-sidebar-border',
          collapsed ? 'justify-center px-2' : 'justify-between gap-2 px-4',
        )}
      >
        {collapsed ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Link
                href={ROUTES.admin}
                onClick={onNavigate}
                className="flex min-w-0 items-center justify-center gap-2.5"
              >
                <BrandMark size="sm" />
                <span className="sr-only">{appName} — Admin console</span>
              </Link>
            </TooltipTrigger>
            <TooltipContent side="right">{appName} — Admin console</TooltipContent>
          </Tooltip>
        ) : (
          <Link
            href={ROUTES.admin}
            onClick={onNavigate}
            className="flex min-w-0 items-center gap-2.5"
          >
            <BrandMark size="sm" />
            <div className="min-w-0 leading-tight">
              <p className="truncate text-[0.9rem] font-semibold tracking-tight">{appName}</p>
              <p className="text-[11px] font-medium text-muted-foreground">Admin Console</p>
            </div>
          </Link>
        )}

        {!collapsed && onToggleCollapsed && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={onToggleCollapsed}
                aria-label="Collapse sidebar"
                aria-expanded="true"
                className="shrink-0 text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
              >
                <PanelLeftClose className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">Collapse sidebar</TooltipContent>
          </Tooltip>
        )}
      </div>

      <nav
        aria-label="Admin"
        className={cn(
          'scrollbar-thin flex-1 overflow-y-auto py-2.5',
          collapsed ? 'space-y-1.5 px-2' : 'space-y-3 px-2.5',
        )}
      >
        {collapsed && onToggleCollapsed && (
          <div className="flex justify-center pb-1">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={onToggleCollapsed}
                  aria-label="Expand sidebar"
                  aria-expanded="false"
                  className="text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
                >
                  <PanelLeftOpen className="size-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">Expand sidebar</TooltipContent>
            </Tooltip>
          </div>
        )}

        {ADMIN_SECTIONS.map((section, idx) => (
          <div key={section.label}>
            {!collapsed ? (
              <p className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/75">
                {section.label}
              </p>
            ) : (
              idx > 0 && <div className="mx-2 my-1 h-px bg-sidebar-border/80" aria-hidden="true" />
            )}
            <ul className="space-y-0.5">
              {section.items.map(({ href, label, icon: Icon }) => {
                const active = current.href === href
                const linkEl = (
                  <Link
                    href={href}
                    onClick={onNavigate}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'relative flex items-center rounded-lg text-[13px] transition-colors',
                      collapsed ? 'mx-auto size-8 justify-center' : 'gap-2.5 px-2.5 py-1.5',
                      active
                        ? 'bg-sidebar-accent font-medium text-foreground shadow-sm'
                        : 'text-muted-foreground hover:bg-foreground/[0.045] hover:text-foreground',
                    )}
                  >
                    {active && !collapsed && (
                      <span
                        aria-hidden="true"
                        className="absolute inset-y-1.5 left-0 w-[3px] rounded-full bg-primary"
                      />
                    )}
                    <Icon
                      className={cn('size-4 shrink-0', active && 'text-primary')}
                      aria-hidden="true"
                    />
                    {!collapsed ? (
                      <span className="truncate">{label}</span>
                    ) : (
                      <span className="sr-only">{label}</span>
                    )}
                  </Link>
                )

                return (
                  <li key={href}>
                    {collapsed ? (
                      <Tooltip>
                        <TooltipTrigger asChild>{linkEl}</TooltipTrigger>
                        <TooltipContent side="right">{label}</TooltipContent>
                      </Tooltip>
                    ) : (
                      linkEl
                    )}
                  </li>
                )
              })}
            </ul>
          </div>
        ))}
      </nav>

      <div
        className={cn(
          'space-y-1.5 border-t border-sidebar-border',
          collapsed ? 'flex flex-col items-center p-2' : 'p-2.5',
        )}
      >
        {collapsed ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                asChild
                className="text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
              >
                <Link href={ROUTES.home} onClick={onNavigate} aria-label="Back to chat">
                  <ArrowLeft className="size-4" />
                </Link>
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">Back to chat</TooltipContent>
          </Tooltip>
        ) : (
          <Link
            href={ROUTES.home}
            onClick={onNavigate}
            className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] text-muted-foreground transition-colors hover:bg-foreground/[0.045] hover:text-foreground"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            Back to chat
          </Link>
        )}
        <UserMenu user={user} compact={collapsed} />
      </div>
    </div>
  )
}
