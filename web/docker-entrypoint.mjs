// Container entry point for the Next.js standalone image.
// Loads Docker secrets from /run/secrets (and *_FILE env vars) into the child
// environment when unset, prepares/pushes the Prisma schema, then starts server.js.
import { spawn, spawnSync } from 'node:child_process'
import { closeSync, fstatSync, openSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

function readSecretFile(filePath) {
  let fd
  try {
    fd = openSync(filePath, 'r')
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR' || err?.code === 'EISDIR') {
      return undefined
    }
    throw err
  }
  try {
    if (!fstatSync(fd).isFile()) return undefined
    return readFileSync(fd, 'utf8').replace(/\r?\n$/, '')
  } finally {
    closeSync(fd)
  }
}

function loadSecrets(env) {
  const secretsDir = env.LDK_SECRETS_DIR || '/run/secrets'
  let entries = []
  try {
    entries = readdirSync(secretsDir)
  } catch (err) {
    if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') throw err
  }
  for (const entry of entries) {
    if (entry.startsWith('.') || env[entry]) continue
    const value = readSecretFile(join(secretsDir, entry))
    if (value !== undefined) env[entry] = value
  }
  for (const [key, value] of Object.entries(env)) {
    if (!key.endsWith('_FILE') || !value) continue
    const target = key.slice(0, -'_FILE'.length)
    if (env[target]) continue
    const fromFile = readSecretFile(value)
    if (fromFile !== undefined) env[target] = fromFile
  }
  return env
}

function runStep(command, args, env) {
  const result = spawnSync(command, args, { env, stdio: 'inherit' })
  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }
}

const env = loadSecrets({ ...process.env })
runStep('node', ['prisma/before-push.mjs'], env)
runStep('node', ['node_modules/prisma/build/index.js', 'db', 'push', '--skip-generate'], env)

const server = spawn('node', ['server.js'], { env, stdio: 'inherit' })
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.kill(signal))
}
server.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal)
  process.exit(code ?? 0)
})
