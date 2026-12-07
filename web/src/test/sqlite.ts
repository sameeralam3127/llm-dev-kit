import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Point Prisma at a fresh SQLite file. Call from `vi.hoisted`, before `@/lib/db`
 * is imported, then `pushSchema()` in `beforeAll` and `dispose()` in `afterAll`.
 */
export function useTempSqlite(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  process.env.DATABASE_URL = `file:${join(dir, 'test.db')}`
  return {
    pushSchema() {
      execFileSync('npx', ['prisma', 'db', 'push', '--skip-generate'], {
        env: { ...process.env },
        stdio: 'ignore',
      })
    },
    dispose() {
      rmSync(dir, { recursive: true, force: true })
    },
  }
}
