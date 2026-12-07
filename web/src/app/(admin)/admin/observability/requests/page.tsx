import type { Metadata } from 'next'

import { RequestsPanel } from '@/components/admin/observability/requests-panel'
import { PageHeader } from '@/components/admin/page-header'

export const metadata: Metadata = { title: 'Requests' }

export default function AdminRequestsPage() {
  return (
    <>
      <PageHeader
        title="Requests"
        description="Every answer, newest first, with its tokens, timing, flags and rating. Open one to read the question, answer and sources; each opening is recorded in the audit log."
      />
      <RequestsPanel />
    </>
  )
}
