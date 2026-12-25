import type { Metadata } from 'next'

import { MarketplacePanel } from '@/components/admin/marketplace-panel'
import { PageHeader } from '@/components/admin/page-header'
import { adminPageUser } from '@/server/admin-page'
import { getMarketplaceSnapshot } from '@/server/services/marketplace-service'

export const metadata: Metadata = { title: 'Marketplace' }

export default async function AdminMarketplacePage() {
  if (!(await adminPageUser())) return null
  const initialSnapshot = await getMarketplaceSnapshot()

  return (
    <>
      <PageHeader
        title="Marketplace"
        description="Browse the bundled local plugin catalog, inspect signatures, and approve permissions before installing."
      />
      <MarketplacePanel initialSnapshot={initialSnapshot} />
    </>
  )
}
