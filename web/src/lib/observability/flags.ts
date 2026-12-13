/**
 * Problems an answer shows on its face, found without asking a model. Computed
 * when read, so changing a rule or OBS_SLOW_MS applies to past answers too.
 */
export type AnswerFlag = 'error' | 'cut_off' | 'no_sources' | 'no_citations' | 'slow'

export const ANSWER_FLAGS: readonly AnswerFlag[] = ['error', 'cut_off', 'no_sources', 'no_citations', 'slow']

export const FLAG_LABELS: Record<AnswerFlag, string> = {
  error: 'Error',
  cut_off: 'Cut off',
  no_sources: 'No sources',
  no_citations: 'No citations',
  slow: 'Slow',
}

export interface FlagInput {
  error: string | null
  truncated: boolean
  sourceCount: number
  content: string
  latencyMs: number | null
}

export interface FlagOptions {
  /** Answering through core-api, where every answer is expected to cite sources. */
  coreApi: boolean
  slowMs: number
}

const CITATION = /\[\d+\]/

/** Whether the text cites a passage with a numbered marker such as `[2]`. */
export function hasCitation(content: string): boolean {
  return CITATION.test(content)
}

export function answerFlags(input: FlagInput, { coreApi, slowMs }: FlagOptions): AnswerFlag[] {
  const flags: AnswerFlag[] = []
  if (input.error !== null) flags.push('error')
  else if (input.truncated) flags.push('cut_off')
  // Sources and citations say something only about an answer that finished.
  const complete = input.error === null && !input.truncated
  if (complete && coreApi && input.sourceCount === 0) flags.push('no_sources')
  if (complete && input.sourceCount > 0 && !hasCitation(input.content)) flags.push('no_citations')
  if (input.latencyMs !== null && input.latencyMs > slowMs) flags.push('slow')
  return flags
}
