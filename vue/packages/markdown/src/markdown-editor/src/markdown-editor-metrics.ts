import { createMarkdownSourceCoordinateMap } from '@fsusui/wasm/markdown-runtime'

export interface MarkdownEditorMetricsOptions {
  readonly locale?: string
  readonly includeBytes?: boolean
  readonly segmenter?: 'intl' | 'fallback'
}

export interface MarkdownEditorMetricsSelection {
  readonly start: number
  readonly end: number
  readonly direction?: 'forward' | 'backward' | 'none'
}

export interface MarkdownEditorMetrics {
  readonly codeUnitLength: number
  readonly graphemeCount: number
  readonly wordCount: number
  readonly tokenCount: number
  readonly lineCount: number
  readonly caretLine: number
  readonly caretColumn: number
  readonly selectionLength: number
  readonly graphemeSelectionLength: number
  readonly byteCount?: number
  readonly segmenter: 'intl' | 'fallback'
  readonly scannedCodeUnits: number
}

export interface MarkdownEditorMetricsChange {
  readonly from: number
  readonly to: number
  readonly insert: string
}

const hasIntlSegmenter = () => typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'

const graphemeSegmenterCache = new Map<string, Intl.Segmenter>()
const wordSegmenterCache = new Map<string, Intl.Segmenter>()

const getCachedSegmenter = (
  locale: string | undefined,
  granularity: 'grapheme' | 'word',
): Intl.Segmenter => {
  const key = locale ?? ''
  const cache =
    granularity === 'grapheme' ? graphemeSegmenterCache : wordSegmenterCache
  let seg = cache.get(key)
  if (!seg) {
    if (cache.size >= 32) cache.clear()
    seg = new Intl.Segmenter(locale, { granularity })
    cache.set(key, seg)
  }
  return seg
}

// Safe standalone BMP code units that NEVER participate in multi-code-unit UAX #29
// grapheme clusters (unless followed by an Extend/ZWJ/SpacingMark, which lies outside this set):
// ASCII (excluding CR 0x0D), general punctuation (0x2010..0x2027 excluding ZWJ/ZWNJ),
// CJK punctuation (0x3000..0x303F), CJK Unified Ideographs (0x4E00..0x9FFF),
// Halfwidth/Fullwidth forms (0xFF01..0xFF60).
const isSafeStandaloneGraphemeCode = (c: number): boolean =>
  (c < 0x80 && c !== 0x0d) ||
  (c >= 0x4e00 && c <= 0x9fff) ||
  (c >= 0x3000 && c <= 0x303f) ||
  (c >= 0x2010 && c <= 0x2027) ||
  (c >= 0xff01 && c <= 0xff60)

const countGraphemes = (
  text: string,
  locale: string | undefined,
  mode: 'intl' | 'fallback',
): number => {
  const len = text.length
  if (len === 0) return 0
  let safeOnly = true
  for (let i = 0; i < len; i += 1) {
    if (!isSafeStandaloneGraphemeCode(text.charCodeAt(i))) {
      safeOnly = false
      break
    }
  }
  if (safeOnly) return len
  if (mode === 'intl' && hasIntlSegmenter()) {
    const seg = getCachedSegmenter(locale, 'grapheme')
    // Keep complete segmenter inputs (including the adjacent base) local to
    // one count. Bound both key length and cardinality for varied documents.
    let memo: Map<string, number> | undefined

    // Fast per-run scan: count safe standalone BMP runs in O(1) and invoke Intl.Segmenter
    // only on windows around non-safe code units (CR, combining marks, emoji surrogates, etc.).
    let count = 0
    let i = 0
    while (i < len) {
      const runStart = i
      while (i < len && isSafeStandaloneGraphemeCode(text.charCodeAt(i))) {
        i += 1
      }
      if (i === len) {
        count += i - runStart
        break
      }
      // Keep the immediately preceding safe base character in the segmenter slice in case
      // the non-safe character at `i` is a combining mark/ZWJ/variation selector!
      const sliceStart = i > runStart ? i - 1 : i
      count += sliceStart - runStart
      let j = i + 1
      while (j < len && !isSafeStandaloneGraphemeCode(text.charCodeAt(j))) {
        j += 1
      }
      // Before U+0300 a single code unit cannot join its preceding base.
      // Keep the same trailing window for CR, counting CRLF as one.
      if (j === i + 1 && text.charCodeAt(i) < 0x300) {
        count += j - sliceStart
        if (text.charCodeAt(i) === 0x0d && j < len) {
          if (text.charCodeAt(j) !== 0x0a) count++
          j++
        }
        i = j
        continue
      }
      // A lone supplementary pictograph cannot join a safe base.
      if (j - i === 2 && /^\p{Extended_Pictographic}$/u.test(text.slice(i, j))) {
        count += i - sliceStart + 1
        i = j
        continue
      }
      // A longer complex run can also end in CR.
      if (j < len && text.charCodeAt(j - 1) === 0x0d) {
        j += 1
      }
      const part = text.slice(sliceStart, j)
      const cacheable = len >= 128 && part.length <= 64
      const known = cacheable ? memo?.get(part) : undefined
      if (known !== undefined) {
        count += known
      } else {
        const iterator = seg.segment(part)[Symbol.iterator]()
        let size = 0
        while (!iterator.next().done) size++
        count += size
        if (cacheable) {
          memo ??= new Map()
          if (memo.size < 128) memo.set(part, size)
        }
      }
      i = j
    }
    return count
  }
  let count = 0
  for (let i = 0; i < len; i += 1) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) i += 1
    }
    count += 1
  }
  return count
}

const WORD_RUN_RE = /[\p{L}\p{N}]+/gu
const ANY_SPACE_RE = /\s/u

const isAsciiAlpha = (c: number) =>
  (c >= 65 && c <= 90) || (c >= 97 && c <= 122)

const isAsciiDigit = (c: number) => c >= 48 && c <= 57

const isAsciiSpace = (c: number) =>
  c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x0b || c === 0x0c

// Exact UAX #29 per-token ASCII state machine + deduplicated batched Intl.Segmenter fallback
// for non-ASCII / leading-'_' tokens. Eliminates both whole-doc ICU scans and per-token ICU setup.
const countWordsIntlFast = (
  text: string,
  locale: string | undefined,
): number => {
  const len = text.length
  let words = 0
  let tokenFreq: Map<string, number> | null = null
  let i = 0
  while (i < len) {
    while (i < len && isAsciiSpace(text.charCodeAt(i))) i += 1
    if (i >= len) break
    const tokStart = i
    let tokWords = 0
    // st: 0=none, 1=alpha, 2=digit, 3=underscore(after word)
    let st = 0
    let needsSeg = false
    while (i < len) {
      const c = text.charCodeAt(i)
      if (isAsciiSpace(c)) break
      if (needsSeg) {
        i += 1
        continue
      }
      if (c > 0x7f) {
        needsSeg = true
        i += 1
        continue
      }
      if (isAsciiAlpha(c)) {
        if (st === 0) tokWords += 1
        st = 1
      } else if (isAsciiDigit(c)) {
        if (st === 0) tokWords += 1
        st = 2
      } else if (c === 95 /* '_' */) {
        if (st === 0) {
          needsSeg = true
        } else {
          st = 3
        }
      } else if (c === 39 || c === 46 || c === 58 || c === 44 || c === 59) {
        if (i + 1 < len) {
          const n = text.charCodeAt(i + 1)
          if (st === 1 && isAsciiAlpha(n) && (c === 39 || c === 46 || c === 58)) {
            i += 1
            continue
          }
          if (st === 2 && isAsciiDigit(n) && (c === 39 || c === 44 || c === 46 || c === 59)) {
            i += 1
            continue
          }
          if (n > 0x7f) {
            needsSeg = true
            i += 1
            continue
          }
        }
        st = 0
      } else {
        st = 0
      }
      i += 1
    }
    if (!needsSeg) {
      words += tokWords
    } else {
      const tok = text.slice(tokStart, i)
      if (tokenFreq === null) tokenFreq = new Map()
      tokenFreq.set(tok, (tokenFreq.get(tok) ?? 0) + 1)
    }
  }
  if (tokenFreq !== null) {
    const seg = getCachedSegmenter(locale, 'word')
    for (const [tok, freq] of tokenFreq) {
      let c = 0
      for (const part of seg.segment(tok)) {
        if (part.isWordLike) c += 1
      }
      words += c * freq
    }
  }
  return words
}

const countWords = (
  text: string,
  locale: string | undefined,
  mode: 'intl' | 'fallback',
): number => {
  if (text.length === 0) return 0
  if (mode === 'intl' && hasIntlSegmenter()) {
    return countWordsIntlFast(text, locale)
  }
  const runs = text.match(WORD_RUN_RE)
  const runLen = runs ? runs.length : 0
  if (runLen <= 1 && !ANY_SPACE_RE.test(text)) {
    return countGraphemes(text, locale, 'fallback')
  }
  return runLen
}

const caretOffset = (source: string, selection?: MarkdownEditorMetricsSelection) => {
  if (!selection) return source.length
  const start = Math.max(0, Math.min(source.length, selection.start))
  const end = Math.max(0, Math.min(source.length, selection.end))
  if (start === end) return start
  return selection.direction === 'backward' ? start : end
}

const scanLineStarts = (
  source: string,
  starts: number[],
  from = 0,
  to = source.length,
) => {
  for (let index = from; index < to; index += 1) {
    const code = source.charCodeAt(index)
    if (code !== 10 && code !== 13) continue
    if (code === 13 && index + 1 < source.length && source.charCodeAt(index + 1) === 10) {
      // A CRLF straddling this window ends outside the scan.
      if (index + 1 === to) break
      index += 1
    }
    starts.push(index + 1)
  }
  return starts
}

const lineStartsInRaw = (source: string) => scanLineStarts(source, [0])

const lineColumnAt = (starts: readonly number[], offset: number) => {
  let low = 0
  let high = starts.length
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (starts[middle]! <= offset) low = middle + 1
    else high = middle
  }
  const index = Math.max(0, low - 1)
  return { line: index + 1, column: offset - starts[index]! }
}

const whitespaceCount = (value: string) => {
  let count = 0
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i)
    if (c <= 0x20) {
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x0b || c === 0x0c) {
        count += 1
      }
    } else if (c >= 0xa0 && ANY_SPACE_RE.test(value[i]!)) {
      count += 1
    }
  }
  return count
}

const SEGMENT_CONTEXT_CODE_UNITS = [64, 128, 256, 512, 1_024, 2_048, 4_096] as const

const isHighSurrogateCode = (code: number) => code >= 0xd800 && code <= 0xdbff
const isLowSurrogateCode = (code: number) => code >= 0xdc00 && code <= 0xdfff

const isWsAt = (source: string, index: number) => {
  const c = source.charCodeAt(index)
  if (c <= 0x20) {
    return c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x0b || c === 0x0c
  }
  return c >= 0xa0 && ANY_SPACE_RE.test(source[index]!)
}

const segmentWindow = (
  source: string,
  from: number,
  to: number,
  contextCodeUnits: number,
) => {
  const lowerBound = Math.max(0, from - contextCodeUnits)
  const upperBound = Math.min(source.length, to + contextCodeUnits)
  let start = from
  while (start > lowerBound && !isWsAt(source, start - 1)) start -= 1
  while (start > lowerBound && isWsAt(source, start - 1)) start -= 1
  let end = to
  while (end < upperBound && !isWsAt(source, end)) end += 1
  while (end < upperBound && isWsAt(source, end)) end += 1
  if (
    start > 0 &&
    start < source.length &&
    isLowSurrogateCode(source.charCodeAt(start)) &&
    isHighSurrogateCode(source.charCodeAt(start - 1))
  ) {
    start -= 1
  }
  if (
    end > 0 &&
    end < source.length &&
    isHighSurrogateCode(source.charCodeAt(end - 1)) &&
    isLowSurrogateCode(source.charCodeAt(end))
  ) {
    end += 1
  }
  return { start, end }
}

const boundedSegmentDelta = (
  source: string,
  next: string,
  change: MarkdownEditorMetricsChange,
  locale: string | undefined,
  mode: 'intl' | 'fallback',
) => {
  const codeUnitDelta = change.insert.length - (change.to - change.from)
  let previous:
    | { readonly graphemeCount: number; readonly wordCount: number }
    | undefined
  let matchingExpansions = 0
  let scannedCodeUnits = 0

  for (const contextCodeUnits of SEGMENT_CONTEXT_CODE_UNITS) {
    const lowerBound = Math.max(0, change.from - contextCodeUnits)
    const upperBound = Math.min(source.length, change.to + contextCodeUnits)
    const oldWindow = segmentWindow(
      source,
      change.from,
      change.to,
      contextCodeUnits,
    )
    const newWindow = {
      start: oldWindow.start,
      end: oldWindow.end + codeUnitDelta,
    }
    const removed = source.slice(oldWindow.start, oldWindow.end)
    const inserted = next.slice(newWindow.start, newWindow.end)
    scannedCodeUnits += removed.length + inserted.length
    const current = {
      graphemeCount:
        countGraphemes(inserted, locale, mode) -
        countGraphemes(removed, locale, mode),
      wordCount:
        countWords(inserted, locale, mode) - countWords(removed, locale, mode),
    }
    // If segmentWindow terminated at whitespace (or document BOF/EOF) within bounds,
    // larger contextCodeUnits produce the exact same substring — no need to re-segment 3x!
    if (
      (oldWindow.start > lowerBound || oldWindow.start === 0) &&
      (oldWindow.end < upperBound || oldWindow.end === source.length)
    ) {
      return { ...current, scannedCodeUnits }
    }
    const matchesPrevious =
      previous &&
      previous.graphemeCount === current.graphemeCount &&
      previous.wordCount === current.wordCount
    matchingExpansions = matchesPrevious ? matchingExpansions + 1 : 0
    previous = current
    if (matchingExpansions >= 2) {
      return { ...current, scannedCodeUnits }
    }
  }

  return {
    ...(previous ?? { graphemeCount: 0, wordCount: 0 }),
    scannedCodeUnits,
  }
}

const isUsableIncrementalChange = (
  source: string,
  next: string,
  change: MarkdownEditorMetricsChange,
) => {
  if (
    !Number.isInteger(change.from) ||
    !Number.isInteger(change.to) ||
    change.from < 0 ||
    change.to < change.from ||
    change.to > source.length ||
    next.length !==
      source.length - (change.to - change.from) + change.insert.length ||
    next.slice(change.from, change.from + change.insert.length) !==
      change.insert
  ) {
    return false
  }
  const prefixMatches =
    change.from === 0 || source[change.from - 1] === next[change.from - 1]
  const suffixMatches =
    change.to === source.length ||
    source[change.to] === next[change.from + change.insert.length]
  return prefixMatches && suffixMatches
}

// Gap-offset line starts table: O(1) amortized on same-line keystrokes, O(log L) lookup.
interface GapLineTable {
  starts: number[]
  gapIndex: number
  suffixDelta: number
}

const getGapLineStart = (table: GapLineTable, index: number): number =>
  index < table.gapIndex
    ? table.starts[index]!
    : table.starts[index]! + table.suffixDelta

const lineColumnAtGap = (table: GapLineTable, offset: number) => {
  const len = table.starts.length
  let low = 0
  let high = len
  while (low < high) {
    const mid = (low + high) >>> 1
    if (getGapLineStart(table, mid) <= offset) low = mid + 1
    else high = mid
  }
  const index = Math.max(0, low - 1)
  return { line: index + 1, column: offset - getGapLineStart(table, index) }
}

const moveLineTableGap = (table: GapLineTable, targetGap: number) => {
  const { starts, gapIndex, suffixDelta } = table
  if (suffixDelta !== 0) {
    if (targetGap > gapIndex) {
      for (let i = gapIndex; i < targetGap; i += 1) {
        starts[i] = starts[i]! + suffixDelta
      }
    } else if (targetGap < gapIndex) {
      for (let i = targetGap; i < gapIndex; i += 1) {
        starts[i] = starts[i]! - suffixDelta
      }
    }
  }
  table.gapIndex = targetGap
}

const hasNewlineChar = (text: string, from: number, to: number): boolean => {
  for (let i = from; i < to; i += 1) {
    const c = text.charCodeAt(i)
    if (c === 0x0a || c === 0x0d) return true
  }
  return false
}

const updateGapLineTable = (
  table: GapLineTable,
  oldSource: string,
  nextSource: string,
  change: MarkdownEditorMetricsChange,
) => {
  const delta = change.insert.length - (change.to - change.from)
  const scanStart = Math.max(0, change.from - 1)
  const oldScanEnd = Math.min(oldSource.length, change.to + 2)
  const newScanEnd = Math.max(
    scanStart,
    Math.min(nextSource.length, oldScanEnd + delta),
  )

  // Fast path: no newline in removed region, inserted text, or split/joined CRLF pair.
  // Simply move gap to the line after change.from and add delta to suffixDelta in O(1) amortized!
  const prevIsCr = change.from > 0 && oldSource.charCodeAt(change.from - 1) === 13
  const nextIsLf = change.to < oldSource.length && oldSource.charCodeAt(change.to) === 10
  if (
    !hasNewlineChar(oldSource, change.from, change.to) &&
    !hasNewlineChar(change.insert, 0, change.insert.length) &&
    !(prevIsCr && nextIsLf)
  ) {
    const len = table.starts.length
    let lo = 0
    let hi = len
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (getGapLineStart(table, mid) <= change.from) lo = mid + 1
      else hi = mid
    }
    moveLineTableGap(table, lo)
    table.suffixDelta += delta
    return newScanEnd - scanStart
  }

  // General path: localize edited line-start range via binary search, update gap, splice in place.
  const len = table.starts.length
  let lo = 0
  let hi = len
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (getGapLineStart(table, mid) <= scanStart) lo = mid + 1
    else hi = mid
  }
  const prefixCount = lo

  lo = prefixCount
  hi = len
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (getGapLineStart(table, mid) <= oldScanEnd) lo = mid + 1
    else hi = mid
  }
  const suffixStart = lo

  moveLineTableGap(table, suffixStart)
  const midStarts = scanLineStarts(nextSource, [], scanStart, newScanEnd)
  const filteredMid: number[] = []
  let last = prefixCount > 0 ? table.starts[prefixCount - 1]! : -1
  for (let i = 0; i < midStarts.length; i += 1) {
    const v = midStarts[i]!
    if (v !== last) {
      filteredMid.push(v)
      last = v
    }
  }
  // Drop duplicate if first suffix element after delta equals last mid element
  let dropSuffix = 0
  if (
    suffixStart < table.starts.length &&
    table.starts[suffixStart]! + table.suffixDelta + delta === last
  ) {
    dropSuffix = 1
  }
  const deleteCount = suffixStart - prefixCount + dropSuffix
  if (deleteCount === filteredMid.length) {
    for (let i = 0; i < filteredMid.length; i += 1) {
      table.starts[prefixCount + i] = filteredMid[i]!
    }
  } else {
    table.starts.splice(prefixCount, deleteCount, ...filteredMid)
  }
  table.gapIndex = prefixCount + filteredMid.length
  table.suffixDelta += delta
  return newScanEnd - scanStart
}

const segmenterMode = (options: MarkdownEditorMetricsOptions): 'intl' | 'fallback' => {
  if (options.segmenter === 'fallback') return 'fallback'
  if (options.segmenter === 'intl') return hasIntlSegmenter() ? 'intl' : 'fallback'
  return hasIntlSegmenter() ? 'intl' : 'fallback'
}

const utf8ByteLength = (value: string) => {
  let bytes = 0
  const len = value.length
  for (let i = 0; i < len; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x80) {
      bytes += 1
    } else if (code < 0x800) {
      bytes += 2
    } else if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      i + 1 < len &&
      value.charCodeAt(i + 1) >= 0xdc00 &&
      value.charCodeAt(i + 1) <= 0xdfff
    ) {
      bytes += 4
      i += 1
    } else {
      bytes += 3
    }
  }
  return bytes
}

interface SelectionWindow {
  start: number
  end: number
  count: number
}

// As in the transaction store, a restart must rule out unbounded left
// context from Indic linkers/extends, emoji ZWJ sequences and flag pairs.
const GRAPHEME_RESTART =
  /[^\p{Grapheme_Extend}\p{Emoji_Modifier}\p{Regional_Indicator}\u200d]/u
const PICTOGRAPHS = /^\p{Extended_Pictographic}{2}$/u

// Look for a cut where counting both halves separately gives the same
// result as countGraphemes on the whole slice. Search into the overlap.
const selectionCut = (
  source: string,
  offset: number,
  step: 1 | -1,
  mode: 'intl' | 'fallback',
  locale: string | undefined,
  overlap: number,
) => {
  if (mode === 'fallback') {
    const left = source.charCodeAt(offset - 1)
    const right = source.charCodeAt(offset)
    return left >= 0xd800 &&
      left <= 0xdbff &&
      right >= 0xdc00 &&
      right <= 0xdfff
      ? offset + step
      : offset
  }
  const from = step > 0 ? offset : offset - 15
  const limit = from + 16
  let complexRun = true
  for (let i = offset; i >= from && i < limit; i += step) {
    const code = source.charCodeAt(i)
    if (isSafeStandaloneGraphemeCode(code)) {
      // The counter can consume a trailing safe character after CR.
      if (source.charCodeAt(i - 1) !== 0x0d) return i
      complexRun = false
    } else if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      PICTOGRAPHS.test(source.slice(i - 2, i + 2))
    ) {
      // Two adjacent supplementary pictographs cannot join without a ZWJ.
      return i
    }
  }
  if (!complexRun || overlap < 512) return -1

  // Within one Intl run, skip an initial low surrogate and restart at
  // a scalar with no continuing context. Require a second element and
  // leave room for a possible clipped surrogate at the right edge.
  const first = source.charCodeAt(from)
  const edge = first >= 0xdc00 && first <= 0xdfff ? from + 1 : from
  const part = source.slice(edge, limit)
  const found = part.search(GRAPHEME_RESTART)
  if (found < 0) return -1
  const anchor = edge + found
  const segmenter = getCachedSegmenter(locale, 'grapheme')
  const units = segmenter.segment(source.slice(anchor, limit))[Symbol.iterator]()
  units.next()
  const next = units.next()
  if (next.done || anchor + next.value.index >= limit - 1) return -1
  return anchor + next.value.index
}

const countSelection = (
  source: string,
  start: number,
  end: number,
  locale: string | undefined,
  mode: 'intl' | 'fallback',
  previous?: SelectionWindow,
) => {
  if (
    !previous ||
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end > source.length
  ) {
    return countGraphemes(source.slice(start, end), locale, mode)
  }

  const oldStart = previous.start
  const oldEnd = previous.end
  if (start === oldStart && end === oldEnd) return previous.count
  const a = Math.max(start, oldStart)
  const b = Math.min(end, oldEnd)
  const overlap = b - a
  const moved = Math.abs(start - oldStart) + Math.abs(end - oldEnd)
  let count: number | undefined
  if (overlap >= 128 && 2 * moved < end - start) {
    const left =
      start === oldStart ? a : selectionCut(source, a, 1, mode, locale, overlap)
    const right =
      end === oldEnd ? b : selectionCut(source, b, -1, mode, locale, overlap)
    if (left >= 0 && right >= 0) {
      const measure = (from: number, to: number) =>
        countGraphemes(source.slice(from, to), locale, mode)
      // Subtract the old edges and add the new ones. The common interior cancels.
      count = previous.count
      if (start !== oldStart)
        count += measure(start, left) - measure(oldStart, left)
      if (end !== oldEnd) count += measure(right, end) - measure(right, oldEnd)
    }
  }
  previous.count =
    count ?? countGraphemes(source.slice(start, end), locale, mode)
  previous.start = start
  previous.end = end
  return previous.count
}

const finish = (
  source: string,
  options: MarkdownEditorMetricsOptions & { readonly selection?: MarkdownEditorMetricsSelection },
  counts: {
    readonly graphemeCount: number
    readonly wordCount: number
    readonly scannedCodeUnits: number
    readonly lineStarts?: readonly number[]
    readonly lineTable?: GapLineTable
    readonly whitespaceCount: number
    readonly byteCount?: number
  },
  selectionWindow?: SelectionWindow,
  sessionSource = source,
): MarkdownEditorMetrics => {
  const mode = segmenterMode(options)
  const caret = caretOffset(source, options.selection)
  const point = counts.lineTable
    ? lineColumnAtGap(counts.lineTable, caret)
    : lineColumnAt(counts.lineStarts!, caret)
  const totalLines = counts.lineTable
    ? counts.lineTable.starts.length
    : counts.lineStarts!.length
  const selectionLength = options.selection
    ? Math.abs(options.selection.end - options.selection.start)
    : 0
  let graphemeSelectionLength = 0
  if (selectionLength > 0 && options.selection) {
    const selStart = Math.min(options.selection.start, options.selection.end)
    const selEnd = Math.max(options.selection.start, options.selection.end)
    if (selStart === 0 && selEnd === source.length) {
      // O(1) Ctrl+A fast path: entire document is selected, reuse counts.graphemeCount
      graphemeSelectionLength = counts.graphemeCount
    } else {
      graphemeSelectionLength = countSelection(
        source,
        selStart,
        selEnd,
        options.locale,
        mode,
        selectionLength >= 128 && source === sessionSource ? selectionWindow : undefined,
      )
    }
  }
  const spaceless = source.length > 0 && counts.whitespaceCount === 0
  const tokenCount =
    spaceless && counts.wordCount <= 1 && counts.graphemeCount > 1
      ? counts.graphemeCount
      : counts.wordCount
  return Object.freeze({
    codeUnitLength: source.length,
    graphemeCount: counts.graphemeCount,
    wordCount: counts.wordCount,
    tokenCount,
    lineCount: source.length === 0 ? 1 : totalLines,
    caretLine: point.line,
    caretColumn: point.column,
    selectionLength,
    graphemeSelectionLength,
    segmenter: mode,
    scannedCodeUnits: counts.scannedCodeUnits,
    ...(options.includeBytes
      ? { byteCount: counts.byteCount ?? utf8ByteLength(source) }
      : {}),
  })
}

export const calculateMarkdownEditorMetrics = (
  source: string,
  options: MarkdownEditorMetricsOptions & {
    readonly selection?: MarkdownEditorMetricsSelection
  } = {},
): MarkdownEditorMetrics => {
  const mode = segmenterMode(options)
  return finish(source, options, {
    graphemeCount: countGraphemes(source, options.locale, mode),
    wordCount: countWords(source, options.locale, mode),
    scannedCodeUnits: source.length,
    lineStarts: lineStartsInRaw(source),
    whitespaceCount: whitespaceCount(source),
  })
}

export const createMarkdownEditorMetricsSession = (
  initial: MarkdownEditorMetricsOptions = {},
) => {
  let source = ''
  let metrics = calculateMarkdownEditorMetrics('', initial)
  let lineTable: GapLineTable = {
    starts: lineStartsInRaw(''),
    gapIndex: 1,
    suffixDelta: 0,
  }
  // Store only numeric endpoints and the exact count of a partial slice.
  // Incremental document totals are never used to infer partial selections.
  const selectionWindow: SelectionWindow = { start: 0, end: 0, count: 0 }
  let cachedByteCount = 0
  let cachedWhitespaceCount = 0
  let configuration = `${segmenterMode(initial)}:${initial.locale ?? ''}`

  const calculate = (
    next: string,
    options: MarkdownEditorMetricsOptions & {
      readonly selection?: MarkdownEditorMetricsSelection
      readonly change?: MarkdownEditorMetricsChange
    } = {},
  ) => {
    const merged = { ...initial, ...options }
    const change = options.change
    const nextConfiguration = `${segmenterMode(merged)}:${merged.locale ?? ''}`
    if (
      !change ||
      source.length === 0 ||
      nextConfiguration !== configuration ||
      !isUsableIncrementalChange(source, next, change)
    ) {
      selectionWindow.end = 0
      source = next
      const starts = lineStartsInRaw(next)
      lineTable = { starts, gapIndex: starts.length, suffixDelta: 0 }
      cachedByteCount = merged.includeBytes ? utf8ByteLength(next) : -1
      cachedWhitespaceCount = whitespaceCount(next)
      const mode = segmenterMode(merged)
      metrics = finish(next, merged, {
        graphemeCount: countGraphemes(next, merged.locale, mode),
        wordCount: countWords(next, merged.locale, mode),
        scannedCodeUnits: next.length,
        lineTable,
        whitespaceCount: cachedWhitespaceCount,
        byteCount: cachedByteCount >= 0 ? cachedByteCount : undefined,
      }, selectionWindow)
      configuration = nextConfiguration
      return metrics
    }
    if (change.from === change.to && change.insert.length === 0) {
      if (merged.includeBytes && cachedByteCount < 0) {
        cachedByteCount = utf8ByteLength(next)
      }
      metrics = finish(next, merged, {
        graphemeCount: metrics.graphemeCount,
        wordCount: metrics.wordCount,
        scannedCodeUnits: 0,
        lineTable,
        whitespaceCount: cachedWhitespaceCount,
        byteCount: cachedByteCount >= 0 ? cachedByteCount : undefined,
      }, selectionWindow, source)
      return metrics
    }
    const mode = segmenterMode(merged)
    const segmentDelta = boundedSegmentDelta(
      source,
      next,
      change,
      merged.locale,
      mode,
    )
    const delta = change.insert.length - (change.to - change.from)
    const graphemeCount = Math.max(
      0,
      metrics.graphemeCount + segmentDelta.graphemeCount,
    )
    const wordCount = Math.max(
      0,
      metrics.wordCount + segmentDelta.wordCount,
    )
    const removedChange = source.slice(change.from, change.to)
    let byteWindowScanned = 0
    if (cachedByteCount >= 0) {
      const byteWindowStart = Math.max(0, change.from - 1)
      const oldByteWindowEnd = Math.min(source.length, change.to + 1)
      const newByteWindowEnd = oldByteWindowEnd + delta
      const oldByteWindow = source.slice(byteWindowStart, oldByteWindowEnd)
      const newByteWindow = next.slice(byteWindowStart, newByteWindowEnd)
      byteWindowScanned = oldByteWindow.length + newByteWindow.length
      cachedByteCount = Math.max(
        0,
        cachedByteCount -
          utf8ByteLength(oldByteWindow) +
          utf8ByteLength(newByteWindow),
      )
    } else if (merged.includeBytes) {
      cachedByteCount = utf8ByteLength(next)
    }
    cachedWhitespaceCount = Math.max(
      0,
      cachedWhitespaceCount -
        whitespaceCount(removedChange) +
        whitespaceCount(change.insert),
    )
    const lineScanned = updateGapLineTable(lineTable, source, next, change)
    selectionWindow.end = 0
    source = next
    metrics = finish(next, merged, {
      graphemeCount,
      wordCount,
      scannedCodeUnits:
        segmentDelta.scannedCodeUnits +
        byteWindowScanned +
        lineScanned,
      lineTable,
      whitespaceCount: cachedWhitespaceCount,
      byteCount: cachedByteCount >= 0 ? cachedByteCount : undefined,
    }, selectionWindow)
    return metrics
  }

  return {
    calculate,
    current: () => metrics,
  }
}

export type MarkdownEditorMetricsMutationKind =
  | 'whitespace-only-words'
  | 'normalized-offset'
  | 'code-unit-character'
  | 'full-rescan'

export const evaluateMarkdownEditorMetricsMutations = (source = '你好世界') => {
  const authority = calculateMarkdownEditorMetrics(source, {
    locale: 'zh-CN',
    selection: { start: 0, end: 0 },
  })
  const whitespaceWords = source.trim().split(/\s+/).filter(Boolean).length
  const nfc = source.replace(/\r\n/g, '\n').replace(/^\uFEFF/, '')
  const crlf = `\uFEFF${source.replace(/\n/g, '\r\n')}`
  const raw = calculateMarkdownEditorMetrics(crlf, {
    selection: { start: Math.min(5, crlf.length), end: Math.min(5, crlf.length) },
  })
  const folded = calculateMarkdownEditorMetrics(nfc, {
    selection: { start: Math.min(5, nfc.length), end: Math.min(5, nfc.length) },
  })
  const map = createMarkdownSourceCoordinateMap(crlf)
  const mapped = map.toRawLineColumn(Math.min(5, crlf.length))
  const family = '👨‍👩‍👧‍👦'
  const emoji = calculateMarkdownEditorMetrics(family)
  const session = createMarkdownEditorMetricsSession()
  const large = `${'word '.repeat(20_000)}end`
  session.calculate(large)
  const next = `${large}!`
  const incremental = session.calculate(next, {
    change: { from: large.length, to: large.length, insert: '!' },
  })
  return Object.freeze({
    authority,
    mutations: Object.freeze([
      Object.freeze({
        kind: 'whitespace-only-words' as const,
        equivalent: authority.tokenCount === whitespaceWords && source === '你好世界',
        accepted: false,
      }),
      Object.freeze({
        kind: 'normalized-offset' as const,
        equivalent:
          raw.caretLine === folded.caretLine &&
          raw.caretColumn === folded.caretColumn &&
          (raw.caretLine !== mapped.line || raw.caretColumn !== mapped.column),
        accepted: false,
      }),
      Object.freeze({
        kind: 'code-unit-character' as const,
        equivalent: emoji.graphemeCount === family.length && family.length > 1,
        accepted: false,
      }),
      Object.freeze({
        kind: 'full-rescan' as const,
        equivalent: incremental.scannedCodeUnits === next.length,
        accepted: false,
      }),
    ]),
  })
}
