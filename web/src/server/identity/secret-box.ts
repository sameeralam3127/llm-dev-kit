import 'server-only'

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'

type SecretPurpose = 'identity-signing-key-encryption' | 'sso-provider-secret-encryption'

/** Derive a separate AES-256-GCM key for each kind of stored secret. */
function keyFrom(secret: string, purpose: SecretPurpose): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, 'llm-dev-kit', purpose, 32))
}

export function seal(
  plaintext: string,
  secret: string,
  purpose: SecretPurpose = 'identity-signing-key-encryption',
): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', keyFrom(secret, purpose), iv)
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return [iv, cipher.getAuthTag(), data].map((part) => part.toString('base64url')).join('.')
}

/** Returns null when the ciphertext is malformed or was sealed with another secret. */
export function open(
  sealed: string,
  secret: string,
  purpose: SecretPurpose = 'identity-signing-key-encryption',
): string | null {
  const [iv, tag, data] = sealed.split('.').map((part) => Buffer.from(part, 'base64url'))
  if (!iv || !tag || !data) return null
  try {
    const decipher = createDecipheriv('aes-256-gcm', keyFrom(secret, purpose), iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
  } catch {
    return null
  }
}
