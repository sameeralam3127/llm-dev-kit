import { execFileSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { dirname } from 'node:path'

/**
 * Real-SQLite tests set DATABASE_URL to a temp file synchronously inside
 * `vi.hoisted` (before `@/lib/db` is imported), then call these.
 */
export function pushSchema(): void {
  execFileSync('npx', ['prisma', 'db', 'push', '--skip-generate'], {
    env: { ...process.env },
    stdio: 'ignore',
  })
}

/** Remove the temp database directory DATABASE_URL points into. */
export function disposeSqlite(): void {
  const url = process.env.DATABASE_URL ?? ''
  if (!url.startsWith('file:') || !url.includes('ldk-')) return
  rmSync(dirname(url.slice('file:'.length)), { recursive: true, force: true })
}
