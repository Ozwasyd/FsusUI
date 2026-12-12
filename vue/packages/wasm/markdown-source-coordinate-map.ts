import { MarkdownRuntimeError } from './markdown-runtime-error'
import { normalizeMarkdownSource } from './markdown'

export type MarkdownSourceOffset = number

export interface MarkdownSourceRange {
  readonly start: MarkdownSourceOffset
  readonly end: MarkdownSourceOffset
}

export type MarkdownSourceAffinity = 'forward' | 'backward'

export interface MarkdownSourceLineColumn {
  readonly line: number
  readonly column: number
}

export type MarkdownSourceUtf8Offset = number

export interface MarkdownSourceGraphemeBoundary {
  readonly start: MarkdownSourceOffset
  readonly end: MarkdownSourceOffset
}

export interface MarkdownSourceCoordinateMap {
  readonly rawSource: string
  readonly normalizedSource: string
  toNormalizedOffset(rawOffset: MarkdownSourceOffset): MarkdownSourceOffset
  rawCaretsAtNormalized(
    normalizedOffset: MarkdownSourceOffset,
  ): readonly MarkdownSourceOffset[]
  collapsedRawRangeAtNormalized(
    normalizedOffset: MarkdownSourceOffset,
  ): MarkdownSourceRange
  toUniqueRawOffset(normalizedOffset: MarkdownSourceOffset): MarkdownSourceOffset
  toRawOffset(
    normalizedOffset: MarkdownSourceOffset,
    options?: { readonly affinity?: MarkdownSourceAffinity },
  ): MarkdownSourceOffset
  toNormalizedRange(rawRange: MarkdownSourceRange): MarkdownSourceRange
  toRawRange(
    normalizedRange: MarkdownSourceRange,
    options?: {
      readonly affinity?: MarkdownSourceAffinity
      readonly expandCollapsed?: boolean
    },
  ): MarkdownSourceRange
  toRawLineColumn(rawOffset: MarkdownSourceOffset): MarkdownSourceLineColumn
  toRawOffsetFromLineColumn(
    lineColumn: MarkdownSourceLineColumn,
  ): MarkdownSourceOffset
  toRawUtf8Offset(rawOffset: MarkdownSourceOffset): MarkdownSourceUtf8Offset
  toRawOffsetFromUtf8(utf8Offset: MarkdownSourceUtf8Offset): MarkdownSourceOffset
  graphemeBoundaryAt(rawOffset: MarkdownSourceOffset): MarkdownSourceGraphemeBoundary
}

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff

const assertIntegerOffset = (value: number, label: string, max: number) => {
  if (!Number.isInteger(value) || value < 0 || value > max) {
    throw new MarkdownRuntimeError(
      'protocol',
      `${label} ${String(value)} is outside the map`,
    )
  }
}

let sharedGraphemeSegmenter: Intl.Segmenter | null | undefined

const getGraphemeSegmenter = (): Intl.Segmenter | null => {
  if (sharedGraphemeSegmenter !== undefined) return sharedGraphemeSegmenter
  sharedGraphemeSegmenter =
    typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
      ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
      : null
  return sharedGraphemeSegmenter
}

const findLineIndex = (starts: readonly number[], rawOffset: number): number => {
  let low = 0
  let high = starts.length - 1
  while (low < high) {
    const mid = (low + high + 1) >>> 1
    if (starts[mid]! <= rawOffset) {
      low = mid
    } else {
      high = mid - 1
    }
  }
  return low
}

// Strictly UAX #29 GCB=Other, ExtPict=No, InCB=None BMP characters
// (printable ASCII + CJK Unified Ideographs). Guaranteed standalone grapheme
// whenever adjacent code units are also simple standalone units.
const isSimpleStandaloneGraphemeUnit = (code: number): boolean =>
  (code >= 0x20 && code <= 0x7e) || (code >= 0x4e00 && code <= 0x9fff)

const isWellFormed =
  'isWellFormed' in String.prototype &&
  typeof String.prototype.isWellFormed === 'function'
    ? String.prototype.isWellFormed
    : undefined

// A projection and its anchors share the same immutable input. Probe the
// newest entry first, especially for equal-length edits with a long prefix.
const coordMapCache: MarkdownSourceCoordinateMap[] = []
let coordMapCacheNext = 0

export const createMarkdownSourceCoordinateMap = (
  rawSource: string,
): MarkdownSourceCoordinateMap => {
  if (typeof rawSource !== 'string') {
    throw new MarkdownRuntimeError('protocol', 'raw source must be a string')
  }
  for (let i = 0; i < coordMapCache.length; i += 1) {
    const cached = coordMapCache[(coordMapCacheNext - 1 - i) & 3]!
    if (cached.rawSource === rawSource) return cached
  }

  const map = buildCoordinateMap(rawSource)
  coordMapCache[coordMapCacheNext] = map
  coordMapCacheNext = (coordMapCacheNext + 1) & 3
  return map
}

const buildCoordinateMap = (rawSource: string): MarkdownSourceCoordinateMap => {
  const rawLen = rawSource.length
  const hasBom = rawLen > 0 && rawSource.charCodeAt(0) === 0xfeff
  const hasCr = rawSource.includes('\r')
  if (
    isWellFormed
      ? !isWellFormed.call(rawSource)
      : /[\ud800-\udfff]/.test(rawSource)
  ) {
    // Unicode mode skips valid surrogate pairs, including on pre-ES2024 engines.
    const index = rawSource.search(/[\ud800-\udfff]/u)
    if (index !== -1) {
      throw new MarkdownRuntimeError(
        'protocol',
        `invalid unpaired UTF-16 surrogate at offset ${index}`,
      )
    }
  }

  const normalizedSource =
    !hasBom && !hasCr ? rawSource : normalizeMarkdownSource(rawSource)
  const normLen = normalizedSource.length
  const collapsed: number[] = hasBom ? [0] : []
  if (hasCr) {
    let index = rawSource.indexOf('\r\n')
    while (index !== -1) {
      collapsed.push(index)
      index = rawSource.indexOf('\r\n', index + 2)
    }
  }
  if (rawLen - collapsed.length !== normLen) {
    throw new MarkdownRuntimeError(
      'invariant',
      'coordinate map drifted from normalizeMarkdownSource',
    )
  }

  // Only extend the index through the requested line. The next start also
  // bounds its last column, including the two raw carets of a CRLF.
  const rawLineStarts = [0]
  let skipped = hasBom ? 1 : 0
  let nextSearch = 0
  const ensureLineStarts = (offset: number, line: number) => {
    if (nextSearch === -1) return
    while (
      rawLineStarts.length <= line ||
      rawLineStarts[rawLineStarts.length - 1]! <= offset
    ) {
      const index = normalizedSource.indexOf('\n', nextSearch)
      if (index === -1) {
        nextSearch = -1
        return
      }
      if (skipped < collapsed.length && collapsed[skipped] === index + skipped) {
        skipped += 1
      }
      nextSearch = index + 1
      rawLineStarts.push(nextSearch + skipped)
    }
  }

  const toRawLineColumn = (
    rawOffset: MarkdownSourceOffset,
  ): MarkdownSourceLineColumn => {
    assertIntegerOffset(rawOffset, 'raw offset', rawLen)
    ensureLineStarts(rawOffset, 0)
    const lineIndex = findLineIndex(rawLineStarts, rawOffset)
    return { line: lineIndex + 1, column: rawOffset - rawLineStarts[lineIndex]! }
  }

  const toRawOffsetFromLineColumn = (lineColumn: MarkdownSourceLineColumn) => {
    if (!Number.isInteger(lineColumn.line) || lineColumn.line < 1) {
      throw new MarkdownRuntimeError(
        'protocol',
        `line ${String(lineColumn.line)} is outside the map`,
      )
    }
    if (!Number.isInteger(lineColumn.column) || lineColumn.column < 0) {
      throw new MarkdownRuntimeError(
        'protocol',
        `column ${String(lineColumn.column)} is outside the map`,
      )
    }
    ensureLineStarts(-1, lineColumn.line)
    const start = rawLineStarts[lineColumn.line - 1]
    if (start === undefined) {
      throw new MarkdownRuntimeError(
        'protocol',
        `line ${String(lineColumn.line)} is outside the map`,
      )
    }
    const next = rawLineStarts[lineColumn.line] ?? rawLen + 1
    const offset = start + lineColumn.column
    if (offset > rawLen || offset >= next) {
      throw new MarkdownRuntimeError(
        'protocol',
        `line ${lineColumn.line} column ${lineColumn.column} is outside the map`,
      )
    }
    return offset
  }

  // UTF-16 range mapping does not require an ASCII scan.
  let nonAscii: boolean | undefined
  const hasNonAscii = () =>
    (nonAscii ??= hasBom || /[\u0080-\uffff]/.test(rawSource))

  const collapsedOffsets = collapsed.length > 0 ? collapsed : null

  // Lazy 64-char checkpoint UTF-16 <-> UTF-8 tables (64x less memory than dense tables)
  const UTF8_STRIDE = 64
  let utf8CheckRaw: Uint32Array | null = null
  let utf8CheckBytes: Uint32Array | null = null
  let utf8CheckCount = 0
  let totalUtf8Bytes = 0

  const ensureUtf8Checkpoints = () => {
    if (utf8CheckRaw !== null) return
    const cap = Math.floor(rawLen / UTF8_STRIDE) + 3
    utf8CheckRaw = new Uint32Array(cap)
    utf8CheckBytes = new Uint32Array(cap)
    let utf8Offset = 0
    let index = 0
    let count = 0
    let nextMark = 0
    while (index < rawLen) {
      if (index >= nextMark) {
        utf8CheckRaw[count] = index
        utf8CheckBytes[count] = utf8Offset
        count += 1
        nextMark = index + UTF8_STRIDE
      }
      const code = rawSource.charCodeAt(index)
      if (isHighSurrogate(code)) {
        utf8Offset += 4
        index += 2
      } else if (code <= 0x7f) {
        utf8Offset += 1
        index += 1
      } else if (code <= 0x7ff) {
        utf8Offset += 2
        index += 1
      } else {
        utf8Offset += 3
        index += 1
      }
    }
    utf8CheckRaw[count] = rawLen
    utf8CheckBytes[count] = utf8Offset
    utf8CheckCount = count + 1
    totalUtf8Bytes = utf8Offset
  }

  const countCollapsedBefore = (rawOffset: number): number => {
    const arr = collapsedOffsets!
    let lo = 0
    let hi = arr.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (arr[mid]! < rawOffset) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  const collapsedBoundsForNorm = (
    normalizedOffset: number,
  ): [number, number] => {
    const arr = collapsedOffsets!
    const len = arr.length
    // arr[k] - k is non-decreasing; find [lb, ub) where arr[k] - k === normalizedOffset
    let lo = 0
    let hi = len
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (arr[mid]! - mid < normalizedOffset) lo = mid + 1
      else hi = mid
    }
    const lb = lo
    // Only a leading BOM followed by CRLF can collapse twice at one caret.
    while (lo < len && arr[lo]! - lo === normalizedOffset) lo += 1
    return [normalizedOffset + lb, normalizedOffset + lo]
  }

  const toNormalizedOffset = (rawOffset: MarkdownSourceOffset) => {
    assertIntegerOffset(rawOffset, 'raw offset', rawLen)
    return collapsedOffsets ? rawOffset - countCollapsedBefore(rawOffset) : rawOffset
  }

  const rawCaretsAtNormalized = (normalizedOffset: MarkdownSourceOffset) => {
    assertIntegerOffset(normalizedOffset, 'normalized offset', normLen)
    if (!collapsedOffsets) {
      return Object.freeze([normalizedOffset])
    }
    const [first, last] = collapsedBoundsForNorm(normalizedOffset)
    if (first === last) return Object.freeze([first])
    const carets: number[] = []
    for (let r = first; r <= last; r += 1) carets.push(r)
    return Object.freeze(carets)
  }

  const collapsedRawRangeAtNormalized = (
    normalizedOffset: MarkdownSourceOffset,
  ): MarkdownSourceRange => {
    assertIntegerOffset(normalizedOffset, 'normalized offset', normLen)
    if (!collapsedOffsets) {
      return Object.freeze({ start: normalizedOffset, end: normalizedOffset })
    }
    const [first, last] = collapsedBoundsForNorm(normalizedOffset)
    return Object.freeze({ start: first, end: last })
  }

  const toUniqueRawOffset = (normalizedOffset: MarkdownSourceOffset) => {
    assertIntegerOffset(normalizedOffset, 'normalized offset', normLen)
    if (!collapsedOffsets) return normalizedOffset
    const [first, last] = collapsedBoundsForNorm(normalizedOffset)
    if (first !== last) {
      throw new MarkdownRuntimeError(
        'protocol',
        `normalized offset ${normalizedOffset} is not a unique raw caret`,
      )
    }
    return first
  }

  const toRawOffset = (
    normalizedOffset: MarkdownSourceOffset,
    options?: { readonly affinity?: MarkdownSourceAffinity },
  ) => {
    assertIntegerOffset(normalizedOffset, 'normalized offset', normLen)
    if (!collapsedOffsets) return normalizedOffset
    const [first, last] = collapsedBoundsForNorm(normalizedOffset)
    return options?.affinity === 'forward' ? last : first
  }

  const toNormalizedRange = (
    rawRange: MarkdownSourceRange,
  ): MarkdownSourceRange => {
    const start = toNormalizedOffset(rawRange.start)
    const end = toNormalizedOffset(rawRange.end)
    return start <= end ? { start, end } : { start: end, end: start }
  }

  const toRawRange = (
    normalizedRange: MarkdownSourceRange,
    options?: {
      readonly affinity?: MarkdownSourceAffinity
      readonly expandCollapsed?: boolean
    },
  ): MarkdownSourceRange => {
    const start = collapsedOffsets && options?.expandCollapsed
      ? toRawOffset(normalizedRange.start, { affinity: 'backward' })
      : toRawOffset(normalizedRange.start, options)
    const end = collapsedOffsets && options?.expandCollapsed
      ? toRawOffset(normalizedRange.end, { affinity: 'forward' })
      : toRawOffset(normalizedRange.end, options)
    return start <= end ? { start, end } : { start: end, end: start }
  }

  const toRawUtf8Offset = (rawOffset: MarkdownSourceOffset) => {
    assertIntegerOffset(rawOffset, 'raw offset', rawLen)
    if (!hasNonAscii()) return rawOffset
    if (
      rawOffset > 0 &&
      rawOffset < rawLen &&
      isHighSurrogate(rawSource.charCodeAt(rawOffset - 1))
    ) {
      throw new MarkdownRuntimeError(
        'protocol',
        `raw offset ${rawOffset} is not a UTF-16 code-unit boundary`,
      )
    }
    ensureUtf8Checkpoints()
    if (rawOffset === rawLen) return totalUtf8Bytes
    // Binary search last checkpoint <= rawOffset
    let lo = 0
    let hi = utf8CheckCount - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1
      if (utf8CheckRaw![mid]! <= rawOffset) lo = mid
      else hi = mid - 1
    }
    let idx = utf8CheckRaw![lo]!
    let bytes = utf8CheckBytes![lo]!
    while (idx < rawOffset) {
      const code = rawSource.charCodeAt(idx)
      if (isHighSurrogate(code)) {
        bytes += 4
        idx += 2
      } else if (code <= 0x7f) {
        bytes += 1
        idx += 1
      } else if (code <= 0x7ff) {
        bytes += 2
        idx += 1
      } else {
        bytes += 3
        idx += 1
      }
    }
    if (idx !== rawOffset) {
      throw new MarkdownRuntimeError(
        'protocol',
        `raw offset ${rawOffset} is not a UTF-16 code-unit boundary`,
      )
    }
    return bytes
  }

  const toRawOffsetFromUtf8 = (utf8Offset: MarkdownSourceUtf8Offset) => {
    if (!Number.isInteger(utf8Offset) || utf8Offset < 0) {
      throw new MarkdownRuntimeError(
        'protocol',
        `UTF-8 offset ${String(utf8Offset)} is outside the map`,
      )
    }
    if (!hasNonAscii()) {
      if (utf8Offset > rawLen) {
        throw new MarkdownRuntimeError(
          'protocol',
          `UTF-8 offset ${utf8Offset} is outside the map`,
        )
      }
      return utf8Offset
    }
    ensureUtf8Checkpoints()
    if (utf8Offset > totalUtf8Bytes) {
      throw new MarkdownRuntimeError(
        'protocol',
        `UTF-8 offset ${utf8Offset} is outside the map`,
      )
    }
    if (utf8Offset === totalUtf8Bytes) return rawLen
    let lo = 0
    let hi = utf8CheckCount - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1
      if (utf8CheckBytes![mid]! <= utf8Offset) lo = mid
      else hi = mid - 1
    }
    let idx = utf8CheckRaw![lo]!
    let bytes = utf8CheckBytes![lo]!
    while (bytes < utf8Offset && idx < rawLen) {
      const code = rawSource.charCodeAt(idx)
      if (isHighSurrogate(code)) {
        bytes += 4
        idx += 2
      } else if (code <= 0x7f) {
        bytes += 1
        idx += 1
      } else if (code <= 0x7ff) {
        bytes += 2
        idx += 1
      } else {
        bytes += 3
        idx += 1
      }
    }
    if (bytes === utf8Offset) return idx
    throw new MarkdownRuntimeError(
      'protocol',
      `UTF-8 offset ${utf8Offset} is outside the map`,
    )
  }

  // Keep ICU's segments for just the last complex line in this immutable map.
  let segmentedLine = -1
  let segments: Intl.Segments | undefined
  const graphemeBoundaryAt = (
    rawOffset: MarkdownSourceOffset,
  ): MarkdownSourceGraphemeBoundary => {
    assertIntegerOffset(rawOffset, 'raw offset', rawLen)
    if (rawLen === 0) return { start: 0, end: 0 }
    const segmenter = getGraphemeSegmenter()
    if (!segmenter) return { start: 0, end: rawLen }

    // At EOF the last grapheme may be a newline on the preceding line.
    const targetPos = rawOffset === rawLen ? rawLen - 1 : rawOffset
    if (!hasCr && !hasNonAscii()) {
      return { start: targetPos, end: targetPos + 1 }
    }
    ensureLineStarts(targetPos, 0)
    const lineIndex = findLineIndex(rawLineStarts, targetPos)
    const lineStart = rawLineStarts[lineIndex]!
    const lineEnd = rawLineStarts[lineIndex + 1] ?? rawLen
    // O(1) UAX #29 fast-path for standalone ASCII / CJK ideographs with simple neighbors.
    if (
      isSimpleStandaloneGraphemeUnit(rawSource.charCodeAt(targetPos)) &&
      (targetPos === lineStart ||
        isSimpleStandaloneGraphemeUnit(rawSource.charCodeAt(targetPos - 1))) &&
      (targetPos + 1 >= lineEnd ||
        isSimpleStandaloneGraphemeUnit(rawSource.charCodeAt(targetPos + 1)))
    ) {
      return { start: targetPos, end: targetPos + 1 }
    }

    if (segmentedLine !== lineIndex || !segments) {
      segments = segmenter.segment(rawSource.slice(lineStart, lineEnd))
      segmentedLine = lineIndex
    }
    const seg = segments.containing(targetPos - lineStart)
    if (!seg) return { start: rawOffset, end: rawOffset }
    const start = lineStart + seg.index
    return { start, end: start + seg.segment.length }
  }

  return Object.freeze({
    rawSource,
    normalizedSource,
    toNormalizedOffset,
    rawCaretsAtNormalized,
    collapsedRawRangeAtNormalized,
    toUniqueRawOffset,
    toRawOffset,
    toNormalizedRange,
    toRawRange,
    toRawLineColumn,
    toRawOffsetFromLineColumn,
    toRawUtf8Offset,
    toRawOffsetFromUtf8,
    graphemeBoundaryAt,
  })
}
