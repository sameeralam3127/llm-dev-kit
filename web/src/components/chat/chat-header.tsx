'use client'

import {
  Check,
  Copy,
  Download,
  Menu,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Share2,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import { useRouter } from 'next/navigation'
import * as React from 'react'

import { ServiceStatusNotice } from '@/components/chat/service-status'
import { ShareDialog } from '@/components/chat/share-dialog'
import { WorkspacePicker } from '@/components/chat/workspace-picker'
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { useCopy } from '@/hooks/use-copy'
import { useDeleteChat, useUpdateChat } from '@/hooks/use-chats'
import { ROUTES } from '@/lib/constants'
import { useBranding } from '@/components/brand/branding-provider'
import { useUiStore } from '@/stores/ui-store'
import type { ChatDetail } from '@/types/chat'

interface ChatHeaderProps {
  chat: ChatDetail
  isBusy?: boolean
}

/** Memoised: its props stay stable while a response streams. */
export const ChatHeader = React.memo(function ChatHeader({
  chat,
  isBusy = false,
}: ChatHeaderProps) {
  const { assistantName } = useBranding()
  const router = useRouter()
  const { copy } = useCopy()
  const updateChat = useUpdateChat()
  const deleteChat = useDeleteChat()
  const setMobileSidebarOpen = useUiStore((state) => state.setMobileSidebarOpen)

  const formatMarkdown = () => {
    const header = `# ${chat.title}\n\n`
    const body = chat.messages
      .map((message) => {
        const speaker = message.role === 'user' ? 'User' : `${assistantName}${message.model ? ` (${message.model})` : ''}`
        return `## ${speaker}\n\n${message.content}`
      })
      .join('\n\n---\n\n')
    return header + body + '\n'
  }

  const exportMarkdown = () => {
    const markdown = formatMarkdown()
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const slug = chat.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60)
    const link = document.createElement('a')
    link.href = url
    link.download = `${slug || 'chat'}.md`
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  }

  const [isRenaming, setIsRenaming] = React.useState(false)
  const [draftTitle, setDraftTitle] = React.useState(chat.title)
  const [shareOpen, setShareOpen] = React.useState(false)
  const [confirmDelete, setConfirmDelete] = React.useState(false)

  React.useEffect(() => {
    setDraftTitle(chat.title)
  }, [chat.title])

  const commitRename = () => {
    const title = draftTitle.trim()
    setIsRenaming(false)

    if (!title || title === chat.title) {
      setDraftTitle(chat.title)
      return
    }
    updateChat.mutate({ chatId: chat.id, input: { title } })
  }

  return (
    <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center gap-2 border-b border-border/70 bg-background/80 px-3 backdrop-blur-md sm:px-4">
      <Button
        variant="ghost"
        size="icon"
        className="lg:hidden"
        onClick={() => setMobileSidebarOpen(true)}
      >
        <Menu />
        <span className="sr-only">Open chat list</span>
      </Button>

      {isRenaming ? (
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <Input
            autoFocus
            value={draftTitle}
            onChange={(event) => setDraftTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') commitRename()
              if (event.key === 'Escape') {
                setDraftTitle(chat.title)
                setIsRenaming(false)
              }
            }}
            onBlur={commitRename}
            aria-label="Chat title"
            className="h-8 max-w-md"
          />
          <Button variant="ghost" size="icon-sm" onClick={commitRename}>
            <Check />
            <span className="sr-only">Save title</span>
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => {
              setDraftTitle(chat.title)
              setIsRenaming(false)
            }}
          >
            <X />
            <span className="sr-only">Cancel rename</span>
          </Button>
        </div>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <button
            type="button"
            onClick={() => setIsRenaming(true)}
            title="Click to rename chat"
            className="group/title flex min-w-0 items-center gap-1.5 rounded-lg px-1.5 py-1 text-left transition-colors hover:bg-accent/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <h1 className="min-w-0 truncate text-sm font-semibold tracking-tight">
              {chat.title}
            </h1>
            <Pencil
              className="size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/title:opacity-70 group-focus-visible/title:opacity-70"
              aria-hidden="true"
            />
          </button>
          {chat.messages.length > 0 && (
            <span className="hidden shrink-0 rounded-full border border-border/70 bg-muted/50 px-2 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground md:inline-flex">
              {chat.messages.length} {chat.messages.length === 1 ? 'msg' : 'msgs'}
            </span>
          )}
          {chat.systemPrompt?.trim() && (
            <span
              className="hidden shrink-0 items-center gap-1 rounded-full border border-primary/25 bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary sm:inline-flex"
              title="Custom system instructions are active for this chat"
            >
              <Sparkles className="size-2.5" aria-hidden="true" />
              Instructions
            </span>
          )}
        </div>
      )}

      <div className="flex shrink-0 items-center gap-1">
        <ServiceStatusNotice />
        <WorkspacePicker disabled={isBusy} />

        <Button
          variant="ghost"
          size="icon"
          onClick={() => setShareOpen(true)}
          className="hidden sm:inline-flex"
        >
          <Share2 />
          <span className="sr-only">Share chat</span>
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon">
              <MoreHorizontal />
              <span className="sr-only">Chat options</span>
            </Button>
          </DropdownMenuTrigger>

          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem onSelect={() => setIsRenaming(true)}>
              <Pencil />
              Rename
            </DropdownMenuItem>

            <DropdownMenuItem
              onSelect={() =>
                updateChat.mutate({
                  chatId: chat.id,
                  input: { pinned: !chat.pinned },
                })
              }
            >
              {chat.pinned ? <PinOff /> : <Pin />}
              {chat.pinned ? 'Unpin' : 'Pin to top'}
            </DropdownMenuItem>

            <DropdownMenuItem onSelect={() => setShareOpen(true)}>
              <Share2 />
              Share…
            </DropdownMenuItem>

            <DropdownMenuItem
              disabled={chat.messages.length === 0}
              onSelect={() => void copy(formatMarkdown(), 'Conversation copied as Markdown')}
            >
              <Copy />
              Copy as Markdown
            </DropdownMenuItem>

            <DropdownMenuItem
              disabled={chat.messages.length === 0}
              onSelect={exportMarkdown}
            >
              <Download />
              Export Markdown
            </DropdownMenuItem>

            <DropdownMenuSeparator />

            <DropdownMenuItem
              variant="destructive"
              onSelect={() => setConfirmDelete(true)}
            >
              <Trash2 />
              Delete chat
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <ShareDialog
        chatId={chat.id}
        chatTitle={chat.title}
        shareId={chat.shareId}
        open={shareOpen}
        onOpenChange={setShareOpen}
      />

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{chat.title}”?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the conversation and all of its messages. It cannot be
              undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                deleteChat.mutate(chat.id, {
                  onSuccess: () => router.push(ROUTES.home),
                })
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </header>
  )
})
