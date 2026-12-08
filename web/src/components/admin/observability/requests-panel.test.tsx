import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { RequestRow } from '@/types/observability'

const hooks = vi.hoisted(() => ({
  filters: [] as unknown[],
  opened: [] as Array<string | null>,
  rows: [] as RequestRow[],
}))

vi.mock('@/hooks/use-admin', () => ({
  useObsRequests: (filter: unknown) => {
    hooks.filters.push(filter)
    return {
      data: { pages: [{ rows: hooks.rows, nextCursor: null }] },
      isLoading: false,
      isError: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: () => undefined,
    }
  },
  useObsRequest: (id: string | null) => {
    hooks.opened.push(id)
    return { data: undefined, isLoading: id !== null, isError: false }
  },
  useObsUsage: () => ({ data: { models: [{ model: 'llama3.1' }] } }),
}))

import { RequestsPanel } from './requests-panel'

const row = (over: Partial<RequestRow> = {}): RequestRow => ({
  id: 'ckanswer000000001',
  createdAt: '2026-12-07T10:00:00.000Z',
  chatId: 'c1',
  user: { id: 'u1', name: 'Alice', email: 'alice@example.test' },
  model: 'llama3.1',
  promptTokens: 1200,
  completionTokens: 80,
  latencyMs: 4200,
  firstTokenMs: 600,
  flags: [],
  rating: null,
  ...over,
})

afterEach(() => {
  cleanup()
  hooks.filters.length = 0
  hooks.opened.length = 0
})

describe('RequestsPanel', () => {
  it('lists one row per answer with flags and missing values as dashes', () => {
    hooks.rows = [
      row(),
      row({ id: 'ckanswer000000002', promptTokens: null, completionTokens: null, flags: ['error', 'slow'], rating: 'down' }),
    ]
    render(<RequestsPanel />)
    const body = screen.getAllByRole('rowgroup')[1]!
    const rows = within(body).getAllByRole('row')
    expect(rows).toHaveLength(2)
    expect(within(rows[0]!).getByText('1,200 / 80')).toBeTruthy()
    expect(within(rows[1]!).getByText('— / —')).toBeTruthy()
    expect(within(rows[1]!).getByText('Error')).toBeTruthy()
    expect(within(rows[1]!).getByText('Slow')).toBeTruthy()
  })

  it('opens the answer behind a row', () => {
    hooks.rows = [row()]
    render(<RequestsPanel />)
    fireEvent.click(screen.getByRole('button', { name: /Open answer from Alice/ }))
    expect(hooks.opened.at(-1)).toBe('ckanswer000000001')
  })

  it('asks for the review queue on the feedback page', () => {
    hooks.rows = []
    render(<RequestsPanel review />)
    expect(hooks.filters.at(-1)).toMatchObject({ range: '7d', review: true })
    expect(screen.getByText('Nothing to review in this period.')).toBeTruthy()
  })
})
