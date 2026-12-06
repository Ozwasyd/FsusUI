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
  // Every LF (\n) is a mandatory UAX #29 grapheme break (only CR+LF stays joined,
  // and lineStart..lineEnd keeps each line's trailing CR+LF together).
  const slice = rawSource.slice(lineStart, lineEnd)
  const localTarget = rawOffset - lineStart
  let lastStart = 0
  let lastEnd = 0
  for (const segment of segmenter.segment(slice)) {
    const segStart = segment.index
    const segEnd = segStart + segment.segment.length
    lastStart = segStart
    lastEnd = segEnd
    if (localTarget >= segStart && localTarget < segEnd) {
      return { start: lineStart + segStart, end: lineStart + segEnd }
    }
  }
  if (rawOffset === rawSource.length && lastEnd > lastStart) {
    return { start: lineStart + lastStart, end: lineStart + lastEnd }
  }
  return { start: rawOffset, end: rawOffset }
}

export const createMarkdownSourceCoordinateMap = (
  rawSource: string,
): MarkdownSourceCoordinateMap => {
  if (typeof rawSource !== 'string') {
    throw new MarkdownRuntimeError('protocol', 'raw source must be a string')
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

  // Build compact typed-array raw<->normalized mappings only if normalization changed offsets
  let rawToNormalized: Uint32Array | null = null
  let firstRawByNorm: Uint32Array | null = null
  let lastRawByNorm: Uint32Array | null = null

  if (hasBom || hasCr) {
    rawToNormalized = new Uint32Array(rawLen + 1)
    firstRawByNorm = new Uint32Array(normLen + 1)
    lastRawByNorm = new Uint32Array(normLen + 1)
    firstRawByNorm.fill(0xffffffff)

    let normalizedOffset = 0
    let index = 0
    if (hasBom) {
      rawToNormalized[0] = 0
      firstRawByNorm[0] = 0
      lastRawByNorm[0] = 0
      index = 1
    }
    while (index < rawLen) {
      rawToNormalized[index] = normalizedOffset
      if (firstRawByNorm[normalizedOffset] === 0xffffffff) {
        firstRawByNorm[normalizedOffset] = index
      }
      lastRawByNorm[normalizedOffset] = index

      if (rawSource.charCodeAt(index) === 0x0d) {
        if (index + 1 < rawLen && rawSource.charCodeAt(index + 1) === 0x0a) {
          rawToNormalized[index + 1] = normalizedOffset
          lastRawByNorm[normalizedOffset] = index + 1
          index += 2
        } else {
          index += 1
        }
        normalizedOffset += 1
        continue
      }
      index += 1
      normalizedOffset += 1
    }
    if (normalizedOffset !== normLen) {
      throw new MarkdownRuntimeError(
        'invariant',
        'coordinate map drifted from normalizeMarkdownSource',
      )
    }
    rawToNormalized[rawLen] = normalizedOffset
    if (firstRawByNorm[normalizedOffset] === 0xffffffff) {
      firstRawByNorm[normalizedOffset] = rawLen
    }
    lastRawByNorm[normalizedOffset] = rawLen
  }

  // Lazy compact UTF-16 <-> UTF-8 tables (only materialized on first UTF-8 query)
  let utf8AtRaw: Int32Array | null = null
  let validRawOffsets: Uint32Array | null = null
  let validUtf8Offsets: Uint32Array | null = null
  let validBoundaryCount = 0

  const ensureUtf8Tables = () => {
    if (utf8AtRaw !== null) return
    utf8AtRaw = new Int32Array(rawLen + 1)
    utf8AtRaw.fill(-1)
    validRawOffsets = new Uint32Array(rawLen + 1)
    validUtf8Offsets = new Uint32Array(rawLen + 1)
    let utf8Offset = 0
    let index = 0
    let count = 0
    while (index < rawLen) {
      utf8AtRaw[index] = utf8Offset
      validRawOffsets[count] = index
      validUtf8Offsets[count] = utf8Offset
      count += 1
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
    utf8AtRaw[rawLen] = utf8Offset
    validRawOffsets[count] = rawLen
    validUtf8Offsets[count] = utf8Offset
    validBoundaryCount = count + 1
  }

  const toNormalizedOffset = (rawOffset: MarkdownSourceOffset) => {
    assertIntegerOffset(rawOffset, 'raw offset', rawLen)
    return rawToNormalized ? rawToNormalized[rawOffset]! : rawOffset
  }

  const rawCaretsAtNormalized = (normalizedOffset: MarkdownSourceOffset) => {
    assertIntegerOffset(normalizedOffset, 'normalized offset', normLen)
    if (!firstRawByNorm || !lastRawByNorm) {
      return Object.freeze([normalizedOffset])
    }
    const first = firstRawByNorm[normalizedOffset]!
    const last = lastRawByNorm[normalizedOffset]!
    if (first === 0xffffffff) {
      throw new MarkdownRuntimeError(
        'invariant',
        `normalized offset ${normalizedOffset} has no raw caret`,
      )
    }
    if (first === last) return Object.freeze([first])
    const carets: number[] = []
    for (let r = first; r <= last; r += 1) carets.push(r)
    return Object.freeze(carets)
  }

  const collapsedRawRangeAtNormalized = (
    normalizedOffset: MarkdownSourceOffset,
  ): MarkdownSourceRange => {
    assertIntegerOffset(normalizedOffset, 'normalized offset', normLen)
    if (!firstRawByNorm || !lastRawByNorm) {
      return Object.freeze({ start: normalizedOffset, end: normalizedOffset })
    }
    const first = firstRawByNorm[normalizedOffset]!
    const last = lastRawByNorm[normalizedOffset]!
    if (first === 0xffffffff) {
      throw new MarkdownRuntimeError(
        'invariant',
        `normalized offset ${normalizedOffset} has no raw caret`,
      )
    }
    return Object.freeze({ start: first, end: last })
  }

  const toUniqueRawOffset = (normalizedOffset: MarkdownSourceOffset) => {
    assertIntegerOffset(normalizedOffset, 'normalized offset', normLen)
    if (!firstRawByNorm || !lastRawByNorm) return normalizedOffset
    const first = firstRawByNorm[normalizedOffset]!
    const last = lastRawByNorm[normalizedOffset]!
    if (first === 0xffffffff) {
      throw new MarkdownRuntimeError(
        'invariant',
        `normalized offset ${normalizedOffset} has no raw caret`,
      )
    }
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
    if (!firstRawByNorm || !lastRawByNorm) return normalizedOffset
    const first = firstRawByNorm[normalizedOffset]!
    const last = lastRawByNorm[normalizedOffset]!
    if (first === 0xffffffff) {
      throw new MarkdownRuntimeError(
        'invariant',
        `normalized offset ${normalizedOffset} has no raw caret`,
      )
    }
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
    ensureUtf8Tables()
    const mapped = utf8AtRaw![rawOffset]!
    if (mapped < 0) {
      throw new MarkdownRuntimeError(
        'protocol',
        `raw offset ${rawOffset} is not a UTF-16 code-unit boundary`,
      )
    }
    return mapped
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
    ensureUtf8Tables()
    let low = 0
    let high = validBoundaryCount - 1
    while (low <= high) {
      const mid = (low + high) >>> 1
      const midVal = validUtf8Offsets![mid]!
      if (midVal === utf8Offset) return validRawOffsets![mid]!
      if (midVal < utf8Offset) low = mid + 1
      else high = mid - 1
    }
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
