/**
 * Prefixes that always identify a remote cloud provider (`openai/gpt-4o`, etc.),
 * whether or not the provider is loaded in the backend.
 */
export const CLOUD_PROVIDERS = new Set([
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
 * tag or a `-cloud` suffix (`gpt-oss:120b-cloud`, `minimax-m2:cloud`). Uses
 * `lastIndexOf(':')` so multi-colon names like `foo:bar:cloud` or
 * `registry:5000/model:cloud` keep their tag intact.
 */
export function isOllamaCloud(id: string): boolean {
  const normalized = id.trim().toLowerCase()
  const colon = normalized.lastIndexOf(':')
  const base = colon >= 0 ? normalized.slice(0, colon) : normalized
  const tag = colon >= 0 ? normalized.slice(colon + 1) : ''
  return tag === 'cloud' || tag.endsWith('-cloud') || base.endsWith('-cloud')
}

/** Whether inference stayed on the local network rather than calling a cloud host. */
export function isLocalModel(id: string): boolean {
  const normalized = id.trim().toLowerCase()
  const slash = normalized.indexOf('/')
  if (slash > 0 && CLOUD_PROVIDERS.has(normalized.slice(0, slash))) return false
  return !isOllamaCloud(normalized)
}
