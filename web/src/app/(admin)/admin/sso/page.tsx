import type { Metadata } from 'next'

import { PageHeader } from '@/components/admin/page-header'
import { SsoProvidersPanel } from '@/components/admin/sso-providers-panel'
import { getEnv } from '@/lib/env'

export const metadata: Metadata = { title: 'Sign-in providers' }

export default function AdminSsoPage() {
  const authUrl = getEnv().AUTH_URL ?? process.env.NEXTAUTH_URL
  const publicUrl = authUrl && /^https?:\/\//i.test(authUrl) && URL.canParse(authUrl)
    ? new URL(authUrl).origin
    : undefined

  return (
    <>
      <PageHeader
        title="Sign-in providers"
        description="Configure GitHub, Google, and your organization's identity provider. Enabled providers appear on the sign-in page."
      />
      <SsoProvidersPanel publicUrl={publicUrl} />
    </>
  )
}
