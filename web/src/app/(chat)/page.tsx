import { Menu } from 'lucide-react'

import { BrandMark } from '@/components/brand/brand-mark'
import { NewChatLauncher } from '@/components/chat/new-chat-launcher'
import { MobileSidebarTrigger } from '@/components/layout/mobile-sidebar-trigger'
import { getEnv } from '@/lib/env'
import { getBranding } from '@/server/branding'

export const dynamic = 'force-dynamic'

export default async function ChatHomePage() {
  const { appName } = await getBranding()
  return (
    <div className="flex h-full flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border/70 bg-background/80 px-3 backdrop-blur-md lg:hidden">
        <MobileSidebarTrigger>
          <Menu />
          <span className="sr-only">Open chat list</span>
        </MobileSidebarTrigger>
        <BrandMark size="sm" />
        <span className="text-sm font-semibold tracking-tight">
          {appName}
        </span>
      </header>

      <NewChatLauncher defaultModel={getEnv().DEFAULT_MODEL} />
    </div>
  )
}
