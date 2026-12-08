import type { Metadata } from 'next'

import { RequestsPanel } from '@/components/admin/observability/requests-panel'
import { PageHeader } from '@/components/admin/page-header'

export const metadata: Metadata = { title: 'Feedback' }

export default function AdminFeedbackPage() {
  return (
    <>
      <PageHeader title="Feedback" description="Answers rated 👎 or flagged automatically." />
      <RequestsPanel review />
    </>
  )
}
