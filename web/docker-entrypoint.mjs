// Container entry point for the Next.js standalone image.
// Loads Docker secrets from /run/secrets (and *_FILE env vars) into the child
// environment when unset, prepares/pushes the Prisma schema, then starts server.js.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

function loadSecrets(env) {
  const secretsDir = env.LDK_SECRETS_DIR || '/run/secrets'
  if (existsSync(secretsDir)) {
    for (const entry of readdirSync(secretsDir)) {
      if (entry.startsWith('.')) continue
      const fullPath = join(secretsDir, entry)
      if (!statSync(fullPath).isFile()) continue
      if (!env[entry]) {
        env[entry] = readFileSync(fullPath, 'utf8').replace(/\r?\n$/, '')
      }
    }
  }
  for (const [key, value] of Object.entries(env)) {
    if (!key.endsWith('_FILE') || !value) continue
    const target = key.slice(0, -'_FILE'.length)
    if (!env[target] && existsSync(value)) {
      env[target] = readFileSync(value, 'utf8').replace(/\r?\n$/, '')
    }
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
