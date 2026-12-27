import { readUploadedLogo } from '@/server/branding'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Serves the admin-uploaded raster logo with strict sandbox/nosniff headers. */
export async function GET() {
  const logo = await readUploadedLogo()
  if (!logo) {
    return new Response(null, { status: 404 })
  }
  const body = new ArrayBuffer(logo.bytes.byteLength)
  new Uint8Array(body).set(logo.bytes)
  return new Response(body, {
    headers: {
      'Content-Type': logo.mime,
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'public, max-age=300',
    },
  })
}
