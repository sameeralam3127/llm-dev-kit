import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { SsoProvidersPanel } from '@/components/admin/sso-providers-panel'

const providers = vi.hoisted(() => ({ data: [] as unknown[] }))
const update = vi.hoisted(() => ({ mutate: vi.fn(), reset: vi.fn() }))

vi.mock('@/hooks/use-admin', () => ({
  useAdminSsoProviders: () => ({ data: providers.data, isPending: false }),
  useUpdateSsoProvider: () => ({ isPending: false, ...update }),
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  providers.data = []
})

/** Radix Select needs pointer capture and scrolling, which jsdom lacks. */
function choose(trigger: HTMLElement, option: string) {
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.releasePointerCapture ??= () => {}
  Element.prototype.scrollIntoView ??= () => {}
  fireEvent.keyDown(trigger, { key: 'Enter' })
  fireEvent.click(screen.getByRole('option', { name: option }))
}

function openNewProvider() {
  stubResizeObserver()
  render(<SsoProvidersPanel publicUrl="https://chat.example.com" />)
  fireEvent.click(screen.getByRole('button', { name: 'Add OpenID Connect provider' }))
  return within(screen.getByRole('dialog'))
}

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

it('fills in the Microsoft Entra ID issuer from the tenant ID and saves a custom OIDC provider', () => {
  const form = openNewProvider()
  choose(form.getByLabelText('Provider type'), 'Microsoft Entra ID')

  expect(form.getByLabelText<HTMLInputElement>('Display name').value).toBe('Microsoft')
  expect(form.getByLabelText<HTMLInputElement>('Provider ID').value).toBe('entra')
  const issuer = form.getByLabelText<HTMLInputElement>('Issuer URL')
  expect(issuer.readOnly).toBe(true)
  expect(issuer.value).toBe('')

  fireEvent.change(form.getByLabelText('Directory (tenant) ID'), {
    target: { value: '00000000-0000-0000-0000-000000000001' },
  })
  expect(issuer.value).toBe('https://login.microsoftonline.com/00000000-0000-0000-0000-000000000001/v2.0')
  fireEvent.change(form.getByLabelText('Client ID'), { target: { value: 'app-id' } })
  fireEvent.submit(form.getByRole('form', { name: 'New OpenID Connect provider' }))

  expect(update.mutate).toHaveBeenCalledWith(
    {
      id: 'oidc-entra',
      create: true,
      enabled: false,
      name: 'Microsoft',
      clientId: 'app-id',
      issuer: 'https://login.microsoftonline.com/00000000-0000-0000-0000-000000000001/v2.0',
    },
    expect.anything(),
  )
})

it('starts the GitLab preset at gitlab.com and keeps a name the admin typed', () => {
  const form = openNewProvider()
  fireEvent.change(form.getByLabelText('Display name'), { target: { value: 'Engineering' } })
  choose(form.getByLabelText('Provider type'), 'GitLab')

  expect(form.getByLabelText<HTMLInputElement>('Display name').value).toBe('Engineering')
  expect(form.getByLabelText<HTMLInputElement>('GitLab URL').value).toBe('https://gitlab.com')
  expect(form.getByLabelText<HTMLInputElement>('Issuer URL').value).toBe('https://gitlab.com')
  expect(form.getByLabelText<HTMLInputElement>('Authorized callback URL').value).toBe(
    'https://chat.example.com/api/auth/callback/oidc-gitlab',
  )
})

it('refuses to save a preset whose value cannot make an issuer', () => {
  const form = openNewProvider()
  choose(form.getByLabelText('Provider type'), 'Okta')
  fireEvent.change(form.getByLabelText('Okta domain'), { target: { value: 'not a domain' } })
  fireEvent.submit(form.getByRole('form', { name: 'New OpenID Connect provider' }))

  expect(form.getByRole('alert').textContent).toMatch(/Okta domain/)
  expect(update.mutate).not.toHaveBeenCalled()
})

it('refuses plain HTTP to a public self-managed GitLab, as for a typed issuer', () => {
  const form = openNewProvider()
  choose(form.getByLabelText('Provider type'), 'GitLab')
  fireEvent.change(form.getByLabelText('GitLab URL'), { target: { value: 'http://gitlab.example.com' } })
  fireEvent.submit(form.getByRole('form', { name: 'New OpenID Connect provider' }))

  expect(form.getByRole('alert').textContent).toMatch(/Use an HTTPS issuer URL/)
  expect(update.mutate).not.toHaveBeenCalled()
})
