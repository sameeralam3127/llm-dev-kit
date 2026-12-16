const CLOUD_PROVIDER_PREFIXES = new Set([
  'openai',
  'anthropic',
  'gemini',
  'groq',
  'openrouter',
  'azure',
  'bedrock',
  'vertex_ai',
  'together_ai',
  'fireworks_ai',
  'cohere',
  'mistral',
])

/**
 * Ollama names the models it runs on ollama.com, not locally, with a `cloud`
 * tag or a `-cloud` suffix (`gpt-oss:120b-cloud`, `minimax-m2:cloud`). Same
 * rule as model-gateway's `is_ollama_cloud`.
 */
export function isOllamaCloud(id: string): boolean {
  const [base = '', tag = ''] = id.trim().toLowerCase().split(':', 2)
  return tag === 'cloud' || tag.endsWith('-cloud') || base.endsWith('-cloud')
}

/** Whether inference stayed on the local network rather than calling a cloud host. */
export function isLocalModel(id: string): boolean {
  const normalized = id.trim().toLowerCase()
  const slash = normalized.indexOf('/')
  if (slash > 0 && CLOUD_PROVIDER_PREFIXES.has(normalized.slice(0, slash))) return false
  return !isOllamaCloud(normalized)
}
