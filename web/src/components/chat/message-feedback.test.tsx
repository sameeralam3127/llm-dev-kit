import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ChatMessage } from '@/types/chat'

const mutate = vi.hoisted(() => vi.fn())
vi.mock('@/hooks/use-message-feedback', () => ({
  useMessageFeedback: () => ({ mutate, isPending: false }),
}))

import { MessageFeedback } from './message-feedback'

const answer = (feedback: ChatMessage['feedback'] = null): ChatMessage => ({
  id: 'a1',
  chatId: 'chat-1',
  role: 'assistant',
  content: 'It is allowed [1].',
  position: 1,
  model: 'llama3.1',
  error: null,
  truncated: false,
  sources: [],
  editedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  versions: [],
  feedback,
})

afterEach(() => {
  cleanup()
  mutate.mockClear()
})

describe('MessageFeedback', () => {
  it('shows which rating is set', () => {
    render(<MessageFeedback message={answer({ rating: 'up', comment: null })} />)
    expect(screen.getByRole('button', { name: 'Good response' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'Bad response' }).getAttribute('aria-pressed')).toBe('false')
  })

  it('rates up in one click', () => {
    render(<MessageFeedback message={answer()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Good response' }))
    expect(mutate).toHaveBeenCalledWith({ messageId: 'a1', rating: 'up' })
  })

  it('clicking the pressed rating removes it', () => {
    render(<MessageFeedback message={answer({ rating: 'up', comment: null })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Good response' }))
    expect(mutate).toHaveBeenCalledWith({ messageId: 'a1', rating: null })
  })

  it('asks what went wrong on a thumbs down, and sends the comment', () => {
    render(<MessageFeedback message={answer()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Bad response' }))
    expect(mutate).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('What went wrong? (optional)'), { target: { value: 'Wrong policy' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(mutate).toHaveBeenCalledWith({ messageId: 'a1', rating: 'down', comment: 'Wrong policy' })
    expect(screen.queryByLabelText('What went wrong? (optional)')).toBeNull()
  })

  it('can skip the comment', () => {
    render(<MessageFeedback message={answer()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Bad response' }))
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }))
    expect(mutate).toHaveBeenCalledWith({ messageId: 'a1', rating: 'down' })
  })
})
