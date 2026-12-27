'use client'

import { useQueryClient } from '@tanstack/react-query'
import * as React from 'react'

import { useBranding } from '@/components/brand/branding-provider'
import { ChatHeader } from '@/components/chat/chat-header'
import { Composer } from '@/components/chat/composer'
import { MessageList } from '@/components/chat/message-list'
import { PENDING_PROMPT_KEY } from '@/components/chat/new-chat-launcher'
import { PromptSuggestions } from '@/components/chat/prompt-suggestions'
import { MessageListSkeleton } from '@/components/skeletons/message-skeleton'
import { api, queryKeys } from '@/lib/api-client'
import { useChatStream } from '@/hooks/use-chat-stream'
import { useUpdateChat } from '@/hooks/use-chats'
import type { ChatDetail } from '@/types/chat'

interface ChatViewProps {
  chat: ChatDetail
  user: { name: string | null; image: string | null; email: string | null }
}

export function ChatView({ chat, user }: ChatViewProps) {
  const { appName } = useBranding()
  const queryClient = useQueryClient()
  // `mutate` is stable across renders; the mutation object is not.
  const { mutate: updateChat } = useUpdateChat()

  const [model, setModel] = React.useState(chat.model)
  const [systemPrompt, setSystemPrompt] = React.useState<string | null>(chat.systemPrompt)
  // Read by the callbacks below so they can stay stable while the model changes.
  const modelRef = React.useRef(model)
  modelRef.current = model

  const {
    chat: live,
    messages,
    status,
    isLoading,
    send,
    regenerate,
    editMessage,
    stop,
    isBusy,
  } = useChatStream({ chatId: chat.id, initialData: chat })

  // The server titles a chat after its first answer; the prop is the title it
  // had when the page rendered.
  const title = live?.title ?? chat.title
  const headerChat = live ?? chat

  React.useEffect(() => {
    document.title = `${title} · ${appName}`
  }, [title, appName])

  // Server data is authoritative after a navigation between chats.
  React.useEffect(() => {
    setModel(chat.model)
  }, [chat.id, chat.model])

  React.useEffect(() => {
    setSystemPrompt(chat.systemPrompt)
  }, [chat.id, chat.systemPrompt])

  // A prompt typed on the landing screen before this chat existed. It is sent
  // on the next tick and cleared only then: React may mount, unmount and
  // remount this view straight away (Strict Mode does in development), and the
  // unmount aborts any request already in flight. Sending inside the effect
  // lost the prompt that way; a cancelled timer loses nothing.
  const sendRef = React.useRef(send)
  sendRef.current = send

  React.useEffect(() => {
    if (chat.messages.length > 0) return

    let pending: string | null = null
    try {
      pending = sessionStorage.getItem(PENDING_PROMPT_KEY)
    } catch {
      return
    }
    if (!pending?.trim()) return

    const prompt = pending
    const timer = window.setTimeout(() => {
      try {
        sessionStorage.removeItem(PENDING_PROMPT_KEY)
      } catch {
        /* storage went away; the prompt is still sent once */
      }
      sendRef.current(prompt, chat.model)
    }, 0)
    return () => window.clearTimeout(timer)
  }, [chat.id, chat.messages.length, chat.model])

  // Every callback below is referentially stable. ChatView re-renders once per
  // animation frame while an answer streams; stable props are what let the
  // memoised header, composer and finished messages skip those renders.
  const handleModelChange = React.useCallback(
    (next: string) => {
      setModel(next)
      // Persist the choice so returning to this chat keeps it, rather than
      // silently reverting to whatever it was created with.
      updateChat({ chatId: chat.id, input: { model: next } })
    },
    [chat.id, updateChat],
  )

  const handleSystemPromptChange = React.useCallback(
    (next: string | null) => {
      setSystemPrompt(next)
      updateChat({ chatId: chat.id, input: { systemPrompt: next } })
    },
    [chat.id, updateChat],
  )

  const handleSend = React.useCallback(
    (content: string) => send(content, modelRef.current),
    [send],
  )

  const handleEdit = React.useCallback(
    (messageId: string, content: string) => editMessage(messageId, content, modelRef.current),
    [editMessage],
  )

  const handleRegenerate = React.useCallback(
    (messageId: string) => regenerate(messageId, modelRef.current),
    [regenerate],
  )

  const handleDelete = React.useCallback(
    (messageId: string) => {
      void (async () => {
        await api.chats.removeMessage(chat.id, messageId)
        await queryClient.invalidateQueries({ queryKey: queryKeys.chat(chat.id) })
      })()
    },
    [chat.id, queryClient],
  )

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <ChatHeader chat={headerChat} />

      {isLoading ? (
        <div className="flex-1 overflow-y-auto">
          <MessageListSkeleton />
        </div>
      ) : (
        <MessageList
          messages={messages}
          isStreaming={status === 'streaming' || status === 'submitting'}
          isBusy={isBusy}
          user={user}
          onEdit={handleEdit}
          onRegenerate={handleRegenerate}
          onDelete={handleDelete}
          emptyState={<PromptSuggestions onSelect={handleSend} disabled={isBusy} />}
        />
      )}

      <Composer
        onSend={handleSend}
        onStop={stop}
        isBusy={isBusy}
        autoFocus
        model={model}
        onModelChange={handleModelChange}
        systemPrompt={systemPrompt}
        onSystemPromptChange={handleSystemPromptChange}
      />
    </div>
  )
}
