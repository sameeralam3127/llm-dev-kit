import { describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ usePathname: () => '/admin' }))
vi.mock('@/components/sidebar/user-menu', () => ({ UserMenu: () => null }))

import { currentAdminItem } from './admin-nav'

describe('currentAdminItem', () => {
  it('picks the most specific section', () => {
    expect(currentAdminItem('/admin/observability/requests').label).toBe('Requests')
    expect(currentAdminItem('/admin/observability/feedback').label).toBe('Feedback')
    expect(currentAdminItem('/admin/observability').label).toBe('Usage')
    expect(currentAdminItem('/admin/users/x').label).toBe('Users')
    expect(currentAdminItem('/admin/branding').label).toBe('Branding')
    expect(currentAdminItem('/admin').label).toBe('Overview')
  })
})
