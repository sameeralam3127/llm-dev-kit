import type { Metadata } from 'next'

import { BrandingPanel } from '@/components/admin/branding-panel'
import { PageHeader } from '@/components/admin/page-header'
import { adminPageUser } from '@/server/admin-page'
import { getAdminBrandingSettings } from '@/server/branding'

export const metadata: Metadata = { title: 'Branding' }

export default async function AdminBrandingPage() {
  if (!(await adminPageUser())) return null
  const settings = await getAdminBrandingSettings()

  return (
    <>
      <PageHeader
        title="Branding"
        description="Customise this workspace's name, sign-in tagline, assistant label, logo, and accent colour. Changes apply immediately and override environment defaults."
      />
      <BrandingPanel initial={settings} />
    </>
  )
}
