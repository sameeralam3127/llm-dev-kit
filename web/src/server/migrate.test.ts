// @vitest-environment node
/**
 * prisma/migrate.mjs against real SQLite files: the schema step Compose's
 * web-migrate service runs once before web starts.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { afterAll, describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'ldk-migrate-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

let n = 0
function newDatabase(): { path: string; env: NodeJS.ProcessEnv } {
  const path = join(dir, `db-${n++}.db`)
  return { path, env: { ...process.env, DATABASE_URL: `file:${path}`, CHECKPOINT_DISABLE: '1' } }
}

function migrate(env: NodeJS.ProcessEnv): { status: number | null; output: string } {
  const result = spawnSync('node', ['prisma/migrate.mjs'], { env, encoding: 'utf8' })
  return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

/** A database as every install up to 1.3 made it: `prisma db push`, no migrations. */
function pushed(env: NodeJS.ProcessEnv): void {
  execFileSync('npx', ['prisma', 'db', 'push', '--skip-generate'], { env, stdio: 'ignore' })
}

function query<T>(path: string, sql: string): T[] {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    return db.prepare(sql).all() as T[]
  } finally {
    db.close()
  }
}

function applied(path: string): string[] {
  return query<{ migration_name: string }>(
    path,
    'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name',
  ).map((row) => row.migration_name)
}

function tables(path: string): string[] {
  return query<{ name: string }>(path, "SELECT name FROM sqlite_master WHERE type = 'table'").map(
    (row) => row.name,
  )
}

describe('prisma/migrations', { timeout: 120_000 }, () => {
  it('match schema.prisma, so a schema change cannot ship without its migration', () => {
    // Exit 0: no difference. Exit 2: the schema has changes no migration makes;
    // run `npx prisma migrate dev --name <what-changed>` and commit the folder.
    const result = spawnSync(
      'npx',
      [
        'prisma',
        'migrate',
        'diff',
        '--from-migrations',
        'prisma/migrations',
        '--to-schema-datamodel',
        'prisma/schema.prisma',
        '--shadow-database-url',
        `file:${join(dir, 'shadow.db')}`,
        '--exit-code',
      ],
      { env: { ...process.env, CHECKPOINT_DISABLE: '1' }, encoding: 'utf8' },
    )
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(0)
  })
})

describe('prisma/migrate.mjs', { timeout: 120_000 }, () => {
  it('creates a fresh database from the migrations', () => {
    const { path, env } = newDatabase()
    const result = migrate(env)

    expect(result.status, result.output).toBe(0)
    expect(result.output).toContain('fresh database')
    expect(applied(path)).toEqual([
      '0_init',
      '1_v3_schema',
      '2_rate_limit_config',
      '3_plugin_settings_and_marketplace',
      '4_branding_config',
      '5_chat_auto_title',
    ])
    expect(tables(path)).toEqual(expect.arrayContaining(['User', 'Chat', 'Message']))
  })

  it('baselines a pushed database, keeping its data and repairing duplicate positions', () => {
    const { path, env } = newDatabase()
    pushed(env)
    const db = new DatabaseSync(path)
    // Databases from before Message (chatId, position) was unique can hold duplicates.
    db.exec(`
      DROP INDEX "Message_chatId_position_key";
      INSERT INTO "User" (id, email, role, createdAt, updatedAt)
        VALUES ('u1', 'a@example.test', 'admin', 0, 0);
      INSERT INTO "Chat" (id, userId, title, model, createdAt, updatedAt)
        VALUES ('c1', 'u1', 'Kept', 'llama3.1', 0, 0);
      INSERT INTO "Message" (id, chatId, role, content, position, createdAt, updatedAt)
        VALUES ('m1', 'c1', 'user', 'first', 0, 1, 1), ('m2', 'c1', 'assistant', 'second', 0, 2, 2);
    `)
    db.close()

    const result = migrate(env)

    expect(result.status, result.output).toBe(0)
    expect(result.output).toContain('pushed database')
    expect(applied(path)).toEqual([
      '0_init',
      '1_v3_schema',
      '2_rate_limit_config',
      '3_plugin_settings_and_marketplace',
      '4_branding_config',
      '5_chat_auto_title',
    ])
    expect(query(path, 'SELECT id, email FROM "User"')).toEqual([{ id: 'u1', email: 'a@example.test' }])
    expect(
      query(path, 'SELECT id, position FROM "Message" ORDER BY position'),
    ).toEqual([
      { id: 'm1', position: 0 },
      { id: 'm2', position: 1 },
    ])
  })

  it('only deploys on a database that already has migrations', () => {
    const { path, env } = newDatabase()
    expect(migrate(env).status).toBe(0)

    const again = migrate(env)

    expect(again.status, again.output).toBe(0)
    expect(again.output).toContain('migrated database')
    expect(again.output).not.toContain('db push')
    expect(applied(path)).toEqual([
      '0_init',
      '1_v3_schema',
      '2_rate_limit_config',
      '3_plugin_settings_and_marketplace',
      '4_branding_config',
      '5_chat_auto_title',
    ])
  })

  it('refuses, and exits non-zero, when bringing a pushed database up to date would lose data', () => {
    const { path, env } = newDatabase()
    pushed(env)
    // A table the schema does not have, with rows: what a newer build leaves behind.
    const db = new DatabaseSync(path)
    db.exec(`CREATE TABLE "FutureFeature" (id TEXT PRIMARY KEY); INSERT INTO "FutureFeature" VALUES ('e1');`)
    db.close()

    const result = migrate(env)

    expect(result.status).not.toBe(0)
    expect(result.output).toContain('data loss')
    expect(tables(path)).toContain('FutureFeature')
    expect(tables(path)).not.toContain('_prisma_migrations')
  })

  it('marks pre-existing non-default chat titles as user-set during 5_chat_auto_title', () => {
    const { path } = newDatabase()
    const db = new DatabaseSync(path)
    const migrationSql = (name: string) =>
      readFileSync(`prisma/migrations/${name}/migration.sql`, 'utf8')
    for (const name of [
      '0_init',
      '1_v3_schema',
      '2_rate_limit_config',
      '3_plugin_settings_and_marketplace',
      '4_branding_config',
    ]) {
      db.exec(migrationSql(name))
    }
    db.exec(`
      INSERT INTO "User" (id, email, role, createdAt, updatedAt)
        VALUES ('u1', 'a@example.test', 'user', 0, 0);
      INSERT INTO "Chat" (id, userId, title, model, createdAt, updatedAt)
        VALUES ('c-default', 'u1', 'New chat', 'llama3.1', 0, 0),
               ('c-named', 'u1', 'Existing title', 'llama3.1', 0, 0);
    `)
    db.exec(migrationSql('5_chat_auto_title'))
    db.close()

    expect(query(path, 'SELECT id, autoTitle FROM "Chat" ORDER BY id')).toEqual([
      { id: 'c-default', autoTitle: 1 },
      { id: 'c-named', autoTitle: 0 },
    ])
  })
})
