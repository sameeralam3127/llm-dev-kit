import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ModelInfo } from '@/types/chat'

const modelsState = vi.hoisted(() => ({ data: [] as ModelInfo[], isLoading: false }))

vi.mock('@/hooks/use-models', () => ({
  useModels: () => modelsState,
}))

import { ModelPicker } from './model-picker'

afterEach(() => {
  cleanup()
  modelsState.data = []
  modelsState.isLoading = false
})

describe('ModelPicker', () => {
  it('badges Ollama cloud and cloud provider models while leaving local models plain', () => {
    modelsState.data = [
      { id: 'llama3.1:8b', label: 'llama3.1:8b', provider: 'local' },
      { id: 'foo:bar:cloud', label: 'foo:bar:cloud', provider: 'local' },
      { id: 'openai/gpt-4o', label: 'gpt-4o', provider: 'openai' },
    ]

    render(<ModelPicker value="llama3.1:8b" onChange={vi.fn()} />)
    const trigger = screen.getByRole('combobox', { name: 'Model' })
    expect(trigger.textContent).not.toContain('Cloud')

    fireEvent.keyDown(trigger, { key: 'Enter' })

    const localOption = screen.getByRole('option', { name: 'llama3.1:8b' })
    expect(localOption.textContent).not.toContain('Cloud')

    const ollamaCloudOption = screen.getByRole('option', { name: /foo:bar:cloud/ })
    expect(ollamaCloudOption.textContent).toContain('Cloud')

    const openaiOption = screen.getByRole('option', { name: /gpt-4o/ })
    expect(openaiOption.textContent).toContain('Cloud')
  })

  it('shows the Cloud badge on the selected trigger when a remote model is active', () => {
    modelsState.data = [{ id: 'gpt-oss:120b-cloud', label: 'gpt-oss:120b-cloud', provider: 'local' }]

    render(<ModelPicker value="gpt-oss:120b-cloud" onChange={vi.fn()} />)
    const trigger = screen.getByRole('combobox', { name: 'Model' })
    expect(trigger.textContent).toContain('gpt-oss:120b-cloud')
    expect(trigger.textContent).toContain('Cloud')
  })
})
