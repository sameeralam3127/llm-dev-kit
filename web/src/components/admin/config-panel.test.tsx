import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { AdminConfig } from '@/types/admin'
import type { ModelInfo } from '@/types/chat'

const modelsState = vi.hoisted(() => ({
  data: [] as ModelInfo[],
  isLoading: false,
  isError: false,
  error: null as Error | null,
}))

vi.mock('@/hooks/use-models', () => ({
  useModels: () => modelsState,
}))

import { ConfigPanel, ModelsPanel } from './config-panel'

const baseConfig: AdminConfig = {
  publicUrl: 'http://localhost:3000',
  registrationOpen: true,
  sovereignMode: true,
  defaultModel: 'llama3.1',
  identity: { issuer: 'llm-dev-kit-web', audience: 'llm-dev-kit' },
  services: [{ name: 'core-api', url: 'http://core-api:8030' }],
  rateLimits: [],
  dashboardUrl: null,
  retention: { chatDays: 0, shareLinkDays: 0, apiKeyDays: 0 },
}

afterEach(() => {
  cleanup()
  modelsState.data = []
})

describe('ConfigPanel', () => {
  it('shows sovereign mode as Enabled when on', () => {
    render(<ConfigPanel config={{ ...baseConfig, sovereignMode: true }} />)
    expect(screen.getByText('Sovereign mode')).toBeTruthy()
    expect(screen.getByText('Enabled')).toBeTruthy()
  })

  it('shows sovereign mode as Disabled when off', () => {
    render(<ConfigPanel config={{ ...baseConfig, sovereignMode: false }} />)
    expect(screen.getByText('Sovereign mode')).toBeTruthy()
    expect(screen.getByText('Disabled')).toBeTruthy()
  })
})

describe('ModelsPanel', () => {
  it('explains sovereign mode and that per-request keys are rejected', () => {
    modelsState.data = [{ id: 'openai/gpt-4o', label: 'gpt-4o', provider: 'openai' }]
    render(<ModelsPanel />)
    expect(
      screen.getByText(
        'Blocked while sovereign mode is on. When SOVEREIGN_MODE=false, only server-side keys in .env are used; per-request keys are not accepted by model-gateway.',
      ),
    ).toBeTruthy()
  })
})
