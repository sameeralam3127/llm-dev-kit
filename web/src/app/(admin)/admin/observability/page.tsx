import type { Metadata } from 'next'

import { UsagePanel } from '@/components/admin/observability/usage-panel'
import { PageHeader } from '@/components/admin/page-header'

export const metadata: Metadata = { title: 'Usage' }

export default function AdminUsagePage() {
  return (
    <>
      <PageHeader
        title="Usage"
        description="Answers, tokens, speed, errors and ratings for chats in this app. Token counts appear when the model backend reports them."
      />
      <UsagePanel />
    </>
  )
}
