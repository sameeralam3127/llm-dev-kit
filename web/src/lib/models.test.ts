import { describe, expect, it } from 'vitest'

import { CLOUD_PROVIDERS, isLocalModel, isOllamaCloud } from '@/lib/models'

describe('isOllamaCloud', () => {
  it('spots the models Ollama runs on ollama.com', () => {
    for (const id of [
      'gpt-oss:120b-cloud',
      'minimax-m2:cloud',
      'gemma4:31b-cloud',
      'kimi-k2-cloud',
      'foo-cloud:latest',
    ]) {
      expect(isOllamaCloud(id), id).toBe(true)
    }
  })

  it('handles multi-colon names without dropping the tag', () => {
    for (const id of [
      'foo:bar:cloud',
      'foo:bar:120b-cloud',
      'registry:5000/model:cloud',
      'registry:5000/model-cloud:latest',
    ]) {
      expect(isOllamaCloud(id), id).toBe(true)
    }
  })

  it('normalizes uppercase and surrounding whitespace', () => {
    for (const id of ['  GPT-OSS:120B-CLOUD  ', '\tFOO:BAR:CLOUD\n', 'KIMI-K2-CLOUD ']) {
      expect(isOllamaCloud(id), id).toBe(true)
    }
  })

  it('leaves local models alone, including look-alikes', () => {
    for (const id of [
      'llama3.1:8b',
      'nomic-embed-text:latest',
      'cloudy-llama',
      'llama:cloudless',
      'registry:5000/llama3.1:8b',
      'foo:bar:latest',
    ]) {
      expect(isOllamaCloud(id), id).toBe(false)
    }
  })
})

describe('isLocalModel', () => {
  it('treats known cloud provider prefixes as remote regardless of casing or whitespace', () => {
    for (const provider of CLOUD_PROVIDERS) {
      expect(isLocalModel(`${provider}/some-model`), provider).toBe(false)
      expect(isLocalModel(`  ${provider.toUpperCase()}/Some-Model `), provider).toBe(false)
    }
  })

  it('treats Ollama cloud models as remote, including multi-colon names', () => {
    for (const id of ['gpt-oss:120b-cloud', 'foo:bar:cloud', '  MINIMAX-M2:CLOUD ']) {
      expect(isLocalModel(id), id).toBe(false)
    }
  })

  it('treats local Ollama models and unknown slash prefixes as local', () => {
    for (const id of [
      'llama3.1:8b',
      'nomic-embed-text:latest',
      'registry:5000/llama3.1:8b',
      'local/my-model:latest',
    ]) {
      expect(isLocalModel(id), id).toBe(true)
    }
  })
})
