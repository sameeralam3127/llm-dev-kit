import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { SsoProvidersPanel } from '@/components/admin/sso-providers-panel'

vi.mock('@/hooks/use-admin', () => ({
  useAdminSsoProviders: () => ({ data: [], isPending: false }),
  useUpdateSsoProvider: () => ({ isPending: false }),
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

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
