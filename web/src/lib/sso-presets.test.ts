import { describe, expect, it } from 'vitest'

import { getSsoPreset, SSO_PRESETS } from '@/lib/sso-presets'
import { updateSsoProviderSchema } from '@/lib/validations/sso'

function issuer(preset: string, value: string) {
  const found = getSsoPreset(preset)
  if (!found) throw new Error(`no preset ${preset}`)
  return found.issuer(value)
}

describe('SSO presets', () => {
  it('derives the Microsoft Entra ID issuer from the tenant GUID', () => {
    expect(issuer('entra', ' 3F2504E0-4F89-11D3-9A0C-0305E82C3301 ')).toBe(
      'https://login.microsoftonline.com/3f2504e0-4f89-11d3-9a0c-0305e82c3301/v2.0',
    )
  })

  it('refuses an Entra tenant that is not a GUID, whose discovered issuer would not match', () => {
    for (const value of ['common', 'organizations', 'contoso.onmicrosoft.com', '', '3f2504e0-4f89-11d3-9a0c']) {
      expect(issuer('entra', value)).toBeUndefined()
    }
  })

  it('derives the Okta org issuer from its domain', () => {
    expect(issuer('okta', 'company.okta.com')).toBe('https://company.okta.com')
    expect(issuer('okta', 'https://Company.okta.com/')).toBe('https://company.okta.com')
  })

  it('derives the Auth0 issuer, which ends with a slash, from its domain', () => {
    expect(issuer('auth0', 'company.us.auth0.com')).toBe('https://company.us.auth0.com/')
    expect(issuer('auth0', 'login.example.com')).toBe('https://login.example.com/')
  })

  it('refuses a domain that is not a bare host name', () => {
    for (const preset of ['okta', 'auth0']) {
      for (const value of [
        '',
        'okta',
        'http://company.okta.com',
        'company.okta.com/oauth2/default',
        'user@company.okta.com',
        'company.okta.com?x=1',
        '-bad.okta.com',
      ]) {
        expect(issuer(preset, value), `${preset}: ${value}`).toBeUndefined()
      }
    }
  })

  it('uses gitlab.com by default and accepts a self-managed GitLab address', () => {
    const gitlab = getSsoPreset('gitlab')
    expect(gitlab?.field.defaultValue).toBe('https://gitlab.com')
    expect(issuer('gitlab', 'https://gitlab.com')).toBe('https://gitlab.com')
    expect(issuer('gitlab', 'gitlab.example.com/')).toBe('https://gitlab.example.com')
    expect(issuer('gitlab', 'https://example.com/gitlab/')).toBe('https://example.com/gitlab')
    expect(issuer('gitlab', 'http://gitlab:8929')).toBe('http://gitlab:8929')
  })

  it('refuses a GitLab address with credentials, a query, a fragment or another scheme', () => {
    for (const value of ['', 'https://user:pw@gitlab.com', 'https://gitlab.com/?a=1', 'https://gitlab.com/#x', 'ftp://gitlab.com']) {
      expect(issuer('gitlab', value), value).toBeUndefined()
    }
  })

  it('leaves the derived issuer to the same rules as a typed one', () => {
    const save = (value: string) =>
      updateSsoProviderSchema.safeParse({ id: 'oidc-gitlab', enabled: true, create: true, issuer: issuer('gitlab', value) })
    expect(save('https://gitlab.example.com').success).toBe(true)
    // Plain HTTP to a public host is refused, exactly as when typed by hand.
    expect(save('http://gitlab.example.com').success).toBe(false)
    expect(save('http://gitlab:8929').success).toBe(true)
  })

  it('passes every preset’s derived issuer through the provider schema', () => {
    const samples: Record<string, string> = {
      entra: '00000000-0000-0000-0000-000000000001',
      okta: 'company.okta.com',
      gitlab: 'https://gitlab.com',
      auth0: 'company.us.auth0.com',
    }
    for (const preset of SSO_PRESETS) {
      const derived = preset.issuer(samples[preset.id] ?? '')
      expect(derived, preset.id).toBeDefined()
      const parsed = updateSsoProviderSchema.safeParse({
        id: `oidc-${preset.slug}`,
        name: preset.name,
        enabled: true,
        create: true,
        issuer: derived,
      })
      expect(parsed.success, preset.id).toBe(true)
    }
  })
})
