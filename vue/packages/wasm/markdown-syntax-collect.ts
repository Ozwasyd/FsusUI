import { readNodeWasmBinary } from './runtime/emscripten'
import { markdownSyntaxCollectWasmBase64 } from './markdown/syntax-collect.generated'

export interface MarkdownParserSyntaxRange {
  readonly start: number
  readonly end: number
}

export type MarkdownParserTableAlignment =
  | 'none'
  | 'left'
  | 'center'
  | 'right'

export interface MarkdownParserTableRow {
  readonly start: number
  readonly end: number
  readonly cells: readonly MarkdownParserSyntaxRange[]
}

export interface MarkdownParserSyntaxNode {
  readonly kind: string
  readonly start: number
  readonly end: number
  readonly status: 'valid' | 'malformed'
  readonly diagnosticCode: string | null
  readonly contentRanges: readonly MarkdownParserSyntaxRange[]
  readonly markerRanges: readonly MarkdownParserSyntaxRange[]
  readonly parentStart?: number
  readonly parentEnd?: number
  readonly children?: readonly MarkdownParserSyntaxRange[]
  readonly tableRows?: readonly MarkdownParserTableRow[]
  readonly tableSeparatorRow?: number
  readonly tableAlignments?: readonly MarkdownParserTableAlignment[]
}

type SyntaxCollectExports = {
  memory: WebAssembly.Memory
  markdown_syntax_alloc: (size: number) => number
  markdown_syntax_free: (pointer: number) => void
  markdown_syntax_collect: (pointer: number, length: number) => number
  markdown_syntax_json_ptr: () => number
  markdown_syntax_json_len: () => number
  markdown_syntax_kinds_json_ptr: () => number
  markdown_syntax_kinds_json_len: () => number
  markdown_syntax_tape_ptr?: () => number
  markdown_syntax_tape_len?: () => number
  markdown_anchor_owners_collect?: (pointer: number, length: number) => number
  markdown_anchor_owners_ptr?: () => number
  markdown_anchor_owners_len?: () => number
  _initialize?: () => void
}

const ANCHOR_OWNER_KIND_TABLE: Record<number, string> = {
  1: 'paragraph',
  2: 'unbound-list',
  4: 'quote',
  5: 'table',
  8: 'code',
}

const wasmImports = {
  env: {
    emscripten_notify_memory_growth: () => undefined,
  },
  wasi_snapshot_preview1: {
    fd_close: () => 0,
    fd_seek: () => 0,
    fd_write: () => 0,
  },
}

const UTF8_ENCODER = new TextEncoder()
const UTF8_DECODER = new TextDecoder()

const DIAG_CODES: readonly (string | null)[] = [
  null,
  'unclosed-explicit-paragraph',
  'unclosed-mermaid',
  'unclosed-code-fence',
  'unclosed-latex',
  'malformed-syntax',
]

const TABLE_ALIGNMENTS: readonly MarkdownParserTableAlignment[] = [
  'none',
  'left',
  'center',
  'right',
]

const BASE64_LUT = /*#__PURE__*/ (() => {
  const lut = new Int8Array(128).fill(-1)
  const alphabet =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  for (let i = 0; i < alphabet.length; i += 1) {
    lut[alphabet.charCodeAt(i)] = i
  }
  return lut
})()

let cachedExports: SyntaxCollectExports | undefined
let cachedSyntaxKinds: readonly string[] | undefined
let persistentInputPtr = 0
let persistentInputCap = 0

const decodeBase64 = (value: string): Uint8Array => {
  const fromBase64 = (
    Uint8Array as unknown as { fromBase64?: (input: string) => Uint8Array }
  ).fromBase64
  if (typeof fromBase64 === 'function') {
    return fromBase64(value)
  }
  const len = value.length
  const decodedLength =
    Math.floor((len * 3) / 4) -
    (value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0)
  const output = new Uint8Array(decodedLength)
  let outputIndex = 0
  let chunk = 0
  let chunkLength = 0

  for (let i = 0; i < len; i += 1) {
    const code = value.charCodeAt(i)
    if (code === 61) break // '='
    const digit = code < 128 ? BASE64_LUT[code]! : -1
    if (digit < 0) {
      throw new Error('markdown syntax collector embedded bytes are invalid')
    }
    chunk = (chunk << 6) | digit
    chunkLength += 6
    if (chunkLength >= 8) {
      chunkLength -= 8
      output[outputIndex++] = (chunk >> chunkLength) & 0xff
    }
  }

  if (outputIndex !== decodedLength) {
    throw new Error('markdown syntax collector embedded bytes are incomplete')
  }
  return output
}

let cachedEmbeddedWasmBytes: Uint8Array | undefined

const isMissingNodeWasmBinary = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  (error as { code?: unknown }).code === 'ENOENT'

const readSyntaxCollectWasmBytes = (wasmUrl: string): Uint8Array => {
  let nodeBytes: Uint8Array | undefined
  try {
    nodeBytes = readNodeWasmBinary(wasmUrl)
  } catch (error) {
    if (!isMissingNodeWasmBinary(error)) {
      throw error
    }
  }
  if (nodeBytes) {
    return nodeBytes
  }
  cachedEmbeddedWasmBytes ??= decodeBase64(markdownSyntaxCollectWasmBase64)
  return cachedEmbeddedWasmBytes
}

const loadSyntaxCollectExports = (): SyntaxCollectExports | null => {
  if (cachedExports) {
    return cachedExports
  }
  const moduleUrl = import.meta.url
  const wasmUrl = `${moduleUrl.slice(
    0,
    moduleUrl.lastIndexOf('/') + 1,
  )}markdown/syntax-collect.wasm`
  const wasmBytes = readSyntaxCollectWasmBytes(wasmUrl)
  const module = new WebAssembly.Module(wasmBytes as BufferSource)
  const instance = new WebAssembly.Instance(module, wasmImports)
  const exports = instance.exports as unknown as SyntaxCollectExports
  exports._initialize?.()
  cachedExports = exports
  return exports
}

const readWasmString = (
  exports: SyntaxCollectExports,
  pointer: number,
  length: number,
) =>
  UTF8_DECODER.decode(
    new Uint8Array(exports.memory.buffer, pointer, length),
  )

const ensureInputBuffer = (
  exports: SyntaxCollectExports,
  maxBytes: number,
): number => {
  const required = maxBytes > 64 ? maxBytes : 64
  if (persistentInputPtr !== 0 && persistentInputCap >= required) {
    return persistentInputPtr
  }
  if (persistentInputPtr !== 0) {
    exports.markdown_syntax_free(persistentInputPtr)
    persistentInputPtr = 0
    persistentInputCap = 0
  }
  let cap = 256
  while (cap < required) cap *= 2
  const ptr = exports.markdown_syntax_alloc(cap)
  if (ptr <= 0) {
    throw new Error('markdown syntax collector failed to allocate')
  }
  persistentInputPtr = ptr
  persistentInputCap = cap
  return ptr
}

const decodeSyntaxTape = (
  tape: Uint32Array,
  kinds: readonly string[],
): MarkdownParserSyntaxNode[] => {
  if (tape.length === 0) return []
  const nodeCount = tape[0]!
  const nodes = new Array<MarkdownParserSyntaxNode>(nodeCount)
  let pos = 1

  for (let i = 0; i < nodeCount; i += 1) {
    const kindIdx = tape[pos++]!
    const start = tape[pos++]!
    const end = tape[pos++]!
    const status: 'valid' | 'malformed' = tape[pos++]! === 1 ? 'malformed' : 'valid'
    const diagId = tape[pos++]!
    const hasParent = tape[pos++]! === 1
    const parentStart = tape[pos++]!
    const parentEnd = tape[pos++]!

    const contentCount = tape[pos++]!
    const contentRanges = new Array<MarkdownParserSyntaxRange>(contentCount)
    for (let j = 0; j < contentCount; j += 1) {
      contentRanges[j] = { start: tape[pos++]!, end: tape[pos++]! }
    }

    const markerCount = tape[pos++]!
    const markerRanges = new Array<MarkdownParserSyntaxRange>(markerCount)
    for (let j = 0; j < markerCount; j += 1) {
      markerRanges[j] = { start: tape[pos++]!, end: tape[pos++]! }
    }

    const childCount = tape[pos++]!
    const children = new Array<MarkdownParserSyntaxRange>(childCount)
    for (let j = 0; j < childCount; j += 1) {
      children[j] = { start: tape[pos++]!, end: tape[pos++]! }
    }

    const tableRowCount = tape[pos++]!
    const node: {
      kind: string
      start: number
      end: number
      status: 'valid' | 'malformed'
      diagnosticCode: string | null
      contentRanges: MarkdownParserSyntaxRange[]
      markerRanges: MarkdownParserSyntaxRange[]
      parentStart?: number
      parentEnd?: number
      children: MarkdownParserSyntaxRange[]
      tableRows?: MarkdownParserTableRow[]
      tableSeparatorRow?: number
      tableAlignments?: MarkdownParserTableAlignment[]
    } = {
      kind: kinds[kindIdx] ?? 'malformed',
      start,
      end,
      status,
      diagnosticCode: DIAG_CODES[diagId] ?? null,
      contentRanges,
      markerRanges,
      children,
    }

    if (hasParent) {
      node.parentStart = parentStart
      node.parentEnd = parentEnd
    }

    if (tableRowCount > 0) {
      node.tableSeparatorRow = tape[pos++]!
      const alignCount = tape[pos++]!
      const tableAlignments = new Array<MarkdownParserTableAlignment>(alignCount)
      for (let a = 0; a < alignCount; a += 1) {
        tableAlignments[a] = TABLE_ALIGNMENTS[tape[pos++]!] ?? 'none'
      }
      node.tableAlignments = tableAlignments

      const tableRows = new Array<MarkdownParserTableRow>(tableRowCount)
      for (let r = 0; r < tableRowCount; r += 1) {
        const rStart = tape[pos++]!
        const rEnd = tape[pos++]!
        const cellCount = tape[pos++]!
        const cells = new Array<MarkdownParserSyntaxRange>(cellCount)
        for (let c = 0; c < cellCount; c += 1) {
          cells[c] = { start: tape[pos++]!, end: tape[pos++]! }
        }
        tableRows[r] = { start: rStart, end: rEnd, cells }
      }
      node.tableRows = tableRows
    }

    nodes[i] = node
  }

  return nodes
}

export interface MarkdownParserSyntaxTape {
  readonly tape: Uint32Array
  readonly kinds: readonly string[]
  readonly diagCodes: readonly (string | null)[]
  readonly alignments: readonly MarkdownParserTableAlignment[]
  readonly isAscii: boolean
}

export const collectMarkdownSyntaxTapeFromParser = (
  source: string,
): MarkdownParserSyntaxTape | null => {
  const exports = loadSyntaxCollectExports()
  if (!exports || !exports.markdown_syntax_tape_ptr || !exports.markdown_syntax_tape_len) {
    return null
  }

  const maxBytes = source.length * 3
  const pointer = ensureInputBuffer(exports, maxBytes)
  const dest = new Uint8Array(exports.memory.buffer, pointer, persistentInputCap)
  const { written } = UTF8_ENCODER.encodeInto(source, dest)

  const ok = exports.markdown_syntax_collect(pointer, written)
  if (ok !== 1) {
    throw new Error('markdown syntax collector rejected the source')
  }

  const tapeLen = exports.markdown_syntax_tape_len()
  const tape =
    tapeLen > 0
      ? new Uint32Array(exports.memory.buffer, exports.markdown_syntax_tape_ptr(), tapeLen)
      : new Uint32Array(0)
  return {
    tape,
    kinds: readMarkdownParserSyntaxKinds(),
    diagCodes: DIAG_CODES,
    alignments: TABLE_ALIGNMENTS,
    isAscii: written === source.length,
  }
}

export const collectMarkdownAnchorOwnersFromParser = (
  normalizedSource: string,
): Array<{ kind: string; start: number; end: number }> | null => {
  let exports: SyntaxCollectExports | null
  try {
    exports = loadSyntaxCollectExports()
  } catch {
    return null
  }
  if (
    !exports ||
    !exports.markdown_anchor_owners_collect ||
    !exports.markdown_anchor_owners_ptr
  ) {
    return null
  }

  const maxBytes = normalizedSource.length * 3 + 1
  const pointer = ensureInputBuffer(exports, maxBytes)
  const dest = new Uint8Array(exports.memory.buffer, pointer, persistentInputCap)
  const { written } = UTF8_ENCODER.encodeInto(normalizedSource, dest)

  const count = exports.markdown_anchor_owners_collect(pointer, written)
  if (count < 0) return null
  if (count === 0) return []
  const records = new Uint32Array(
    exports.memory.buffer,
    exports.markdown_anchor_owners_ptr(),
    count * 3,
  )
  const out = new Array<{ kind: string; start: number; end: number }>(count)
  for (let i = 0; i < count; i += 1) {
    const base = i * 3
    const kind = ANCHOR_OWNER_KIND_TABLE[records[base]!]
    if (kind === undefined) return null
    out[i] = {
      kind,
      start: records[base + 1]!,
      end: records[base + 2]!,
    }
  }
  return out
}

export const collectMarkdownSyntaxNodesFromParser = (
  source: string,
): MarkdownParserSyntaxNode[] => {
  const exports = loadSyntaxCollectExports()
  if (!exports) {
    return []
  }

  const maxBytes = source.length * 3
  const pointer = ensureInputBuffer(exports, maxBytes)
  const dest = new Uint8Array(exports.memory.buffer, pointer, persistentInputCap)
  const { written } = UTF8_ENCODER.encodeInto(source, dest)

  const ok = exports.markdown_syntax_collect(pointer, written)
  if (ok !== 1) {
    throw new Error('markdown syntax collector rejected the source')
  }

  if (exports.markdown_syntax_tape_ptr && exports.markdown_syntax_tape_len) {
    const tapeLen = exports.markdown_syntax_tape_len()
    if (tapeLen > 0) {
      const tapePtr = exports.markdown_syntax_tape_ptr()
      const tape = new Uint32Array(exports.memory.buffer, tapePtr, tapeLen)
      return decodeSyntaxTape(tape, readMarkdownParserSyntaxKinds())
    }
    return []
  }

  const json = readWasmString(
    exports,
    exports.markdown_syntax_json_ptr(),
    exports.markdown_syntax_json_len(),
  )
  const parsed = JSON.parse(json) as MarkdownParserSyntaxNode[]
  if (!Array.isArray(parsed)) {
    throw new Error('markdown syntax collector returned a non-array payload')
  }
  return parsed
}

export const readMarkdownParserSyntaxKinds = (): readonly string[] => {
  if (cachedSyntaxKinds) {
    return cachedSyntaxKinds
  }
  const exports = loadSyntaxCollectExports()
  if (!exports) {
    return Object.freeze([])
  }
  const parsed = JSON.parse(
    readWasmString(
      exports,
      exports.markdown_syntax_kinds_json_ptr(),
      exports.markdown_syntax_kinds_json_len(),
    ),
  ) as unknown
  if (
    !Array.isArray(parsed) ||
    !parsed.every((kind) => typeof kind === 'string')
  ) {
    throw new Error(
      'markdown syntax collector returned invalid supported kinds',
    )
  }
  cachedSyntaxKinds = Object.freeze(parsed)
  return cachedSyntaxKinds
}
