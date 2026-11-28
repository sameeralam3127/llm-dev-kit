import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { SsoProvidersPanel } from '@/components/admin/sso-providers-panel'

const providers = vi.hoisted(() => ({ data: [] as unknown[] }))

vi.mock('@/hooks/use-admin', () => ({
  useAdminSsoProviders: () => ({ data: providers.data, isPending: false }),
  useUpdateSsoProvider: () => ({ isPending: false }),
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  providers.data = []
})

function stubResizeObserver() {
  vi.stubGlobal('ResizeObserver', class {
    observe = vi.fn()
    unobserve = vi.fn()
    disconnect = vi.fn()
  })
}

const keycloak = {
  id: 'oidc',
  name: 'Internal SSO',
  enabled: true,
  clientId: 'keycloak-id',
  issuer: 'http://localhost:8080/sso/realms/llm-dev-kit',
  internalIssuer: 'http://keycloak:8080/sso/realms/llm-dev-kit',
  hasSecret: true,
  secretStatus: 'saved',
  source: 'admin',
  callbackPath: '/api/auth/callback/keycloak',
}

it('opens the new OIDC form and previews its callback before saving', () => {
  vi.stubGlobal('ResizeObserver', class {
    observe = vi.fn()
    unobserve = vi.fn()
    disconnect = vi.fn()
  })
  render(<SsoProvidersPanel publicUrl="https://chat.example.com" />)
  fireEvent.click(screen.getByRole('button', { name: 'Add OpenID Connect provider' }))

  const form = within(screen.getByRole('dialog'))
  const callback = form.getByLabelText<HTMLInputElement>('Authorized callback URL')
  expect(form.getByLabelText('Display name')).toBeTruthy()
  expect(form.getByLabelText('Issuer URL')).toBeTruthy()
  expect(callback.value).toBe('')

  fireEvent.change(form.getByLabelText('Provider ID'), { target: { value: 'company' } })
  expect(callback.value).toBe('https://chat.example.com/api/auth/callback/oidc-company')
})

it('warns before the original Keycloak connection is changed for good', () => {
  stubResizeObserver()
  providers.data = [keycloak]
  render(<SsoProvidersPanel publicUrl="https://chat.example.com" />)
  expect(screen.queryByText(/cannot be moved back/)).toBeNull()
  fireEvent.change(screen.getByLabelText('Issuer URL'), {
    target: { value: 'https://login.example.com/realms/company' },
  })
  expect(screen.getByText(/cannot be moved back/)).toBeTruthy()
})

it('says who gets an account when an OIDC provider may create users', () => {
  stubResizeObserver()
  providers.data = [keycloak]
  render(<SsoProvidersPanel publicUrl="https://chat.example.com" />)
  expect(screen.getByText(/Only\s+connect an identity provider you control/)).toBeTruthy()
})

it('explains a saved secret that the current AUTH_SECRET cannot open', () => {
  stubResizeObserver()
  providers.data = [{ ...keycloak, enabled: false, hasSecret: false, secretStatus: 'unreadable' }]
  render(<SsoProvidersPanel publicUrl="https://chat.example.com" />)
  expect(screen.getByText(/saved secret can’t be read/)).toBeTruthy()
  expect(screen.queryByText(/A secret is saved/)).toBeNull()
})
