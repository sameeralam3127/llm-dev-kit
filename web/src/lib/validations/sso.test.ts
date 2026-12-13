import { describe, expect, it } from 'vitest'

import { updateSsoProviderSchema } from './sso'

const save = (issuer: string, field: 'issuer' | 'internalIssuer' = 'issuer') =>
  updateSsoProviderSchema.safeParse({ id: 'oidc', enabled: false, [field]: issuer })

describe('SSO issuer URLs', () => {
  it('accept HTTPS anywhere', () => {
    expect(save('https://login.example.com/realms/acme').success).toBe(true)
    expect(save('https://idp.example.com', 'internalIssuer').success).toBe(true)
  })

  it.each([
    'http://localhost:8080/sso/realms/llm-dev-kit',
    'http://127.0.0.1:8080/sso/realms/llm-dev-kit',
    'http://[::1]:8080/realms/x',
    'http://keycloak:8080/sso/realms/llm-dev-kit',
    'http://10.0.4.7/realms/x',
    'http://172.20.0.3:8080/realms/x',
    'http://192.168.1.20:8080/sso/realms/x',
    'http://sso.internal/realms/x',
    'http://idp.local/realms/x',
  ])('accept plain HTTP on a host that is not on the public internet: %s', (url) => {
    expect(save(url).success).toBe(true)
    expect(save(url, 'internalIssuer').success).toBe(true)
  })

  it.each([
    'http://login.example.com/realms/acme',
    'http://8.8.8.8/realms/x',
    'http://172.32.0.1/realms/x',
  ])('refuse plain HTTP on a public host, where tokens and the client secret would cross the internet unencrypted: %s', (url) => {
    const result = save(url)
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error?.issues)).toContain('HTTPS')
    expect(save(url, 'internalIssuer').success).toBe(false)
  })

  it('still refuse credentials, queries and fragments', () => {
    expect(save('https://user:pw@login.example.com').success).toBe(false)
    expect(save('https://login.example.com/?x=1').success).toBe(false)
    expect(save('https://login.example.com/#x').success).toBe(false)
  })
})
