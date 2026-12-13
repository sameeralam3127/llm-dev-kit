import { describe, expect, it } from 'vitest'

import { answerFlags, type FlagInput, hasCitation } from './flags'

const base: FlagInput = { error: null, truncated: false, sourceCount: 2, content: 'Yes [1].', latencyMs: 1000 }
const rag = { coreApi: true, slowMs: 20_000 }

describe('answerFlags', () => {
  it('flags an error, and never also as cut off', () => {
    expect(answerFlags({ ...base, error: 'upstream_error', truncated: true }, rag)).toEqual(['error'])
  })

  it('flags a truncated answer without an error as cut off', () => {
    expect(answerFlags({ ...base, truncated: true }, rag)).toEqual(['cut_off'])
  })

  it('flags missing sources only when answering through core-api', () => {
    expect(answerFlags({ ...base, sourceCount: 0, content: 'No idea.' }, rag)).toEqual(['no_sources'])
    expect(answerFlags({ ...base, sourceCount: 0, content: 'No idea.' }, { ...rag, coreApi: false })).toEqual([])
  })

  it('flags sources the answer never cites', () => {
    expect(answerFlags({ ...base, sourceCount: 3, content: 'It is allowed.' }, rag)).toEqual(['no_citations'])
    expect(answerFlags({ ...base, sourceCount: 3, content: 'see [2]' }, rag)).toEqual([])
  })

  it('flags slow answers strictly above the threshold', () => {
    expect(answerFlags({ ...base, latencyMs: 20_001 }, rag)).toEqual(['slow'])
    expect(answerFlags({ ...base, latencyMs: 20_000 }, rag)).toEqual([])
    expect(answerFlags({ ...base, latencyMs: null }, rag)).toEqual([])
  })

  it('judges sources and citations on complete answers only', () => {
    expect(answerFlags({ ...base, error: 'upstream_error', sourceCount: 0, content: '' }, rag)).toEqual(['error'])
    expect(answerFlags({ ...base, truncated: true, sourceCount: 2, content: 'Partial' }, rag)).toEqual(['cut_off'])
  })

  it('lists several flags in a fixed order', () => {
    expect(answerFlags({ ...base, error: 'timeout', latencyMs: 30_000 }, rag)).toEqual(['error', 'slow'])
  })
})

describe('hasCitation', () => {
  it('finds numbered markers only', () => {
    expect(hasCitation('as stated [12].')).toBe(true)
    expect(hasCitation('an array [a]')).toBe(false)
  })
})
