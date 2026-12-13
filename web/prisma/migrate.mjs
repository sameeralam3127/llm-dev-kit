// Brings the database up to date with the committed migrations in
// prisma/migrations. Run once before the web server starts (Compose's
// web-migrate service, or `npm run db:deploy` locally), never by the server
// itself, so replicas start without touching the schema.
//
// Three kinds of database:
//
// - fresh (no tables): `migrate deploy` creates everything from 0_init on.
// - pushed: created by `prisma db push` before migrations existed (every
//   install up to 1.3), so it has tables but no _prisma_migrations. It is
//   brought to the current schema the way the old start command did (repair
//   duplicate message positions, then `db push` WITHOUT --accept-data-loss, so
//   it still refuses to drop data), then recorded as already having every
//   committed migration, since `db push` just produced that schema.
// - migrated (_prisma_migrations exists): `migrate deploy` applies whatever
//   is pending.
//
// Any refusal or failure exits non-zero, so Compose does not start web.
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { PrismaClient } from '@prisma/client'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const MIGRATIONS = join(root, 'prisma', 'migrations')
// The Prisma CLI asks checkpoint.prisma.io for updates unless told not to.
const env = { ...process.env, CHECKPOINT_DISABLE: '1', PRISMA_HIDE_UPDATE_MESSAGE: '1' }

function run(label, args) {
  const result = spawnSync(process.execPath, args, { cwd: root, env, stdio: 'inherit' })
  if (result.status !== 0) {
    console.error(`migrate: ${label} failed (${result.signal ?? `exit ${result.status}`})`)
    process.exit(result.status || 1)
  }
}

function prisma(...args) {
  run(`prisma ${args.join(' ')}`, [join(root, 'node_modules', 'prisma', 'build', 'index.js'), ...args])
}

/**
 * The committed migrations, oldest first. Prisma orders them by folder name,
 * so new ones sort after 0_init (`migrate dev` prefixes a timestamp).
 */
function migrations() {
  return readdirSync(MIGRATIONS, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
}

/** Names of the tables in the database's current schema. */
async function tables(url) {
  const db = new PrismaClient({ datasourceUrl: url })
  try {
    const rows = url.startsWith('file:')
      ? await db.$queryRawUnsafe("SELECT name FROM sqlite_master WHERE type = 'table'")
      : await db.$queryRawUnsafe(
          'SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema()',
        )
    return new Set(rows.map((row) => row.name))
  } finally {
    await db.$disconnect()
  }
}

const url = process.env.DATABASE_URL
if (!url) {
  console.error('migrate: DATABASE_URL is not set')
  process.exit(1)
}

const names = await tables(url)
const kind = names.has('_prisma_migrations') ? 'migrated' : names.has('User') ? 'pushed' : 'fresh'
process.stdout.write(`migrate: ${kind} database\n`)

if (kind === 'pushed') {
  run('repairing message positions', [join(root, 'prisma', 'before-push.mjs')])
  prisma('db', 'push', '--skip-generate')
  // `db push` brought it to the current schema, which is every committed
  // migration applied in order (a test checks they match). Recording only
  // 0_init would make `migrate deploy` re-apply later ones on top and fail.
  for (const name of migrations()) prisma('migrate', 'resolve', '--applied', name)
}
prisma('migrate', 'deploy')
