import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_BRANDING } from '@/lib/branding'
import type { BrandingSettingsDTO } from '@/lib/validations/branding'

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  updateBranding: vi.fn(),
  uploadBrandingLogo: vi.fn(),
  removeBrandingLogo: vi.fn(),
  resetBranding: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

vi.mock('@/lib/api-client', () => ({
  api: {
    admin: {
      updateBranding: mocks.updateBranding,
      uploadBrandingLogo: mocks.uploadBrandingLogo,
      removeBrandingLogo: mocks.removeBrandingLogo,
      resetBranding: mocks.resetBranding,
    },
  },
}))

import { BrandingPanel } from './branding-panel'

const BASE: BrandingSettingsDTO = {
  effective: DEFAULT_BRANDING,
  overrides: {
    appName: null,
    tagline: null,
    assistantName: null,
    logoUrl: null,
    hasUploadedLogo: false,
    uploadedLogoUrl: null,
    accentColor: null,
    updatedAt: null,
  },
  defaults: {
    appName: 'LLM Dev Kit',
    tagline: 'Your private, local-first AI workspace',
    assistantName: 'Assistant',
    logoUrl: null,
    accentColor: null,
  },
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('BrandingPanel', () => {
  it('updates preview live, saves changes, and refreshes the app shell', async () => {
    mocks.updateBranding.mockResolvedValueOnce({
      ...BASE,
      effective: { ...DEFAULT_BRANDING, appName: 'Acme AI', assistantName: 'Acme Bot' },
      overrides: { ...BASE.overrides, appName: 'Acme AI', assistantName: 'Acme Bot' },
    })

    render(<BrandingPanel initial={BASE} />)

    fireEvent.change(screen.getByLabelText('App name'), { target: { value: 'Acme AI' } })
    fireEvent.change(screen.getByLabelText('Assistant name'), { target: { value: 'Acme Bot' } })
    expect(screen.getAllByText('Acme AI').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('Acme Bot')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => {
      expect(mocks.updateBranding).toHaveBeenCalledWith({
        appName: 'Acme AI',
        tagline: null,
        assistantName: 'Acme Bot',
        logoUrl: null,
        accentColor: null,
      })
    })
    expect(mocks.refresh).toHaveBeenCalledTimes(1)
  })

  it('blocks saving an inaccessible accent colour and shows contrast feedback', () => {
    render(<BrandingPanel initial={BASE} />)

    fireEvent.change(screen.getByLabelText('Custom hex colour'), { target: { value: '#fde047' } })

    expect(screen.getByRole('alert').textContent).toMatch(/light theme/)
    expect((screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('applies accessible preset accents', () => {
    render(<BrandingPanel initial={BASE} />)

    fireEvent.click(screen.getByRole('button', { name: 'Emerald' }))
    expect((screen.getByLabelText('Custom hex colour') as HTMLInputElement).value).toBe('#047857')
    expect((screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(false)
  })
})
