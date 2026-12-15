import { type BackendOptions, backendOptions, getChatProvider, noteModelHost } from '@/lib/llm'
import { ProviderError, type TokenUsage } from '@/lib/llm/types'
import { isLocalModel } from '@/lib/models'
import { serviceErrorMessage } from '@/lib/service-errors'
import { sendMessageSchema } from '@/lib/validations/chat'
import { db } from '@/lib/db'
import { recordAudit } from '@/server/audit'
import { ApiError, jsonError, parseBody, requireUser, toApiError } from '@/server/http'
import { currentTraceId, observeRoute, recordRateRejection } from '@/server/observability'
import { clientIp, enforceRateLimit } from '@/server/rate-limit'
import {
  finalizeAssistantMessage,
  prepareTurn,
} from '@/server/services/chat-service'
import type { MessageSource, StreamErrorCode, StreamEvent } from '@/types/chat'

export const runtime = 'nodejs'
// Token generation is inherently uncacheable and must not be pre-rendered.
export const dynamic = 'force-dynamic'

const encoder = new TextEncoder()

function frame(event: StreamEvent): Uint8Array {
  return encoder.encode(`data: ${JSON.stringify(event)}\n\n`)
}

export function POST(request: Request) {
  return observeRoute(request, '/api/chat', 'POST', (finishStream) => streamChat(request, finishStream), true)
}

async function streamChat(
  request: Request,
  finishStream: (outcome: 'success' | 'error' | 'cancelled' | 'timeout') => void,
) {
  // Everything before the stream opens can still fail as a normal JSON error.
  let user: Awaited<ReturnType<typeof requireUser>>
  let prepared: Awaited<ReturnType<typeof prepareTurn>>
  let backend: BackendOptions
  try {
    user = await requireUser()

    const limit = await enforceRateLimit('chat', [`user:${user.id}`, `ip:${clientIp(request)}`])
    if (!limit.ok) {
      recordRateRejection('chat')
      return jsonError(new ApiError(
        'rate_limited',
        `Slow down a moment — try again in ${limit.retryAfterSeconds}s.`,
      ), { 'Retry-After': String(limit.retryAfterSeconds) })
    }

    const input = await parseBody(request, sendMessageSchema)
    // Before the turn is written: if the backend cannot be reached to set up
    // the user's workspace, nothing half-done is left in the chat.
    backend = await backendOptions(user.id)
    prepared = await prepareTurn(user.id, input)
  } catch (error) {
    return jsonError(toApiError(error))
  }

  const provider = getChatProvider()
  if (process.env.DEBUG_LOG_PROMPTS?.toLowerCase() === 'true') {
    console.debug(
      JSON.stringify({
        event: 'chat.prompt',
        model: prepared.model,
        messages: prepared.providerMessages,
      }),
    )
  }
  const upstream = new AbortController()

  // The browser aborts this request when the user hits Stop or navigates away;
  // propagate that to the model host instead of generating tokens nobody wants.
  const abort = () => upstream.abort()
  request.signal.addEventListener('abort', abort, { once: true })
  if (request.signal.aborted) abort()

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let accumulated = ''
      let closed = false

      const safeEnqueue = (event: StreamEvent) => {
        if (closed) return
        try {
          controller.enqueue(frame(event))
        } catch {
          // The client is gone. Stop writing, but let the loop unwind so the
          // partial answer below still gets persisted.
          closed = true
        }
      }

      safeEnqueue({
        type: 'meta',
        chatId: prepared.chatId,
        title: prepared.title,
        userMessageId: prepared.userMessage.id,
        assistantMessageId: prepared.assistantMessageId,
      })

      let failure: StreamErrorCode | null = null
      let sources: MessageSource[] = []
      let usage: TokenUsage | null = null
      let firstTokenAt: number | null = null
      const startedAt = performance.now()

      try {
        for await (const delta of provider.streamCompletion({
          model: prepared.model,
          messages: prepared.providerMessages,
          signal: upstream.signal,
          onSources: (received) => {
            sources = received
            safeEnqueue({ type: 'sources', sources: received })
          },
          onUsage: (received) => {
            usage = received
          },
          ...backend,
        })) {
          if (firstTokenAt === null && delta.length > 0) firstTokenAt = performance.now()
          accumulated += delta
          safeEnqueue({ type: 'delta', text: delta })
        }
      } catch (error) {
        if (!request.signal.aborted) {
          failure = error instanceof ProviderError ? error.code : 'upstream_error'
        }
      }

      const endedAt = performance.now()
      const reported = usage as TokenUsage | null
      const cancelled = request.signal.aborted || upstream.signal.aborted
      const truncated = cancelled || Boolean(failure)

      if (!failure && !cancelled) noteModelHost(true)
      else if (failure === 'upstream_unavailable' || failure === 'timeout') noteModelHost(false)

      let persistenceFailed = false
      try {
        await finalizeAssistantMessage({
          messageId: prepared.assistantMessageId,
          chatId: prepared.chatId,
          content: accumulated,
          model: prepared.model,
          truncated,
          sources,
          // A stopped generation is a user decision, not an error to flag.
          errorCode: cancelled ? null : failure,
          metrics: {
            promptTokens: reported?.promptTokens ?? null,
            completionTokens: reported?.completionTokens ?? null,
            latencyMs: Math.round(endedAt - startedAt),
            firstTokenMs: firstTokenAt === null ? null : Math.round(firstTokenAt - startedAt),
          },
        })
        const auditModel = (db as { auditEvent?: { create?: unknown } })?.auditEvent
        if (auditModel && typeof auditModel.create === 'function') {
          await recordAudit(
            { id: user.id, email: user.email ?? user.id },
            {
              action: 'chat.completed',
              target: `chat:${prepared.chatId}`,
              detail: {
                model: prepared.model,
                documents: [...new Set(sources.map((s) => s.title).filter(Boolean))],
                stayedLocal: isLocalModel(prepared.model),
              },
            },
          )
        }
      } catch {
        persistenceFailed = true
        const traceId = currentTraceId()
        if (traceId) {
          console.error(JSON.stringify({ event: 'chat.persistence_failed', trace_id: traceId }))
        } else {
          console.error('[chat] failed to persist assistant message')
        }
      }

      if (failure && !cancelled) {
        safeEnqueue({ type: 'error', message: serviceErrorMessage(failure), code: failure })
      } else {
        safeEnqueue({ type: 'done', content: accumulated, truncated })
      }

      closed = true
      try {
        controller.close()
      } catch {
        /* already closed by the client disconnecting */
      } finally {
        request.signal.removeEventListener('abort', abort)
        finishStream(
          persistenceFailed ? 'error' : cancelled ? 'cancelled' : failure === 'timeout' ? 'timeout' : failure ? 'error' : 'success',
        )
      }
    },

    cancel() {
      upstream.abort()
    },
  })

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      // Nginx buffers proxied responses by default, which would defeat streaming
      // entirely when this sits behind the gateway.
      'X-Accel-Buffering': 'no',
    },
  })
}
