import { readRenderPipelineNow } from './config'
import type {
  FsusRenderPipelineDiagnosticEvent,
  FsusRenderPipelineDiagnosticsBuffer,
  FsusRenderPipelineDiagnosticSink,
} from './types'

const DEFAULT_DIAGNOSTICS_BUFFER_LIMIT = 128

export const createFsusRenderPipelineDiagnosticsBuffer = (
  limit = DEFAULT_DIAGNOSTICS_BUFFER_LIMIT,
): FsusRenderPipelineDiagnosticsBuffer => {
  const normalizedLimit = Math.max(
    1,
    Math.floor(
      typeof limit === 'number' && Number.isFinite(limit)
        ? limit
        : DEFAULT_DIAGNOSTICS_BUFFER_LIMIT,
    ),
  )
  // O(1) fixed-capacity circular ring buffer (eliminates O(limit) splice(0, 1) shift on every emit)
  const ring = new Array<FsusRenderPipelineDiagnosticEvent>(normalizedLimit)
  let head = 0
  let count = 0

  return {
    clear: () => {
      head = 0
      count = 0
    },
    push: (event) => {
      if (count < normalizedLimit) {
        ring[(head + count) % normalizedLimit] = event
        count += 1
      } else {
        ring[head] = event
        head = (head + 1) % normalizedLimit
      }
    },
    snapshot: () => {
      if (count === 0) return []
      const out = new Array<FsusRenderPipelineDiagnosticEvent>(count)
      for (let i = 0; i < count; i += 1) {
        out[i] = ring[(head + i) % normalizedLimit]!
      }
      return out
    },
  }
}

export const createFsusRenderPipelineDiagnosticsHub = (
  limit = DEFAULT_DIAGNOSTICS_BUFFER_LIMIT,
) => {
  const buffer = createFsusRenderPipelineDiagnosticsBuffer(limit)
  const sinks = new Set<FsusRenderPipelineDiagnosticSink>()
  let cachedSinks: FsusRenderPipelineDiagnosticSink[] | null = null

  const emit = (event: FsusRenderPipelineDiagnosticEvent) => {
    const normalized =
      event.timestamp !== undefined
        ? event
        : { timestamp: readRenderPipelineNow(), ...event }
    buffer.push(normalized)
    if (sinks.size > 0) {
      if (cachedSinks === null) cachedSinks = Array.from(sinks)
      for (let i = 0; i < cachedSinks.length; i += 1) {
        cachedSinks[i]!(normalized)
      }
    }
  }

  const registerSink = (sink: FsusRenderPipelineDiagnosticSink) => {
    sinks.add(sink)
    cachedSinks = null
    return () => {
      sinks.delete(sink)
      cachedSinks = null
    }
  }

  const clear = () => {
    buffer.clear()
    sinks.clear()
    cachedSinks = null
  }

  return {
    clear,
    emit,
    registerSink,
    snapshot: () => buffer.snapshot(),
  }
}

const defaultDiagnosticBuffer = /*#__PURE__*/ createFsusRenderPipelineDiagnosticsBuffer(
  DEFAULT_DIAGNOSTICS_BUFFER_LIMIT,
)
const defaultDiagnosticSinks = /*#__PURE__*/ new Set<FsusRenderPipelineDiagnosticSink>()
let cachedDefaultSinks: FsusRenderPipelineDiagnosticSink[] | null = null

export const emitDefaultFsusRenderPipelineDiagnostic = (
  event: FsusRenderPipelineDiagnosticEvent,
) => {
  const normalized =
    event.timestamp !== undefined
      ? event
      : { timestamp: readRenderPipelineNow(), ...event }
  defaultDiagnosticBuffer.push(normalized)
  if (defaultDiagnosticSinks.size > 0) {
    if (cachedDefaultSinks === null) cachedDefaultSinks = Array.from(defaultDiagnosticSinks)
    for (let i = 0; i < cachedDefaultSinks.length; i += 1) {
      cachedDefaultSinks[i]!(normalized)
    }
  }
}

export const registerFsusRenderPipelineDiagnosticSink = (
  sink: FsusRenderPipelineDiagnosticSink,
) => {
  defaultDiagnosticSinks.add(sink)
  cachedDefaultSinks = null
  return () => {
    defaultDiagnosticSinks.delete(sink)
    cachedDefaultSinks = null
  }
}

export const getFsusRenderPipelineDiagnosticsSnapshot = () =>
  defaultDiagnosticBuffer.snapshot()

export const clearFsusRenderPipelineDiagnostics = () => {
  defaultDiagnosticBuffer.clear()
  defaultDiagnosticSinks.clear()
  cachedDefaultSinks = null
}
