import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ObsUsage } from '@/types/observability'

const state = vi.hoisted(() => ({ usage: undefined as ObsUsage | undefined }))
vi.mock('@/hooks/use-admin', () => ({
  useObsUsage: () => ({ data: state.usage, isError: false }),
  useIngestionJobs: () => ({ data: [], isError: false }),
}))

import { UsagePanel } from './usage-panel'

const usage = (over: Partial<ObsUsage> = {}): ObsUsage => ({
  range: '7d',
  answers: 3,
  capped: false,
  tokens: { prompt: 0, completion: 0, reported: 0 },
  latency: { p50: 400, p95: 900 },
  firstToken: { p95: 200 },
  errorRate: 0,
  feedback: { up: 0, down: 0 },
  days: [{ date: '2026-12-07', answers: 3, tokens: 0, p95LatencyMs: 900 }],
  models: [{ model: 'llama3.1', answers: 3, tokens: 0, p95LatencyMs: 900, errorRate: 0, down: 0 }],
  users: [{ userId: 'u1', name: 'Alice', email: 'a@example.test', answers: 3, tokens: 0 }],
  ...over,
})

afterEach(cleanup)

describe('UsagePanel tokens', () => {
  it('shows a dash, not zero, when no answer reported tokens', () => {
    state.usage = usage()
    render(<UsagePanel />)
    const tile = screen.getByText('Tokens', { selector: 'dt' }).closest('div')!
    expect(within(tile).getByText('—')).toBeTruthy()
    const modelRow = screen.getByRole('table', { name: 'Usage by model' }).querySelectorAll('tbody td')
    expect(modelRow[2]?.textContent).toBe('—')
    const userRow = screen.getByRole('table', { name: 'Top users by tokens' }).querySelectorAll('tbody td')
    expect(userRow[2]?.textContent).toBe('—')
  })

  it('shows totals when tokens were reported', () => {
    state.usage = usage({ tokens: { prompt: 200, completion: 97, reported: 3 } })
    render(<UsagePanel />)
    expect(within(screen.getByText('Tokens', { selector: 'dt' }).closest('div')!).getByText('297')).toBeTruthy()
  })
})
