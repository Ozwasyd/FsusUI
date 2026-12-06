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

const isPureAsciiNoCr = (text: string): boolean => {
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i)
    if (c > 0x7f || c === 0x0d) return false
  }
  return true
}

const countGraphemes = (
  text: string,
  locale: string | undefined,
  mode: 'intl' | 'fallback',
): number => {
  if (text.length === 0) return 0
  if (isPureAsciiNoCr(text)) return text.length
  if (mode === 'intl' && hasIntlSegmenter()) {
    let count = 0
    const segments = getCachedSegmenter(locale, 'grapheme').segment(text)
    const iterator = segments[Symbol.iterator]()
    while (!iterator.next().done) {
      count += 1
    }
    return count
  }
  let count = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) i += 1
    }
    count += 1
  }
  return count
}

const WORD_RUN_RE = /[\p{L}\p{N}]+/gu
const ANY_SPACE_RE = /\s/u

const countWords = (
  text: string,
  locale: string | undefined,
  mode: 'intl' | 'fallback',
): number => {
  if (text.length === 0) return 0
  if (mode === 'intl' && hasIntlSegmenter()) {
    let count = 0
    for (const part of getCachedSegmenter(locale, 'word').segment(text)) {
      if (part.isWordLike) count += 1
    }
    return count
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
    const character = source[index]
    if (character !== '\r' && character !== '\n') continue
    if (character === '\r' && source[index + 1] === '\n') {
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

const updateLineStarts = (
  previous: readonly number[],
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

  // Binary search prefix count (<= scanStart) and suffix start (> oldScanEnd) in O(log L)
  let lo = 0
  let hi = previous.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (previous[mid]! <= scanStart) lo = mid + 1
    else hi = mid
  }
  const prefixCount = lo

  lo = prefixCount
  hi = previous.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (previous[mid]! <= oldScanEnd) lo = mid + 1
    else hi = mid
  }
  const suffixStart = lo

  const midStarts = scanLineStarts(nextSource, [], scanStart, newScanEnd)
  const starts: number[] = []
  let last = -1
  const pushUnique = (v: number) => {
    if (starts.length === 0 || v !== last) {
      starts.push(v)
      last = v
    }
  }
  for (let i = 0; i < prefixCount; i += 1) pushUnique(previous[i]!)
  for (let i = 0; i < midStarts.length; i += 1) pushUnique(midStarts[i]!)
  for (let i = suffixStart; i < previous.length; i += 1) {
    pushUnique(previous[i]! + delta)
  }

  return {
    starts,
    scannedCodeUnits: newScanEnd - scanStart,
  }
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

const finish = (
  source: string,
  options: MarkdownEditorMetricsOptions & { readonly selection?: MarkdownEditorMetricsSelection },
  counts: {
    readonly graphemeCount: number
    readonly wordCount: number
    readonly scannedCodeUnits: number
    readonly lineStarts: readonly number[]
    readonly whitespaceCount: number
    readonly byteCount?: number
  },
): MarkdownEditorMetrics => {
  const mode = segmenterMode(options)
  const caret = caretOffset(source, options.selection)
  const point = lineColumnAt(counts.lineStarts, caret)
  const selectionLength = options.selection
    ? Math.abs(options.selection.end - options.selection.start)
    : 0
  const selected = options.selection
    ? source.slice(
        Math.min(options.selection.start, options.selection.end),
        Math.max(options.selection.start, options.selection.end),
      )
    : ''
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
    lineCount: source.length === 0 ? 1 : counts.lineStarts.length,
    caretLine: point.line,
    caretColumn: point.column,
    selectionLength,
    graphemeSelectionLength: selected
      ? countGraphemes(selected, options.locale, mode)
      : 0,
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
  let lineStarts = lineStartsInRaw('')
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
      source = next
      lineStarts = lineStartsInRaw(next)
      metrics = calculateMarkdownEditorMetrics(next, merged)
      cachedByteCount = utf8ByteLength(next)
      cachedWhitespaceCount = whitespaceCount(next)
      configuration = nextConfiguration
      return metrics
    }
    if (change.from === change.to && change.insert.length === 0) {
      metrics = finish(next, merged, {
        graphemeCount: metrics.graphemeCount,
        wordCount: metrics.wordCount,
        scannedCodeUnits: 0,
        lineStarts,
        whitespaceCount: cachedWhitespaceCount,
        byteCount: cachedByteCount,
      })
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
    const byteWindowStart = Math.max(0, change.from - 1)
    const oldByteWindowEnd = Math.min(source.length, change.to + 1)
    const newByteWindowEnd = oldByteWindowEnd + delta
    const oldByteWindow = source.slice(byteWindowStart, oldByteWindowEnd)
    const newByteWindow = next.slice(byteWindowStart, newByteWindowEnd)
    cachedByteCount = Math.max(
      0,
      cachedByteCount -
        utf8ByteLength(oldByteWindow) +
        utf8ByteLength(newByteWindow),
    )
    cachedWhitespaceCount = Math.max(
      0,
      cachedWhitespaceCount -
        whitespaceCount(removedChange) +
        whitespaceCount(change.insert),
    )
    const lineUpdate = updateLineStarts(lineStarts, source, next, change)
    lineStarts = lineUpdate.starts
    source = next
    metrics = finish(next, merged, {
      graphemeCount,
      wordCount,
      scannedCodeUnits:
        segmentDelta.scannedCodeUnits +
        oldByteWindow.length +
        newByteWindow.length +
        lineUpdate.scannedCodeUnits,
      lineStarts,
      whitespaceCount: cachedWhitespaceCount,
      byteCount: cachedByteCount,
    })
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
