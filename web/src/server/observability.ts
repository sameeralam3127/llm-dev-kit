import 'server-only'

import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { Agent as HttpAgent } from 'node:http'
import { Agent as HttpsAgent } from 'node:https'
import { isIP } from 'node:net'
import { type Attributes, type Context, ROOT_CONTEXT, SpanKind, SpanStatusCode, trace, TraceFlags } from '@opentelemetry/api'
import { W3CTraceContextPropagator } from '@opentelemetry/core'
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-proto'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto'
import { resourceFromAttributes } from '@opentelemetry/resources'
import { MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics'
import {
  AlwaysOffSampler,
  AlwaysOnSampler,
  BatchSpanProcessor,
  ParentBasedSampler,
  TraceIdRatioBasedSampler,
  TracerProvider,
} from '@opentelemetry/sdk-trace'

const scope = 'llm-dev-kit.web'
const collectorHost = 'otel-collector'
const exportTimeoutMs = 2_000
const traceContext = new W3CTraceContextPropagator()
const requestContext = new AsyncLocalStorage<Context>()

function parseEndpoint(raw: string, sovereign: boolean): URL | null {
  try {
    const endpoint = new URL(raw)
    if (
      !['http:', 'https:'].includes(endpoint.protocol) ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash
    ) return null

    const host = endpoint.hostname
    const loopback = host === '[::1]' || (isIP(host) === 4 && host.startsWith('127.'))
    if ((sovereign || endpoint.protocol === 'http:') && !loopback && host !== collectorHost) return null
    if (sovereign && (!['', '/'].includes(endpoint.pathname) || endpoint.port !== '4318')) return null
    return endpoint
  } catch {
    return null
  }
}

export function telemetryConfig(env: Readonly<Record<string, string | undefined>>) {
  if (env.OTEL_SDK_DISABLED?.toLowerCase() !== 'false') return null
  if ((env.OTEL_EXPORTER_OTLP_PROTOCOL || 'http/protobuf') !== 'http/protobuf') return null
  const sovereign = env.SOVEREIGN_MODE?.toLowerCase() !== 'false'
  const base = env.OTEL_EXPORTER_OTLP_ENDPOINT
  const endpoint = base ? parseEndpoint(base, sovereign) : null
  if (!endpoint) return null
  // Own the two signal URLs so an SDK signal-specific override cannot bypass the policy.
  const prefix = endpoint.href.replace(/\/+$/, '')
  const localCollector =
    endpoint.hostname === collectorHost || endpoint.hostname === '[::1]' ||
    (isIP(endpoint.hostname) === 4 && endpoint.hostname.startsWith('127.'))
  return {
    traces: prefix + '/v1/traces',
    metrics: prefix + '/v1/metrics',
    sovereign,
    health: localCollector && endpoint.port === '4318'
      ? `http://${endpoint.hostname}:13133/`
      : null,
  }
}

function sampler(env: Readonly<Record<string, string | undefined>>) {
  const value = Number(env.OTEL_TRACES_SAMPLER_ARG ?? '1')
  const ratio = Number.isFinite(value) && value >= 0 && value <= 1 ? value : 1
  switch (env.OTEL_TRACES_SAMPLER) {
    case 'always_on': return new AlwaysOnSampler()
    case 'always_off': return new AlwaysOffSampler()
    case 'traceidratio': return new TraceIdRatioBasedSampler(ratio)
    case 'parentbased_always_off': return new ParentBasedSampler({ root: new AlwaysOffSampler() })
    case 'parentbased_traceidratio': return new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(ratio) })
    default: return new ParentBasedSampler({ root: new AlwaysOnSampler() })
  }
}

function setup(config: NonNullable<ReturnType<typeof telemetryConfig>>, env: Readonly<Record<string, string | undefined>>) {
  const labels: Attributes = { 'service.name': 'web', 'service.instance.id': randomUUID() }
  const safeLabel = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
  for (const attribute of env.OTEL_RESOURCE_ATTRIBUTES?.split(',') ?? []) {
    const [key, value] = attribute.split('=')
    if (key && value && safeLabel.test(value) &&
      ['service.namespace', 'service.version', 'deployment.environment.name'].includes(key)) {
      labels[key] = value
    }
  }
  if (env.OTEL_SERVICE_NAME && safeLabel.test(env.OTEL_SERVICE_NAME)) {
    labels['service.name'] = env.OTEL_SERVICE_NAME
  }

  const resource = resourceFromAttributes(labels)
  const interval = Number(env.OTEL_METRIC_EXPORT_INTERVAL || 15_000)
  // An explicitly supplied direct agent avoids environment proxy egress.
  // The node OTLP transport uses http.request, which never follows redirects.
  const httpAgentOptions = config.sovereign
    ? (protocol: string) => protocol === 'https:'
      ? new HttpsAgent({ keepAlive: true })
      : new HttpAgent({ keepAlive: true })
    : undefined
  const tracerProvider = new TracerProvider({
    resource,
    sampler: sampler(env),
    spanProcessors: [new BatchSpanProcessor({
      exporter: new OTLPTraceExporter({ url: config.traces, timeoutMillis: exportTimeoutMs, httpAgentOptions }),
      maxQueueSize: 512,
      maxExportBatchSize: 128,
      exportTimeoutMillis: exportTimeoutMs,
    })],
  })
  const meterProvider = new MeterProvider({
    resource,
    readers: [new PeriodicExportingMetricReader({
      exporter: new OTLPMetricExporter({ url: config.metrics, timeoutMillis: exportTimeoutMs, httpAgentOptions }),
      exportIntervalMillis: Number.isFinite(interval) ? Math.min(300_000, Math.max(5_000, interval)) : 15_000,
      exportTimeoutMillis: exportTimeoutMs,
    })],
  })
  const meter = meterProvider.getMeter(scope)
  const shutdown = () => Promise.allSettled([tracerProvider.shutdown(), meterProvider.shutdown()])
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
  return {
    config,
    tracer: tracerProvider.getTracer(scope),
    requests: meter.createHistogram('http.server.request.duration', {
      unit: 's',
      advice: { explicitBucketBoundaries: [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 10, 30, 60, 120, 300] },
    }),
    rateRejections: meter.createCounter('ldk.rate_limit.rejections', { unit: '{request}' }),
  }
}

type Telemetry = ReturnType<typeof setup>
// Next's instrumentation hook and route bundles can load separate module copies.
const state = globalThis as typeof globalThis & { __ldkWebTelemetry?: Telemetry | null }

export function initializeTelemetry(): void {
  if (state.__ldkWebTelemetry !== undefined) return
  const config = telemetryConfig(process.env)
  state.__ldkWebTelemetry = null
  if (!config) return
  try {
    state.__ldkWebTelemetry = setup(config, process.env)
  } catch {
    console.warn('[observability] web telemetry initialization failed')
  }
}

export function observabilityState() {
  const config = state.__ldkWebTelemetry?.config
  return { enabled: Boolean(config), health: config?.health ?? null }
}

export function currentTraceId(): string | undefined {
  const context = requestContext.getStore()
  const span = context && trace.getSpanContext(context)
  return span && (span.traceFlags & TraceFlags.SAMPLED) ? span.traceId : undefined
}

export function internalTraceHeaders(): Record<string, string> {
  const headers: Record<string, string> = {}
  const context = requestContext.getStore()
  if (context) traceContext.inject(context, headers, {
    set(carrier, key, value) {
      if (key === 'traceparent') carrier[key] = value
    },
  })
  return headers
}

export function recordRateRejection(
  scope: 'chat' | 'ingest' | 'register' | 'sign-in' | 'sign-in-failures' | 'token-exchange',
) {
  state.__ldkWebTelemetry?.rateRejections.add(1, { 'ldk.rate_limit.scope': scope }, requestContext.getStore())
}

/** Emit a structured debug log of the prompt only when `DEBUG_LOG_PROMPTS=true`. */
export function logPromptDebug(model: string, messages: ReadonlyArray<{ role: string; content: string }>) {
  if (process.env.DEBUG_LOG_PROMPTS?.toLowerCase() !== 'true') return
  process.stderr.write(
    `${JSON.stringify({ level: 'debug', event: 'chat.prompt', model, messages })}\n`,
  )
}

type Outcome = 'success' | 'error' | 'cancelled' | 'timeout'
type FinishStream = (outcome: Outcome) => void

/** Observe an app-owned route name. Chat ends the observation after persistence. */
export async function observeRoute<R extends Response>(
  request: Request | undefined,
  route: string,
  method: 'GET' | 'POST',
  handler: (finishStream: FinishStream) => Promise<R>,
  streamed = false,
): Promise<R> {
  const telemetry = state.__ldkWebTelemetry
  if (!telemetry) return handler(() => undefined)
  const started = performance.now()
  const incoming = request
    ? traceContext.extract(ROOT_CONTEXT, request.headers, {
      keys: () => ['traceparent'],
      get: (headers, key) => key === 'traceparent' ? headers.get(key) ?? undefined : undefined,
    })
    : ROOT_CONTEXT
  const attributes = { 'http.route': route, 'http.request.method': method }
  const span = telemetry.tracer.startSpan(`${method} ${route}`, {
    kind: SpanKind.SERVER,
    attributes,
  }, incoming)
  const context = trace.setSpan(incoming, span)
  let ended = false
  const finish = (status: number, outcome: Outcome) => {
    if (ended) return
    ended = true
    const result = { 'http.response.status_code': status, 'ldk.outcome': outcome }
    span.setAttributes(result)
    if (status >= 500 || outcome === 'error' || outcome === 'timeout') span.setStatus({ code: SpanStatusCode.ERROR })
    telemetry.requests.record((performance.now() - started) / 1_000, { ...attributes, ...result }, context)
    span.end()
  }
  try {
    const response = await requestContext.run(context, () => handler((outcome) => finish(200, outcome)))
    if (!(streamed && response.ok)) finish(response.status, response.status >= 500 ? 'error' : 'success')
    return response
  } catch (error) {
    finish(500, 'error')
    throw error
  }
}
