// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

import {
  currentTraceId,
  initializeTelemetry,
  internalTraceHeaders,
  observeRoute,
  telemetryConfig,
} from './observability'

const state = vi.hoisted(() => ({
  createTraceExporter: vi.fn(),
  spans: vi.fn(),
}))

vi.mock('@opentelemetry/exporter-trace-otlp-proto', async () => {
  const { InMemorySpanExporter } = await import('@opentelemetry/sdk-trace')
  class TestSpanExporter extends InMemorySpanExporter {
    constructor() {
      super()
      state.createTraceExporter()
      state.spans.mockImplementation(() => this.getFinishedSpans())
    }
  }
  return { OTLPTraceExporter: TestSpanExporter }
})

vi.mock('@opentelemetry/sdk-trace', async (importOriginal) => {
  const sdk = await importOriginal<typeof import('@opentelemetry/sdk-trace')>()
  return { ...sdk, BatchSpanProcessor: sdk.SimpleSpanProcessor }
})

const local = {
  OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:4318',
  OTEL_SDK_DISABLED: 'false',
}

describe('web observability', () => {
  it('is opt-in and never accepts a remote OTLP endpoint in sovereign mode', () => {
    expect(telemetryConfig({})).toBeNull()
    expect(telemetryConfig({ ...local, OTEL_SDK_DISABLED: 'true' })).toBeNull()
    for (const endpoint of [
      'https://collector.example',
      'http://otel-collector.example:4318',
      'http://otel-collector:4318/private',
      'http://127.0.0.1:4318?q=1',
    ]) {
      expect(telemetryConfig({ ...local, OTEL_EXPORTER_OTLP_ENDPOINT: endpoint })).toBeNull()
    }
    expect(telemetryConfig({ ...local, OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'https://remote.example' })?.traces)
      .toBe('http://127.0.0.1:4318/v1/traces')
    expect(telemetryConfig({
      ...local,
      SOVEREIGN_MODE: 'false',
      OTEL_EXPORTER_OTLP_ENDPOINT: 'https://collector.example/prefix',
    })?.metrics).toBe('https://collector.example/prefix/v1/metrics')
  })

  it('initializes once and keeps content out of a propagated streaming span', async () => {
    vi.stubEnv('OTEL_EXPORTER_OTLP_ENDPOINT', local.OTEL_EXPORTER_OTLP_ENDPOINT)
    vi.stubEnv('OTEL_SDK_DISABLED', local.OTEL_SDK_DISABLED)
    vi.stubEnv('OTEL_TRACES_SAMPLER', 'parentbased_always_on')
    const traceId = 'a'.repeat(32)
    const parentId = 'b'.repeat(16)
    const sentinel = 'content-that-must-stay-local'
    const request = new Request(`http://app.test/api/chat?private=${sentinel}`, {
      method: 'POST',
      headers: { authorization: sentinel, traceparent: `00-${traceId}-${parentId}-01`, tracestate: `private=${sentinel}` },
      body: sentinel,
    })
    try {
      initializeTelemetry()
      initializeTelemetry()
      expect(state.createTraceExporter).toHaveBeenCalledTimes(1)

      const holder: { finish?: (outcome: 'cancelled') => void } = {}
      await observeRoute(request, '/api/chat', 'POST', async (finish) => {
        expect(currentTraceId()).toBe(traceId)
        const headers = internalTraceHeaders()
        expect(headers.traceparent).toMatch(new RegExp(`^00-${traceId}-[0-9a-f]{16}-01$`))
        expect(Object.keys(headers)).toEqual(['traceparent'])
        holder.finish = finish
        return new Response(null, { status: 200 })
      }, true)
      expect(state.spans()).toHaveLength(0)
      holder.finish?.('cancelled')
      holder.finish?.('cancelled')

      const spans = state.spans()
      expect(spans).toHaveLength(1)
      expect(spans[0]).toMatchObject({
        name: 'POST /api/chat',
        parentSpanContext: { spanId: parentId },
        attributes: {
          'http.route': '/api/chat',
          'http.response.status_code': 200,
          'ldk.outcome': 'cancelled',
        },
      })
      expect(JSON.stringify(spans[0].attributes)).not.toContain(sentinel)
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
