import { buildBrandIconSvg } from '@/lib/branding'
import { getBranding } from '@/server/branding'

export const dynamic = 'force-dynamic'

/**
 * Dynamic SVG favicon reflecting the active accent colour when no custom logo
 * is configured. Unchanged installs keep using `src/app/icon.svg`.
 */
export async function GET() {
  const branding = await getBranding()
  const svg = buildBrandIconSvg(branding.accent?.light.primaryHex)
  return new Response(svg, {
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
    },
  })
}
