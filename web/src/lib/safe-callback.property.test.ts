import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { safeCallback } from '@/lib/safe-callback'

// Fixed seed: CI and a laptop try the same inputs, so a run cannot pass or fail
// by luck. To search further, change the seed or raise numRuns locally.
const RUNS = { seed: 20261203, numRuns: 2000 }

/** Pieces an attacker combines to turn a "path" into another origin. */
const tricky = fc.constantFrom(
  '/', '//', '\\', '/\\', '\t', '\n', '\r', ' ', '@', ':', '.', '..', '?', '#', '%2F', '%5C',
  // Dot segments: "/.//host" and "/a/..//host" normalise to the path "//host".
  '/.', '/..', './', '%2e', '/a/..',
  'http:', 'https:', 'javascript:', 'data:', 'evil.example', 'site.example', 'localhost', '[::1]',
)
const hostile = fc.array(fc.oneof(tricky, fc.string({ maxLength: 4 })), { maxLength: 8 }).map((parts) => parts.join(''))
const anything = fc.oneof(hostile, fc.string(), fc.webUrl(), fc.constant(undefined))

/** Ordinary in-app paths, as the app itself builds them. */
const segment = fc.stringMatching(/^[a-zA-Z0-9_-]{1,12}$/)
const appPath = fc
  .tuple(
    fc.array(segment, { minLength: 1, maxLength: 4 }),
    fc.option(fc.stringMatching(/^[a-z]{1,6}=[a-zA-Z0-9]{0,8}$/), { nil: undefined }),
    fc.option(segment, { nil: undefined }),
  )
  .map(([parts, query, hash]) => `/${parts.join('/')}${query ? `?${query}` : ''}${hash ? `#${hash}` : ''}`)

describe('safeCallback, for every input', () => {
  it('returns a path that stays on whatever site resolves it', () => {
    fc.assert(
      fc.property(anything, (raw) => {
        const result = safeCallback(raw)
        expect(result.startsWith('/')).toBe(true)
        expect(result.startsWith('//')).toBe(false)
        for (const origin of ['https://site.example', 'http://localhost:8080']) {
          expect(new URL(result, origin).origin).toBe(origin)
        }
      }),
      RUNS,
    )
  })

  it('changes nothing when applied twice', () => {
    fc.assert(
      fc.property(anything, (raw) => {
        const once = safeCallback(raw)
        expect(safeCallback(once)).toBe(once)
      }),
      RUNS,
    )
  })

  it('keeps an ordinary in-app path as it is', () => {
    fc.assert(
      fc.property(appPath, (path) => {
        expect(safeCallback(path)).toBe(path)
      }),
      RUNS,
    )
  })
})
