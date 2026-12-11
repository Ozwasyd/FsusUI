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

const graphemeBoundaryInLine = (
  rawSource: string,
  lineStart: number,
  lineEnd: number,
  rawOffset: number,
): MarkdownSourceGraphemeBoundary => {
  if (rawSource.length === 0) {
    return { start: 0, end: 0 }
  }
  const segmenter = getGraphemeSegmenter()
  if (!segmenter) {
    return { start: 0, end: rawSource.length }
  }
  // O(1) UAX #29 fast-path for standalone ASCII / CJK ideographs with simple neighbors.
  const targetPos = rawOffset === rawSource.length ? rawSource.length - 1 : rawOffset
  if (targetPos >= lineStart && targetPos < lineEnd) {
    const c = rawSource.charCodeAt(targetPos)
    if (
      isSimpleStandaloneGraphemeUnit(c) &&
      (targetPos === lineStart ||
        isSimpleStandaloneGraphemeUnit(rawSource.charCodeAt(targetPos - 1))) &&
      (targetPos + 1 >= lineEnd ||
        isSimpleStandaloneGraphemeUnit(rawSource.charCodeAt(targetPos + 1)))
    ) {
      return { start: targetPos, end: targetPos + 1 }
    }
  }
  // O(1) random-access ICU break query via Intl.Segmenter.Segments.containing()
  const slice = rawSource.slice(lineStart, lineEnd)
  const localTarget = rawOffset - lineStart
  const segments = segmenter.segment(slice)
  if (localTarget >= 0 && localTarget < slice.length) {
    const seg = segments.containing(localTarget)
    if (seg) {
      return {
        start: lineStart + seg.index,
        end: lineStart + seg.index + seg.segment.length,
      }
    }
  } else if (rawOffset === rawSource.length && slice.length > 0) {
    const seg = segments.containing(slice.length - 1)
    if (seg) {
      return {
        start: lineStart + seg.index,
        end: lineStart + seg.index + seg.segment.length,
      }
    }
  }
  return { start: rawOffset, end: rawOffset }
}

// 4-slot ring cache keyed by immutable rawSource string identity (eliminates duplicate
// full-document scans across createMarkdownEditorProjection, createMarkdownAnchorMap, technical preview)
const coordMapCache: Array<{ rawSource: string; map: MarkdownSourceCoordinateMap }> = []
let coordMapCacheNext = 0

export const createMarkdownSourceCoordinateMap = (
  rawSource: string,
): MarkdownSourceCoordinateMap => {
  if (typeof rawSource !== 'string') {
    throw new MarkdownRuntimeError('protocol', 'raw source must be a string')
  }
  for (let i = 0; i < coordMapCache.length; i += 1) {
    if (coordMapCache[i]!.rawSource === rawSource) {
      return coordMapCache[i]!.map
    }
  }

  const rawLen = rawSource.length
  const hasBom = rawLen > 0 && rawSource.charCodeAt(0) === 0xfeff
  let hasCr = false
  let hasNonAscii = hasBom
  const rawLineStarts: number[] = [0]

  // Single linear pass: validate UTF-16 surrogates, detect ASCII/LF fast path, collect line starts
  for (let index = 0; index < rawLen; index += 1) {
    const code = rawSource.charCodeAt(index)
    if (code <= 0x7f) {
      if (code === 0x0a) {
        rawLineStarts.push(index + 1)
      } else if (code === 0x0d) {
        hasCr = true
        if (index + 1 < rawLen && rawSource.charCodeAt(index + 1) === 0x0a) {
          rawLineStarts.push(index + 2)
          index += 1
        } else {
          rawLineStarts.push(index + 1)
        }
      }
      continue
    }
    hasNonAscii = true
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = index + 1 < rawLen ? rawSource.charCodeAt(index + 1) : 0
      if (next < 0xdc00 || next > 0xdfff) {
        throw new MarkdownRuntimeError(
          'protocol',
          `invalid unpaired UTF-16 surrogate at offset ${index}`,
        )
      }
      index += 1
      continue
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      throw new MarkdownRuntimeError(
        'protocol',
        `invalid unpaired UTF-16 surrogate at offset ${index}`,
      )
    }
  }

  const toRawLineColumn = (
    rawOffset: MarkdownSourceOffset,
  ): MarkdownSourceLineColumn => {
    assertIntegerOffset(rawOffset, 'raw offset', rawLen)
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

  // Fast path: clean ASCII LF-only documents (no BOM, no CR, no non-ASCII).
  // Raw offsets, normalized offsets, and UTF-8 offsets are exact 1:1 identities,
  // and every ASCII code point is its own UAX #29 grapheme cluster.
  if (!hasBom && !hasCr && !hasNonAscii) {
    const identityOffset = (offset: MarkdownSourceOffset, label: string) => {
      assertIntegerOffset(offset, label, rawLen)
      return offset
    }

    const toNormalizedOffset = (rawOffset: MarkdownSourceOffset) =>
      identityOffset(rawOffset, 'raw offset')

    const rawCaretsAtNormalized = (normalizedOffset: MarkdownSourceOffset) => {
      assertIntegerOffset(normalizedOffset, 'normalized offset', rawLen)
      return Object.freeze([normalizedOffset])
    }

    const collapsedRawRangeAtNormalized = (
      normalizedOffset: MarkdownSourceOffset,
    ): MarkdownSourceRange => {
      assertIntegerOffset(normalizedOffset, 'normalized offset', rawLen)
      return Object.freeze({ start: normalizedOffset, end: normalizedOffset })
    }

    const toUniqueRawOffset = (normalizedOffset: MarkdownSourceOffset) =>
      identityOffset(normalizedOffset, 'normalized offset')

    const toRawOffset = (
      normalizedOffset: MarkdownSourceOffset,
      _options?: { readonly affinity?: MarkdownSourceAffinity },
    ) => identityOffset(normalizedOffset, 'normalized offset')

    const toNormalizedRange = (
      rawRange: MarkdownSourceRange,
    ): MarkdownSourceRange => {
      assertIntegerOffset(rawRange.start, 'raw offset', rawLen)
      assertIntegerOffset(rawRange.end, 'raw offset', rawLen)
      return rawRange.start <= rawRange.end
        ? { start: rawRange.start, end: rawRange.end }
        : { start: rawRange.end, end: rawRange.start }
    }

    const toRawRange = (
      normalizedRange: MarkdownSourceRange,
      _options?: {
        readonly affinity?: MarkdownSourceAffinity
        readonly expandCollapsed?: boolean
      },
    ): MarkdownSourceRange => {
      assertIntegerOffset(normalizedRange.start, 'normalized offset', rawLen)
      assertIntegerOffset(normalizedRange.end, 'normalized offset', rawLen)
      return normalizedRange.start <= normalizedRange.end
        ? { start: normalizedRange.start, end: normalizedRange.end }
        : { start: normalizedRange.end, end: normalizedRange.start }
    }

    const toRawUtf8Offset = (rawOffset: MarkdownSourceOffset) =>
      identityOffset(rawOffset, 'raw offset')

    const toRawOffsetFromUtf8 = (utf8Offset: MarkdownSourceUtf8Offset) => {
      if (!Number.isInteger(utf8Offset) || utf8Offset < 0 || utf8Offset > rawLen) {
        throw new MarkdownRuntimeError(
          'protocol',
          `UTF-8 offset ${String(utf8Offset)} is outside the map`,
        )
      }
      return utf8Offset
    }

    const graphemeBoundaryAt = (
      rawOffset: MarkdownSourceOffset,
    ): MarkdownSourceGraphemeBoundary => {
      assertIntegerOffset(rawOffset, 'raw offset', rawLen)
      if (rawLen === 0) return { start: 0, end: 0 }
      if (getGraphemeSegmenter() === null) return { start: 0, end: rawLen }
      if (rawOffset === rawLen) return { start: rawLen - 1, end: rawLen }
      return { start: rawOffset, end: rawOffset + 1 }
    }

    return Object.freeze({
      rawSource,
      normalizedSource: rawSource,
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

  // General path: BOM, CR/CRLF, or non-ASCII characters present.
  const normalizedSource =
    !hasBom && !hasCr ? rawSource : normalizeMarkdownSource(rawSource)
  const normLen = normalizedSource.length

  // Compact sparse collapsed-offset index (only BOM at 0 + '\r' of every CRLF pair).
  // Eliminates 3 * 4 * rawLen dense Uint32Array allocations on CRLF documents while
  // supporting O(log R) exact raw <-> normalized mapping!
  let collapsedOffsets: number[] | null = null
  if (hasBom || hasCr) {
    const list: number[] = []
    let idx = 0
    if (hasBom) {
      list.push(0)
      idx = 1
    }
    while (idx < rawLen) {
      if (
        rawSource.charCodeAt(idx) === 0x0d &&
        idx + 1 < rawLen &&
        rawSource.charCodeAt(idx + 1) === 0x0a
      ) {
        list.push(idx)
        idx += 2
        continue
      }
      idx += 1
    }
    if (rawLen - list.length !== normLen) {
      throw new MarkdownRuntimeError(
        'invariant',
        'coordinate map drifted from normalizeMarkdownSource',
      )
    }
    if (list.length > 0) collapsedOffsets = list
  }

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
    hi = len
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (arr[mid]! - mid <= normalizedOffset) lo = mid + 1
      else hi = mid
    }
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
    const start = options?.expandCollapsed
      ? toRawOffset(normalizedRange.start, { affinity: 'backward' })
      : toRawOffset(normalizedRange.start, options)
    const end = options?.expandCollapsed
      ? toRawOffset(normalizedRange.end, { affinity: 'forward' })
      : toRawOffset(normalizedRange.end, options)
    return start <= end ? { start, end } : { start: end, end: start }
  }

  const toRawUtf8Offset = (rawOffset: MarkdownSourceOffset) => {
    assertIntegerOffset(rawOffset, 'raw offset', rawLen)
    if (!hasNonAscii) return rawOffset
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
    if (!hasNonAscii) {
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

  const graphemeBoundaryAt = (
    rawOffset: MarkdownSourceOffset,
  ): MarkdownSourceGraphemeBoundary => {
    assertIntegerOffset(rawOffset, 'raw offset', rawLen)
    if (rawLen === 0) return { start: 0, end: 0 }
    // When rawOffset === rawLen and rawSource ends with a newline, the final grapheme
    // lives on the previous line; otherwise it lives on the line containing rawOffset.
    let lineIndex = findLineIndex(rawLineStarts, rawOffset)
    if (rawOffset === rawLen && rawLineStarts[lineIndex] === rawLen && lineIndex > 0) {
      lineIndex -= 1
    }
    const lineStart = rawLineStarts[lineIndex]!
    const lineEnd = rawLineStarts[lineIndex + 1] ?? rawLen
    return graphemeBoundaryInLine(rawSource, lineStart, lineEnd, rawOffset)
  }

  const map = Object.freeze({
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
  if (coordMapCache.length < 4) {
    coordMapCache.push({ rawSource, map })
  } else {
    coordMapCache[coordMapCacheNext] = { rawSource, map }
  }
  coordMapCacheNext = (coordMapCacheNext + 1) & 3
  return map
}
