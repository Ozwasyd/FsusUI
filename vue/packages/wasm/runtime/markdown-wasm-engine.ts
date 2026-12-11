import type { MarkdownRuntimeErrorCode } from '../markdown-runtime-error'
import { loadEmscriptenModule } from './emscripten'
import { resolveMarkdownAsset, type MarkdownAssetKind } from './assets'
import { decodeUtf8, encodeUtf8Into } from './utf8'
import {
  MARKDOWN_RENDER_PARSER,
  MARKDOWN_RENDERER_VERSION,
  normalizeMarkdownSource,
  resolveMarkdownSourceIdentityFromHash,
  resolveMarkdownSourceIdentityFromNormalized,
  type MarkdownRenderChunk,
  type MarkdownRenderChunkKind,
  type MarkdownRenderFeature,
  type MarkdownRenderMetadata,
  type MarkdownRenderMode,
  type MarkdownRenderPlaceholder,
  type MarkdownRenderRequest,
  type MarkdownRenderTimings,
  type MarkdownSafeHtml,
} from '../markdown'
import {
  authorizeMarkdownRuntimeResult,
  authorizePreSealedMarkdownRuntimeResult,
  createMarkdownRuntimeError,
  type MarkdownRuntimeChunkResult,
  type MarkdownRuntimeHtmlResult,
  type MarkdownRuntimeKind,
  type MarkdownRuntimeRenderResult,
  type MarkdownRuntimeSummaryResult,
} from './markdown-result-authority'

type MarkdownModule = {
  HEAPU8: Uint8Array
  HEAPU32?: Uint32Array
  memory?: WebAssembly.Memory
  _markdown_render?: (
    ptr: number,
    len: number,
    allowLatex: number,
    allowMermaid: number,
    argumentCount: number,
  ) => number
  _markdown_render_profile?: (
    ptr: number,
    len: number,
    allowLatex: number,
    allowMermaid: number,
    payloadMode: number,
    argumentCount: number,
  ) => number
  _markdown_get_last_html_ptr?: () => number
  _markdown_get_last_html_len?: () => number
  _markdown_get_last_error_ptr?: () => number
  _markdown_get_last_error_len?: () => number
  _markdown_get_last_error_code?: () => number
  _markdown_get_last_features_ptr?: () => number
  _markdown_get_last_features_len?: () => number
  _markdown_get_last_placeholders_ptr?: () => number
  _markdown_get_last_placeholders_len?: () => number
  _markdown_get_last_chunks_ptr?: () => number
  _markdown_get_last_chunks_len?: () => number
  _markdown_get_last_renderer_version_ptr?: () => number
  _markdown_get_last_renderer_version_len?: () => number
  _markdown_get_last_metadata_ptr?: () => number
  _markdown_get_last_metadata_len?: () => number
  _markdown_alloc_buffer?: (size: number) => number
  _markdown_free_buffer?: (ptr: number) => void
  // Compact binary side-channel exports (optional for test mocks)
  _markdown_get_last_features_mask?: () => number
  _markdown_get_last_meta_ints_ptr?: () => number
  _markdown_get_last_chunks_meta_ptr?: () => number
  _markdown_get_last_chunks_meta_len?: () => number
  _markdown_get_last_chunks_utf16_ptr?: () => number
  _markdown_get_last_source_hash?: () => number
  _markdown_get_last_placeholders_meta_ptr?: () => number
  _markdown_get_last_placeholders_meta_len?: () => number
}

type MarkdownModuleFactoryResult = MarkdownModule & Record<string, unknown>

const FEATURE_ORDER: readonly MarkdownRenderFeature[] = [
  'code_block',
  'latex',
  'mermaid',
  'table',
  'image',
  'heading',
  'link',
  'emphasis',
  'footnote',
]

const RENDER_MODE_ORDER: readonly MarkdownRenderMode[] = [
  'article',
  'about',
  'preview',
  'editor',
]

const CHUNK_KIND_ORDER: readonly MarkdownRenderChunkKind[] = [
  'heading',
  'code',
  'paragraph',
  'list',
  'table',
  'blockquote',
  'footnotes',
  'rule',
  'mermaid',
  'latex',
  'generated',
]

const PLACEHOLDER_KIND_ORDER: readonly MarkdownRenderPlaceholder['kind'][] = [
  'latex_inline',
  'latex_block',
  'mermaid_block',
]
const PLACEHOLDER_TOKEN_ORDER: readonly string[] = [
  'latex-inline',
  'latex-block',
  'mermaid',
]
const PLACEHOLDER_LABEL_ORDER: readonly string[] = [
  'LaTeX 行内公式将在 Wasm 渲染器中占位',
  'LaTeX 块公式将在 Wasm 渲染器中占位',
  'Mermaid 图表将在 Wasm 渲染器中占位',
]
const EMPTY_FROZEN_PLACEHOLDERS: readonly MarkdownRenderPlaceholder[] =
  Object.freeze([])

let runtimeModule: MarkdownModuleFactoryResult | null = null
let runtimePromise: Promise<{
  module: MarkdownModuleFactoryResult | null
  engine: MarkdownRuntimeKind
}> | null = null
let runtimeEngine: MarkdownRuntimeKind = 'UNKNOWN'
let cachedRendererVersionModule: MarkdownModuleFactoryResult | null = null
let cachedRendererVersion = ''

// Persistent reusable input buffer per loaded WASM module (zero malloc/free per render)
let inputBufferModule: MarkdownModuleFactoryResult | null = null
let inputBufferPtr = 0
let inputBufferCap = 0

function supportsSimdMarkdown(): boolean {
  try {
    const simdProbe = new Uint8Array([
      0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10,
      1, 8, 0, 65, 0, 253, 15, 253, 98, 11,
    ])
    return WebAssembly.validate(simdProbe)
  } catch {
    return false
  }
}

function resolveMarkdownAssetKind(): MarkdownAssetKind {
  return supportsSimdMarkdown() ? 'simd' : 'basic'
}

function pickExport<T>(raw: Record<string, unknown>, ...names: string[]): T {
  for (const name of names) {
    const direct = raw[name]
    if (direct) {
      return direct as T
    }

    const underscored = raw[`_${name}`]
    if (underscored) {
      return underscored as T
    }
  }

  throw createMarkdownRuntimeError(
    'invariant',
    `wasm_export_missing:${names[0] ?? 'unknown'}`,
  )
}

function pickOptionalExport<T>(
  raw: Record<string, unknown>,
  name: string,
): T | undefined {
  const direct = raw[name]
  if (direct) return direct as T
  const underscored = raw[`_${name}`]
  if (underscored) return underscored as T
  return undefined
}

function mapMarkdownErrorCode(
  code: number,
  fallback: string,
): MarkdownRuntimeErrorCode {
  switch (code) {
    case 1:
      return 'protocol'
    default:
      if (fallback.includes('source') || fallback.includes('input')) {
        return 'protocol'
      }
      return 'infra'
  }
}

export async function initMarkdownRuntimeModule(): Promise<{
  module: MarkdownModuleFactoryResult | null
  engine: MarkdownRuntimeKind
}> {
  if (runtimeModule) {
    return { module: runtimeModule, engine: runtimeEngine }
  }

  if (!runtimePromise) {
    runtimePromise = (async () => {
      const assetKind = resolveMarkdownAssetKind()
      const engine: MarkdownRuntimeKind =
        assetKind === 'simd' ? 'SIMD-128' : 'SCALAR-BASIC'
      const asset = resolveMarkdownAsset(assetKind)
      const module = await loadEmscriptenModule<MarkdownModuleFactoryResult>(
        asset.moduleUrl,
        'createMarkdownModule',
        asset.wasmUrl,
      )

      if (!module) {
        return { module: null, engine }
      }

      const raw = module as unknown as Record<string, unknown>
      runtimeModule = module
      const bindExport = (suffix: string, fallback?: string) => {
        const primary = `markdown_${suffix}`
        runtimeModule![`_${primary}`] = fallback
          ? pickExport(raw, primary, fallback)
          : pickExport(raw, primary)
      }
      bindExport('render', 'render_markdown')
      bindExport('render_profile')
      for (const name of [
        'alloc_buffer',
        'free_buffer',
        'get_last_error_code',
      ]) {
        bindExport(name, name)
      }
      for (const field of [
        'html',
        'error',
        'features',
        'placeholders',
        'chunks',
        'renderer_version',
        'metadata',
      ]) {
        for (const kind of ['ptr', 'len']) {
          const getter = `get_last_${field}_${kind}`
          bindExport(getter, getter)
        }
      }
      for (const opt of [
        'markdown_get_last_features_mask',
        'markdown_get_last_meta_ints_ptr',
        'markdown_get_last_chunks_meta_ptr',
        'markdown_get_last_chunks_meta_len',
        'markdown_get_last_chunks_utf16_ptr',
        'markdown_get_last_source_hash',
        'markdown_get_last_placeholders_meta_ptr',
        'markdown_get_last_placeholders_meta_len',
      ]) {
        const fn = pickOptionalExport(raw, opt)
        if (fn) {
          runtimeModule![`_${opt}`] = fn
        }
      }
      cachedRendererVersionModule = null
      cachedRendererVersion = ''
      runtimeEngine = engine

      return { module: runtimeModule, engine }
    })().catch(() => ({
      module: null,
      engine: 'UNKNOWN' as MarkdownRuntimeKind,
    }))
  }

  return await runtimePromise
}

function getHeapBuffer(module: MarkdownModuleFactoryResult): ArrayBuffer | null {
  return (module.memory?.buffer ?? module.HEAPU8?.buffer ?? null) as ArrayBuffer | null
}

function readCStringFromBuffer(
  buffer: ArrayBuffer,
  ptr: number,
  len: number,
): string {
  if (ptr <= 0 || len <= 0) {
    return ''
  }
  return decodeUtf8(new Uint8Array(buffer, ptr, len))
}

function parseStructuredTextFallback(source: string): unknown {
  let offset = 0
  const skipWhitespace = () => {
    while (/\s/u.test(source[offset] ?? '')) offset += 1
  }
  const parseValue = (): unknown => {
    skipWhitespace()
    const char = source[offset]
    if (char === '"') return parseString()
    if (char === '[') return parseArray()
    if (char === '{') return parseObject()
    if (source.startsWith('true', offset)) {
      offset += 4
      return true
    }
    if (source.startsWith('false', offset)) {
      offset += 5
      return false
    }
    if (source.startsWith('null', offset)) {
      offset += 4
      return null
    }
    return parseNumber()
  }
  const parseString = (): string => {
    offset += 1
    let value = ''
    while (offset < source.length) {
      const char = source[offset++]
      if (char === '"') return value
      if (char !== '\\') {
        value += char
        continue
      }
      const escaped = source[offset++]
      if (escaped === 'n') value += '\n'
      else if (escaped === 'r') value += '\r'
      else if (escaped === 't') value += '\t'
      else if (escaped === 'b') value += '\b'
      else if (escaped === 'f') value += '\f'
      else if (escaped === 'u') {
        value += String.fromCharCode(
          Number.parseInt(source.slice(offset, offset + 4), 16),
        )
        offset += 4
      } else {
        value += escaped
      }
    }
    throw createMarkdownRuntimeError('protocol', 'structured_string_unclosed')
  }
  const parseArray = (): unknown[] => {
    offset += 1
    const values: unknown[] = []
    skipWhitespace()
    if (source[offset] === ']') {
      offset += 1
      return values
    }
    while (offset < source.length) {
      values.push(parseValue())
      skipWhitespace()
      if (source[offset] === ']') {
        offset += 1
        return values
      }
      if (source[offset++] !== ',') {
        throw createMarkdownRuntimeError(
          'protocol',
          'structured_array_separator_invalid',
        )
      }
    }
    throw createMarkdownRuntimeError('protocol', 'structured_array_unclosed')
  }
  const parseObject = (): Record<string, unknown> => {
    offset += 1
    const value: Record<string, unknown> = {}
    skipWhitespace()
    if (source[offset] === '}') {
      offset += 1
      return value
    }
    while (offset < source.length) {
      const key = parseString()
      skipWhitespace()
      if (source[offset++] !== ':') {
        throw createMarkdownRuntimeError(
          'protocol',
          'structured_object_separator_invalid',
        )
      }
      value[key] = parseValue()
      skipWhitespace()
      if (source[offset] === '}') {
        offset += 1
        return value
      }
      if (source[offset++] !== ',') {
        throw createMarkdownRuntimeError(
          'protocol',
          'structured_object_entry_invalid',
        )
      }
      skipWhitespace()
    }
    throw createMarkdownRuntimeError('protocol', 'structured_object_unclosed')
  }
  const parseNumber = (): number => {
    const start = offset
    while (/[-+0-9.eE]/u.test(source[offset] ?? '')) offset += 1
    const value = Number(source.slice(start, offset))
    if (!Number.isFinite(value)) {
      throw createMarkdownRuntimeError('protocol', 'structured_number_invalid')
    }
    return value
  }
  const value = parseValue()
  skipWhitespace()
  if (offset !== source.length) {
    throw createMarkdownRuntimeError('protocol', 'structured_trailing_data')
  }
  return value
}

function parseStructuredText(raw: string): unknown {
  const source = raw.trim()
  if (!source) return null

  try {
    return JSON.parse(source)
  } catch {
    return parseStructuredTextFallback(source)
  }
}

function readStructured<T>(
  buffer: ArrayBuffer,
  ptr: number,
  len: number,
  fallback: T,
): T {
  const raw = readCStringFromBuffer(buffer, ptr, len)
  if (!raw) {
    return fallback
  }

  try {
    return parseStructuredText(raw) as T
  } catch {
    return fallback
  }
}

function decodeFeaturesFromMask(mask: number): MarkdownRenderFeature[] {
  const features: MarkdownRenderFeature[] = []
  for (let i = 0; i < FEATURE_ORDER.length; i += 1) {
    if ((mask & (1 << i)) !== 0) {
      features.push(FEATURE_ORDER[i]!)
    }
  }
  return features
}

function ensurePersistentInputBuffer(
  module: MarkdownModuleFactoryResult,
  alloc: (size: number) => number,
  free: (ptr: number) => void,
  requiredBytes: number,
): number {
  const minBytes = requiredBytes > 64 ? requiredBytes : 64
  if (
    inputBufferModule === module &&
    inputBufferPtr > 0 &&
    inputBufferCap >= minBytes
  ) {
    return inputBufferPtr
  }
  if (inputBufferModule === module && inputBufferPtr > 0) {
    free(inputBufferPtr)
    inputBufferPtr = 0
    inputBufferCap = 0
  }
  let cap = 256
  while (cap < minBytes) cap *= 2
  const ptr = alloc(cap)
  if (ptr <= 0) {
    return 0
  }
  inputBufferModule = module
  inputBufferPtr = ptr
  inputBufferCap = cap
  return ptr
}

const now: () => number =
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? () => performance.now()
    : () => Date.now()

const roundMs = (value: number) => Math.round(value * 100) / 100

type MutableMarkdownRenderTimings = {
  -readonly [TKey in keyof MarkdownRenderTimings]: MarkdownRenderTimings[TKey]
}

const createTimings = (): MutableMarkdownRenderTimings => ({
  initMs: 0,
  encodeMs: 0,
  wasmRenderMs: 0,
  readHtmlMs: 0,
  readFeaturesMs: 0,
  readPlaceholdersMs: 0,
  readMetadataMs: 0,
  totalMs: 0,
})

const finalizeTimings = (
  timings: MutableMarkdownRenderTimings,
  startedAt: number,
): MarkdownRenderTimings => {
  timings.totalMs = roundMs(now() - startedAt)
  timings.initMs = roundMs(timings.initMs)
  timings.encodeMs = roundMs(timings.encodeMs)
  timings.wasmRenderMs = roundMs(timings.wasmRenderMs)
  timings.readHtmlMs = roundMs(timings.readHtmlMs)
  timings.readFeaturesMs = roundMs(timings.readFeaturesMs)
  timings.readPlaceholdersMs = roundMs(timings.readPlaceholdersMs)
  timings.readMetadataMs = roundMs(timings.readMetadataMs)
  return timings
}

type MarkdownResultByMode = {
  'html-only': MarkdownRuntimeHtmlResult
  summary: MarkdownRuntimeSummaryResult
  'full-result': MarkdownRuntimeRenderResult
  chunks: MarkdownRuntimeChunkResult
}

type MarkdownPayloadMode = keyof MarkdownResultByMode
const payloadModeToWasmMode = (mode: MarkdownPayloadMode) => {
  if (mode === 'chunks') return 3
  if (mode === 'html-only') return 2
  if (mode === 'summary') return 1
  return 0
}

const buildDefaultMetadata = (
  payload: MarkdownRenderRequest,
  source: string,
  features: readonly MarkdownRenderFeature[],
  placeholderCount: number,
  rendererVersion: string,
): MarkdownRenderMetadata => ({
  mode: payload.mode ?? 'article',
  baseUrl: payload.baseUrl ?? null,
  allowLatex: payload.allowLatex !== false,
  allowMermaid: payload.allowMermaid !== false,
  sourceLength: source.length,
  featureCount: features.length,
  placeholderCount,
  rendererVersion,
})

export function renderMarkdownPayloadWithRuntime<
  Mode extends MarkdownPayloadMode,
>(
  request: MarkdownRenderRequest | string,
  payloadMode: Mode,
): Promise<MarkdownResultByMode[Mode] | null>
export async function renderMarkdownPayloadWithRuntime(
  request: MarkdownRenderRequest | string,
  payloadMode: MarkdownPayloadMode,
): Promise<MarkdownResultByMode[MarkdownPayloadMode] | null> {
  const startedAt = now()
  const timings = createTimings()
  const payload = typeof request === 'string' ? { source: request } : request
  const source = normalizeMarkdownSource(payload.source)

  const initStartedAt = now()
  const { module, engine } = runtimeModule
    ? { module: runtimeModule, engine: runtimeEngine }
    : await initMarkdownRuntimeModule()
  timings.initMs = now() - initStartedAt

  if (!module) {
    return null
  }

  const alloc = module._markdown_alloc_buffer
  const free = module._markdown_free_buffer
  const render = module._markdown_render_profile ?? module._markdown_render
  const getHtmlPtr = module._markdown_get_last_html_ptr
  const getHtmlLen = module._markdown_get_last_html_len
  const getErrorPtr = module._markdown_get_last_error_ptr
  const getErrorLen = module._markdown_get_last_error_len
  const getErrorCode = module._markdown_get_last_error_code
  const getFeaturesPtr = module._markdown_get_last_features_ptr
  const getFeaturesLen = module._markdown_get_last_features_len
  const getPlaceholdersPtr = module._markdown_get_last_placeholders_ptr
  const getPlaceholdersLen = module._markdown_get_last_placeholders_len
  const getChunksPtr = module._markdown_get_last_chunks_ptr
  const getChunksLen = module._markdown_get_last_chunks_len
  const getRendererVersionPtr = module._markdown_get_last_renderer_version_ptr
  const getRendererVersionLen = module._markdown_get_last_renderer_version_len
  const getMetadataPtr = module._markdown_get_last_metadata_ptr
  const getMetadataLen = module._markdown_get_last_metadata_len

  if (
    !alloc ||
    !free ||
    !render ||
    !getHtmlPtr ||
    !getHtmlLen ||
    !getErrorPtr ||
    !getErrorLen ||
    !getErrorCode ||
    !getFeaturesPtr ||
    !getFeaturesLen ||
    !getPlaceholdersPtr ||
    !getPlaceholdersLen ||
    !getChunksPtr ||
    !getChunksLen ||
    !getRendererVersionPtr ||
    !getRendererVersionLen ||
    !getMetadataPtr ||
    !getMetadataLen
  ) {
    return null
  }

  const encodeStartedAt = now()
  // Worst-case UTF-8 expansion from UTF-16 is 3 bytes per code unit
  const maxEncodedBytes = source.length * 3
  const ptr = ensurePersistentInputBuffer(module, alloc, free, maxEncodedBytes)
  if (ptr <= 0) {
    return null
  }

  const encodeHeap = getHeapBuffer(module)
  if (!encodeHeap) {
    return null
  }
  const destView = new Uint8Array(encodeHeap, ptr, inputBufferCap)
  const writtenBytes = encodeUtf8Into(source, destView)
  timings.encodeMs = now() - encodeStartedAt

  const renderStartedAt = now()
  let ok: number | undefined
  const usedProfileAlreadyNorm = render === module._markdown_render_profile
  try {
    ok = usedProfileAlreadyNorm
      ? module._markdown_render_profile!(
          ptr,
          writtenBytes,
          payload.allowLatex === false ? 0 : 1,
          payload.allowMermaid === false ? 0 : 1,
          payloadModeToWasmMode(payloadMode) | 0x100,
          5,
        )
      : module._markdown_render?.(
          ptr,
          writtenBytes,
          payload.allowLatex === false ? 0 : 1,
          payload.allowMermaid === false ? 0 : 1,
          4,
        )
  } catch (error) {
    if (error instanceof WebAssembly.RuntimeError) {
      runtimeModule = null
      runtimePromise = null
      runtimeEngine = 'UNKNOWN'
      inputBufferModule = null
      inputBufferPtr = 0
      inputBufferCap = 0
      cachedRendererVersionModule = null
      cachedRendererVersion = ''
    }
    throw error
  }
  timings.wasmRenderMs = now() - renderStartedAt

  const heapBuffer = getHeapBuffer(module)
  if (!heapBuffer) {
    return null
  }
  if (ok !== 1) {
    const error = readCStringFromBuffer(heapBuffer, getErrorPtr(), getErrorLen())
    if (error) {
      throw createMarkdownRuntimeError(
        mapMarkdownErrorCode(getErrorCode(), error),
        `markdown_wasm_render_failed:${error}`,
      )
    }
    return null
  }

  const htmlStartedAt = now()
  const htmlPtr = getHtmlPtr()
  const htmlLen = getHtmlLen()
  const html = readCStringFromBuffer(heapBuffer, htmlPtr, htmlLen)
  timings.readHtmlMs = now() - htmlStartedAt

  const metadataStartedAt = now()
  let rendererVersion: string
  if (cachedRendererVersionModule === module && cachedRendererVersion) {
    rendererVersion = cachedRendererVersion
  } else {
    rendererVersion =
      readCStringFromBuffer(
        heapBuffer,
        getRendererVersionPtr(),
        getRendererVersionLen(),
      ) || MARKDOWN_RENDERER_VERSION
    cachedRendererVersionModule = module
    cachedRendererVersion = rendererVersion
  }
  timings.readMetadataMs = now() - metadataStartedAt

  let sourceIdentity: string
  if (
    usedProfileAlreadyNorm &&
    typeof module._markdown_get_last_source_hash === 'function'
  ) {
    const srcHash = module._markdown_get_last_source_hash()
    sourceIdentity =
      srcHash !== 0 || source.length === 0
        ? resolveMarkdownSourceIdentityFromHash(
            srcHash,
            source.length,
            payload,
          )
        : resolveMarkdownSourceIdentityFromNormalized(source, payload)
  } else {
    sourceIdentity = resolveMarkdownSourceIdentityFromNormalized(
      source,
      payload,
    )
  }

  if (payloadMode === 'html-only') {
    return authorizePreSealedMarkdownRuntimeResult({
      html: html as MarkdownSafeHtml,
      parser: MARKDOWN_RENDER_PARSER,
      rawSource: payload.source,
      normalizedSource: source,
      sourceIdentity,
      engine,
      rendererVersion,
      timings: Object.freeze(finalizeTimings(timings, startedAt)),
    })
  }

  const featuresStartedAt = now()
  const features: readonly MarkdownRenderFeature[] = Object.freeze(
    module._markdown_get_last_features_mask
      ? decodeFeaturesFromMask(module._markdown_get_last_features_mask())
      : readStructured<MarkdownRenderFeature[]>(
          heapBuffer,
          getFeaturesPtr(),
          getFeaturesLen(),
          [],
        ),
  )
  timings.readFeaturesMs = now() - featuresStartedAt

  const metadataReadStartedAt = now()
  let metadata: MarkdownRenderMetadata
  if (module._markdown_get_last_meta_ints_ptr) {
    const metaPtr = module._markdown_get_last_meta_ints_ptr()
    const metaInts = new Uint32Array(heapBuffer, metaPtr, 8)
    metadata = Object.freeze({
      mode: RENDER_MODE_ORDER[metaInts[0]!] ?? 'article',
      baseUrl: '',
      allowLatex: metaInts[1] !== 0,
      allowMermaid: metaInts[2] !== 0,
      sourceLength: metaInts[3]!,
      sourceLineCount: metaInts[4]!,
      normalizedSourceLength: metaInts[5]!,
      featureCount: metaInts[6]!,
      placeholderCount: metaInts[7]!,
      rendererVersion,
    })
  } else {
    metadata = Object.freeze(
      readStructured<MarkdownRenderMetadata>(
        heapBuffer,
        getMetadataPtr(),
        getMetadataLen(),
        buildDefaultMetadata(payload, source, features, 0, rendererVersion),
      ),
    )
  }
  timings.readMetadataMs += now() - metadataReadStartedAt

  if (payloadMode === 'summary') {
    return authorizePreSealedMarkdownRuntimeResult({
      html: html as MarkdownSafeHtml,
      parser: MARKDOWN_RENDER_PARSER,
      rawSource: payload.source,
      normalizedSource: source,
      sourceIdentity,
      engine,
      features,
      metadata,
      rendererVersion,
      timings: Object.freeze(finalizeTimings(timings, startedAt)),
    })
  }

  const placeholdersStartedAt = now()
  let placeholders: readonly MarkdownRenderPlaceholder[]
  if (payloadMode === 'chunks') {
    placeholders = EMPTY_FROZEN_PLACEHOLDERS
  } else if (
    module._markdown_get_last_placeholders_meta_ptr &&
    module._markdown_get_last_placeholders_meta_len
  ) {
    const phMetaLen = module._markdown_get_last_placeholders_meta_len()
    const phCount = (phMetaLen / 9) | 0
    if (phCount === 0) {
      placeholders = EMPTY_FROZEN_PLACEHOLDERS
    } else {
      const phPtr = module._markdown_get_last_placeholders_meta_ptr()
      const phInts = new Uint32Array(heapBuffer, phPtr, phMetaLen)
      const list = new Array<MarkdownRenderPlaceholder>(phCount)
      for (let i = 0; i < phCount; i += 1) {
        const base = i * 9
        const kindIdx = phInts[base]!
        const srcPtr = phInts[base + 7]!
        const srcLen = phInts[base + 8]!
        list[i] = Object.freeze({
          kind: PLACEHOLDER_KIND_ORDER[kindIdx] ?? 'latex_inline',
          token: PLACEHOLDER_TOKEN_ORDER[kindIdx] ?? 'latex-inline',
          label: PLACEHOLDER_LABEL_ORDER[kindIdx] ?? '',
          source: readCStringFromBuffer(heapBuffer, srcPtr, srcLen),
          line: phInts[base + 1]!,
          column: phInts[base + 2]!,
          endLine: phInts[base + 3]!,
          endColumn: phInts[base + 4]!,
          startOffset: phInts[base + 5]!,
          endOffset: phInts[base + 6]!,
        })
      }
      placeholders = Object.freeze(list)
    }
  } else {
    const parsedPh = readStructured<MarkdownRenderPlaceholder[]>(
      heapBuffer,
      getPlaceholdersPtr(),
      getPlaceholdersLen(),
      [],
    )
    for (let i = 0; i < parsedPh.length; i += 1) {
      Object.freeze(parsedPh[i])
    }
    placeholders = Object.freeze(parsedPh)
  }
  timings.readPlaceholdersMs = now() - placeholdersStartedAt

  if (payloadMode === 'chunks') {
    let chunks: readonly MarkdownRenderChunk[]
    if (
      module._markdown_get_last_chunks_meta_ptr &&
      module._markdown_get_last_chunks_meta_len
    ) {
      const metaLen = module._markdown_get_last_chunks_meta_len()
      const chunkCount = metaLen >>> 2
      const chunkList = new Array<MarkdownRenderChunk>(chunkCount)
      if (chunkCount > 0) {
        const metaPtr = module._markdown_get_last_chunks_meta_ptr()
        const meta = new Uint32Array(heapBuffer, metaPtr, metaLen)
        const htmlIsAscii = html.length === htmlLen
        const utf16Ptr =
          !htmlIsAscii && module._markdown_get_last_chunks_utf16_ptr
            ? module._markdown_get_last_chunks_utf16_ptr()
            : 0
        const utf16Offsets = utf16Ptr
          ? new Uint32Array(heapBuffer, utf16Ptr, chunkCount << 1)
          : null
        for (let i = 0; i < chunkCount; i += 1) {
          const base = i << 2
          const kindCode = meta[base]!
          const estimatedSize = meta[base + 1]!
          const start = meta[base + 2]!
          const end = meta[base + 3]!
          const chunkHtml = htmlIsAscii
            ? html.slice(start, end)
            : utf16Offsets
              ? html.slice(utf16Offsets[i << 1]!, utf16Offsets[(i << 1) + 1]!)
              : readCStringFromBuffer(heapBuffer, htmlPtr + start, end - start)
          chunkList[i] = Object.freeze({
            key: `md-${i}-${start}`,
            kind: CHUNK_KIND_ORDER[kindCode] ?? 'generated',
            html: chunkHtml as MarkdownSafeHtml,
            estimatedSize,
            htmlStartOffset: start,
            htmlEndOffset: end,
          })
        }
      }
      chunks = Object.freeze(chunkList)
    } else {
      const parsedChunks = readStructured<MarkdownRenderChunk[]>(
        heapBuffer,
        getChunksPtr(),
        getChunksLen(),
        [],
      )
      for (let i = 0; i < parsedChunks.length; i += 1) {
        Object.freeze(parsedChunks[i])
      }
      chunks = Object.freeze(parsedChunks)
    }

    return authorizePreSealedMarkdownRuntimeResult({
      html: html as MarkdownSafeHtml,
      parser: MARKDOWN_RENDER_PARSER,
      rawSource: payload.source,
      normalizedSource: source,
      sourceIdentity,
      features,
      placeholders,
      rendererVersion,
      metadata,
      chunks,
      engine,
      timings: Object.freeze(finalizeTimings(timings, startedAt)),
    })
  }

  return authorizePreSealedMarkdownRuntimeResult({
    html: html as MarkdownSafeHtml,
    parser: MARKDOWN_RENDER_PARSER,
    rawSource: payload.source,
    normalizedSource: source,
    sourceIdentity,
    features,
    placeholders,
    rendererVersion,
    metadata,
    engine,
    timings: Object.freeze(finalizeTimings(timings, startedAt)),
  })
}
void authorizeMarkdownRuntimeResult
