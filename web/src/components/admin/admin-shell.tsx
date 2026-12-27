'use client'

import { ChevronRight, Menu, MessageSquare, Moon, Sun } from 'lucide-react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useTheme } from 'next-themes'
import * as React from 'react'

import { AdminNav, currentAdminItem, currentAdminSection } from '@/components/admin/admin-nav'
import { overallStatus, StatusLabel } from '@/components/admin/status'
import { ApiKeysDialog } from '@/components/settings/api-keys-dialog'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useAdminHealth } from '@/hooks/use-admin'
import { ROUTES } from '@/lib/constants'
import { originOf, switchTheme } from '@/lib/theme-transition'
import { cn } from '@/lib/utils'
import { useUiStore } from '@/stores/ui-store'
import type { ShellUser } from '@/types/user'

const SIDEBAR_STORAGE_KEY = 'llm-dev-kit.admin-sidebar-collapsed'

function HealthPill() {
  const health = useAdminHealth()
  const checks = health.data?.checks ?? []
  const overall = checks.length ? overallStatus(checks.map((c) => c.status)) : null

  if (!overall) {
    return (
      <Link
        href={ROUTES.adminSystem}
        className="hidden items-center gap-1.5 rounded-full border border-border/80 bg-muted/40 px-2.5 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted sm:inline-flex"
      >
        <span className="size-1.5 rounded-full bg-muted-foreground/40" aria-hidden="true" />
        Checking…
      </Link>
    )
  }

  const label =
    overall === 'ok' ? 'All systems healthy' : overall === 'degraded' ? 'Degraded' : 'Unavailable'

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Link href={ROUTES.adminSystem} className="hidden sm:inline-flex">
          <StatusLabel
            status={overall}
            label={label}
            className="cursor-pointer transition-opacity hover:opacity-85"
          />
        </Link>
      </TooltipTrigger>
      <TooltipContent side="bottom">Open system health &amp; diagnostics</TooltipContent>
    </Tooltip>
  )
}

function ThemeToggleButton() {
  const { resolvedTheme, setTheme } = useTheme()
  const [mounted, setMounted] = React.useState(false)
  const buttonRef = React.useRef<HTMLButtonElement>(null)

  React.useEffect(() => setMounted(true), [])
  const isDark = mounted && resolvedTheme === 'dark'

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          ref={buttonRef}
          variant="ghost"
          size="icon-sm"
          onClick={() =>
            switchTheme(isDark ? 'light' : 'dark', setTheme, originOf(buttonRef.current))
          }
          aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
          className="text-muted-foreground hover:text-foreground"
        >
          {isDark ? <Sun className="size-4" /> : <Moon className="size-4" />}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{isDark ? 'Light mode' : 'Dark mode'}</TooltipContent>
    </Tooltip>
  )
}

/**
 * The admin console's frame: a collapsible navigation rail from `lg` up and a
 * drawer below it, paired with a sticky top bar carrying breadcrumbs, live
 * health status, theme toggle, and a quick return to chat.
 */
export function AdminShell({ user, children }: { user: ShellUser; children: React.ReactNode }) {
  const pathname = usePathname()
  const current = currentAdminItem(pathname)
  const section = currentAdminSection(pathname)
  const [navOpen, setNavOpen] = React.useState(false)
  const [collapsed, setCollapsed] = React.useState(false)
  const apiKeysOpen = useUiStore((state) => state.apiKeysOpen)
  const setApiKeysOpen = useUiStore((state) => state.setApiKeysOpen)

  React.useEffect(() => {
    try {
      setCollapsed(window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1')
    } catch {
      /* ignore storage access errors */
    }
  }, [])

  const toggleCollapsed = React.useCallback(() => {
    setCollapsed((prev) => {
      const next = !prev
      try {
        window.localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? '1' : '0')
      } catch {
        /* ignore storage access errors */
      }
      return next
    })
  }, [])

  return (
    <div className="relative isolate flex h-dvh w-full overflow-hidden bg-background">
      <a
        href="#admin-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:text-primary-foreground"
      >
        Skip to content
      </a>

      <aside
        aria-label="Admin navigation"
        className={cn(
          'hidden shrink-0 border-r border-sidebar-border bg-sidebar transition-[width] duration-200 ease-out lg:block',
          collapsed ? 'w-[4rem]' : 'w-64',
        )}
      >
        <AdminNav user={user} collapsed={collapsed} onToggleCollapsed={toggleCollapsed} />
      </aside>

      <Sheet open={navOpen} onOpenChange={setNavOpen}>
        <SheetContent side="left" className="w-72 border-r border-sidebar-border bg-sidebar p-0 lg:hidden">
          <SheetTitle className="sr-only">Admin navigation</SheetTitle>
          <AdminNav user={user} onNavigate={() => setNavOpen(false)} />
        </SheetContent>
      </Sheet>

      <div className="flex min-w-0 flex-1 flex-col bg-background">
        <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center gap-3 border-b border-border/70 bg-background/90 px-4 backdrop-blur-md sm:px-6">
          <Button
            variant="ghost"
            size="icon-sm"
            className="lg:hidden"
            onClick={() => setNavOpen(true)}
            aria-label="Open admin navigation"
          >
            <Menu className="size-4" />
          </Button>

          <nav aria-label="Breadcrumb" className="min-w-0 flex-1">
            <ol className="flex items-center gap-1.5 text-sm">
              <li className="text-muted-foreground">
                <Link href={ROUTES.admin} className="transition-colors hover:text-foreground">
                  Admin
                </Link>
              </li>
              {current.href !== ROUTES.admin && (
                <>
                  {section !== 'Overview' && section !== current.label && (
                    <>
                      <li aria-hidden="true" className="hidden text-muted-foreground/50 sm:inline">
                        <ChevronRight className="size-3.5" />
                      </li>
                      <li className="hidden truncate text-muted-foreground sm:inline">{section}</li>
                    </>
                  )}
                  <li aria-hidden="true" className="text-muted-foreground/50">
                    <ChevronRight className="size-3.5" />
                  </li>
                  <li aria-current="page" className="truncate font-medium text-foreground">
                    {current.label}
                  </li>
                </>
              )}
            </ol>
          </nav>

          <div className="flex shrink-0 items-center gap-2">
            <HealthPill />
            <ThemeToggleButton />
            <Button
              asChild
              variant="outline"
              size="sm"
              className="gap-1.5 rounded-lg text-xs font-medium"
            >
              <Link href={ROUTES.home}>
                <MessageSquare className="size-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Back to chat</span>
                <span className="sm:hidden">Chat</span>
              </Link>
            </Button>
          </div>
        </header>

        <main id="admin-content" className="scrollbar-thin relative flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[84rem] px-4 py-6 sm:px-6 lg:px-8 lg:py-7">
            {children}
          </div>
        </main>
      </div>

      <ApiKeysDialog open={apiKeysOpen} onOpenChange={setApiKeysOpen} />
    </div>
  )
}
