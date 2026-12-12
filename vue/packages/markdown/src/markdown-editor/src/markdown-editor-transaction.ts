import {
  MarkdownRuntimeError,
  type MarkdownDocumentIdentity,
  type MarkdownStableProjection,
} from '@fsusui/wasm/markdown-runtime'

export type MarkdownEditorSelectionDirection = 'backward' | 'forward' | 'none'

export interface MarkdownEditorSelection {
  readonly direction?: MarkdownEditorSelectionDirection
  readonly end: number
  readonly start: number
}

/** Snapshot of textarea state captured on beforeinput for merge/history. */
export interface BeforeInputSnapshot {
  readonly data: string | null
  readonly inputType: string
  readonly selection: MarkdownEditorSelection
  readonly value: string
}

export interface MarkdownEditorResolvedSelection extends MarkdownEditorSelection {
  readonly direction: MarkdownEditorSelectionDirection
}

export interface MarkdownEditorChange {
  readonly from: number
  readonly insert: string
  readonly to: number
}

export type MarkdownEditorTransactionOrigin =
  | 'input'
  | 'command'
  | 'paste'
  | 'drop'
  | 'programmatic'
  | 'external'

export type MarkdownEditorHistoryMode = 'merge' | 'separate' | 'skip'

export interface MarkdownEditorTransaction {
  readonly changes: readonly MarkdownEditorChange[]
  readonly documentIdentity?: MarkdownEditorDocumentIdentity
  readonly expectedRevision?: number
  readonly externalUpdate?: MarkdownEditorExternalUpdatePolicy
  readonly history: MarkdownEditorHistoryMode
  readonly metadata?: Readonly<Record<string, unknown>>
  readonly origin: MarkdownEditorTransactionOrigin
  readonly selection?: MarkdownEditorSelection
}

export type MarkdownEditorExternalUpdatePolicy = 'rebase' | 'reset'

export type MarkdownEditorTransactionRejection =
  | 'disabled'
  | 'composition-active'
  | 'document-mismatch'
  | 'invalid-change'
  | 'invalid-external-update'
  | 'invalid-selection'
  | 'no-history'
  | 'stale-revision'

export interface MarkdownEditorHistoryState {
  readonly canRedo: boolean
  readonly canUndo: boolean
  readonly redoDepth: number
  readonly retainedUnits: number
  readonly undoDepth: number
}

export interface MarkdownEditorDispatchResult {
  readonly accepted: boolean
  readonly beforeRevision: number
  readonly documentIdentity: MarkdownEditorDocumentIdentity
  readonly history: MarkdownEditorHistoryState
  readonly positionMap?: MarkdownEditorPositionMap
  readonly reason?: MarkdownEditorTransactionRejection
  readonly revision: number
  readonly selection: MarkdownEditorResolvedSelection
  readonly value: string
}

export interface MarkdownEditorTransactionEvent extends MarkdownEditorDispatchResult {
  readonly transaction: MarkdownEditorTransaction
}

/** A stable identity for a document; callers must replace it on document switch. */
export interface MarkdownEditorDocumentIdentity {
  readonly epoch: number
  readonly id: string
}

export const createMarkdownEditorInputTransaction = (
  from: number,
  to: number,
  insert: string,
  selectionStart: number,
  selectionEnd = selectionStart,
  direction: MarkdownEditorSelection['direction'] = 'none',
): MarkdownEditorTransaction =>
  Object.freeze({
    changes: Object.freeze([{ from, to, insert }]),
    history: 'separate' as const,
    origin: 'input' as const,
    selection: Object.freeze({
      direction,
      start: selectionStart,
      end: selectionEnd,
    }),
  })

export interface MarkdownEditorCommandAnchor {
  readonly end: number
  readonly start: number
}

export type MarkdownEditorPositionAssociation = -1 | 1

export interface MarkdownEditorMappedRange {
  readonly deleted: boolean
  readonly partiallyDeleted: boolean
  readonly range?: MarkdownEditorCommandAnchor
}

export type MarkdownEditorRebasedAnchor =
  | {
      readonly end: number
      readonly start: number
      readonly status: 'mapped' | 'partial'
    }
  | { readonly status: 'deleted' }

/** Maps command anchors through committed transactions without exposing editor internals. */
export interface MarkdownEditorPositionMap {
  map(offset: number, association: MarkdownEditorPositionAssociation): number
  mapRange(range: MarkdownEditorCommandAnchor): MarkdownEditorMappedRange
  rebase(anchor: MarkdownEditorCommandAnchor): MarkdownEditorRebasedAnchor
}

export interface MarkdownEditorPositionMapOptions {
  readonly documentIdentity?: MarkdownDocumentIdentity
  readonly projection?: MarkdownStableProjection
  readonly source?: string
}

const mapMarkdownEditorOffset = (
  changes: readonly MarkdownEditorChange[],
  offset: number,
  association: MarkdownEditorPositionAssociation,
) => {
  let delta = 0
  for (const change of changes) {
    if (offset < change.from) break
    if (offset > change.to) {
      delta += change.insert.length - (change.to - change.from)
      continue
    }
    if (change.from === change.to) {
      if (association < 0) return change.from + delta
      delta += change.insert.length
      continue
    }
    return change.from + delta + (association > 0 ? change.insert.length : 0)
  }
  return offset + delta
}

// For sorted, non-overlapping edits, both affinities and removed UTF-16
// units can be resolved from the two boundaries of a range.
const indexPositionChanges = (changes: readonly MarkdownEditorChange[]) => {
  // Interleave the cumulative displacement and removed length before each edit.
  const prefix = new Float64Array(2 * (changes.length + 1))
  let previousTo = 0
  let delta = 0
  let removed = 0
  let maxDelta = 0
  for (let i = 0; i < changes.length; i += 1) {
    const { from, to, insert } = changes[i]!
    if (
      !Number.isSafeInteger(from) ||
      !Number.isSafeInteger(to) ||
      from < previousTo ||
      to < from ||
      typeof insert !== 'string'
    ) {
      return null
    }
    previousTo = to
    delta += insert.length - (to - from)
    if (!Number.isSafeInteger(delta)) return null
    maxDelta = Math.max(maxDelta, delta)
    removed += to - from
    prefix[2 * i + 2] = delta
    prefix[2 * i + 3] = removed
  }

  const firstChange = (offset: number, skipTouching: boolean) => {
    let lo = 0
    let hi = changes.length
    while (lo < hi) {
      const mid = lo + ((hi - lo) >>> 1)
      const to = changes[mid]!.to
      if (skipTouching ? to <= offset : to < offset) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  const map = (offset: number, association: MarkdownEditorPositionAssociation) => {
    // A replacement ending exactly at the offset wins over the next edit.
    let lo = firstChange(offset, false)
    const first = changes[lo]
    const displacement = prefix[2 * lo]!
    const before = prefix[2 * lo + 1]!
    if (!first || offset < first.from) {
      return { mapped: offset + displacement, removed: before }
    }
    const removed = before + (offset - first.from)
    if (association < 0) {
      return { mapped: first.from + displacement, removed }
    }
    // Right affinity crosses all coincident insertions and a replacement
    // starting there. Preserve the original order of additions at large offsets.
    if (first.from === first.to) {
      let hi = changes.length
      while (lo + 1 < hi) {
        const mid = lo + ((hi - lo) >>> 1)
        if (changes[mid]!.from === offset) lo = mid
        else hi = mid
      }
      if (changes[lo]!.from === changes[lo]!.to) {
        return { mapped: offset + prefix[2 * lo + 2]!, removed }
      }
    }
    const last = changes[lo]!
    return { mapped: last.from + prefix[2 * lo]! + last.insert.length, removed }
  }
  return { firstChange, map, maxDelta, prefix }
}

const assertRebaseOffset = (value: number, label: string, max: number) => {
  if (!Number.isInteger(value) || value < 0 || value > max) {
    throw new MarkdownRuntimeError(
      'protocol',
      `${label} ${String(value)} is outside the map`,
    )
  }
}

export const createMarkdownEditorPositionMap = (
  changes: readonly MarkdownEditorChange[],
  options: MarkdownEditorPositionMapOptions = {},
): MarkdownEditorPositionMap =>
  createPositionMapFromSnapshot(copyChanges(changes), options, false)

// Dispatch and replay own their snapshots and have validated the edit order.
// Standalone maps also accept unsorted input.
const createPositionMapFromSnapshot = (
  snapshot: readonly MarkdownEditorChange[],
  options: MarkdownEditorPositionMapOptions = {},
  ordered = true,
): MarkdownEditorPositionMap => {
  // Most transactions are small or never queried. A null index keeps the
  // sequential path for those inputs and malformed stand-alone maps.
  let indexed: ReturnType<typeof indexPositionChanges> | undefined =
    snapshot.length < 16 ? null : undefined
  const mapRange = (
    range: MarkdownEditorCommandAnchor,
  ): MarkdownEditorMappedRange => {
    if (
      !isFiniteInteger(range.start) ||
      !isFiniteInteger(range.end) ||
      range.start < 0 ||
      range.end < range.start
    ) {
      return Object.freeze({ deleted: true, partiallyDeleted: false })
    }

    if (indexed === undefined) indexed = indexPositionChanges(snapshot)
    const left = indexed?.map(range.start, -1)
    const right = indexed?.map(range.end, 1)
    let deletedUnits = 0
    if (left && right) {
      deletedUnits = right.removed - left.removed
    } else {
      for (const change of snapshot) {
        const overlapStart = Math.max(range.start, change.from)
        const overlapEnd = Math.min(range.end, change.to)
        if (overlapEnd > overlapStart) deletedUnits += overlapEnd - overlapStart
      }
    }
    const length = range.end - range.start
    const deleted = length > 0 && deletedUnits >= length
    const partiallyDeleted =
      length > 0 && deletedUnits > 0 && deletedUnits < length
    if (deleted) {
      return Object.freeze({ deleted: true, partiallyDeleted: false })
    }

    const start =
      left?.mapped ?? mapMarkdownEditorOffset(snapshot, range.start, -1)
    const end =
      right?.mapped ?? mapMarkdownEditorOffset(snapshot, range.end, 1)
    return Object.freeze({
      deleted: false,
      partiallyDeleted,
      range: Object.freeze({ end: Math.max(start, end), start }),
    })
  }

  let orderedChanges: readonly MarkdownEditorChange[] = snapshot
  if (!ordered && snapshot.length > 1) {
    let sorted = true
    for (let i = 1; i < snapshot.length; i += 1) {
      const prev = snapshot[i - 1]!
      const cur = snapshot[i]!
      if (
        prev.from > cur.from ||
        (prev.from === cur.from && prev.to > cur.to)
      ) {
        sorted = false
        break
      }
    }
    if (!sorted) {
      orderedChanges = [...snapshot].sort(
        (left, right) => left.from - right.from || left.to - right.to,
      )
    }
  }

  let initialSourceLength: number
  if (options.source !== undefined) {
    initialSourceLength = options.source.length
  } else {
    let maximumOffset = 0
    for (let i = 0; i < snapshot.length; i += 1) {
      const c = snapshot[i]!
      if (c.from > maximumOffset) maximumOffset = c.from
      if (c.to > maximumOffset) maximumOffset = c.to
    }
    let syntheticLength = Math.max(maximumOffset + 1, 1)
    for (let i = 0; i < orderedChanges.length; i += 1) {
      const c = orderedChanges[i]!
      syntheticLength =
        Math.max(c.to + 1, syntheticLength + c.insert.length) - (c.to - c.from)
    }
    initialSourceLength = Math.max(syntheticLength, maximumOffset + 1, 1)
  }

  return Object.freeze({
    map(offset: number, association: MarkdownEditorPositionAssociation) {
      if (!isFiniteInteger(offset) || offset < 0) {
        throw new RangeError(
          'position map offset must be a non-negative integer',
        )
      }
      if (association !== -1 && association !== 1) {
        throw new RangeError('position map association must be -1 or 1')
      }
      if (indexed === undefined) indexed = indexPositionChanges(snapshot)
      return (
        indexed?.map(offset, association).mapped ??
        mapMarkdownEditorOffset(snapshot, offset, association)
      )
    },
    mapRange,
    rebase(anchor: MarkdownEditorCommandAnchor) {
      // Keep anchorMap.remapRange semantics for overlaps and deleted points.
      let curStart = anchor.start
      let curEnd = anchor.end
      let sourceLen = initialSourceLength
      let status: 'mapped' | 'partial' = 'mapped'
      let delta = 0

      if (indexed === undefined) indexed = indexPositionChanges(snapshot)
      // Only skip edits when every ordered boundary is valid in its version
      // of the document. Otherwise retain validation and error order below.
      let index = 0
      const bounded =
        indexed &&
        orderedChanges[orderedChanges.length - 1]!.to <= sourceLen &&
        Number.isSafeInteger(sourceLen + indexed.maxDelta)
      if (indexed && bounded) {
        assertRebaseOffset(curStart, 'remap start', sourceLen)
        assertRebaseOffset(curEnd, 'remap end', sourceLen)
        const start = Math.min(curStart, curEnd)
        curEnd = Math.max(curStart, curEnd)
        curStart = start
        // Edits ending at or before the anchor translate both ends equally.
        index = indexed.firstChange(start, true)
        delta = indexed.prefix[2 * index]!
        if (delta !== 0) {
          curStart += delta
          curEnd += delta
          sourceLen += delta
        }
      }

      for (; index < orderedChanges.length; index += 1) {
        const change = orderedChanges[index]!
        const from = change.from + delta
        if (bounded && from > curEnd) break
        const to = change.to + delta

        assertRebaseOffset(curStart, 'remap start', sourceLen)
        assertRebaseOffset(curEnd, 'remap end', sourceLen)
        let start = Math.min(curStart, curEnd)
        let end = Math.max(curStart, curEnd)
        let stepPartial = false

        if (from !== to) {
          assertRebaseOffset(from, 'delete start', sourceLen)
          assertRebaseOffset(to, 'delete end', sourceLen)
          if (to < from) {
            throw new MarkdownRuntimeError('protocol', 'delete range is inverted')
          }
          const fullyCovered =
            start >= from &&
            end <= to &&
            (start < end || (start === end && start >= from && start < to))
          if (fullyCovered) {
            return Object.freeze({ status: 'deleted' as const })
          }
          const overlaps = start < to && end > from
          if (overlaps) {
            const nextStart = start < from ? start : from
            const nextEnd = end > to ? end - (to - from) : from
            curStart = nextStart
            curEnd = Math.max(nextStart, nextEnd)
            status = 'partial'
            const changeDelta = change.insert.length - (change.to - change.from)
            sourceLen += changeDelta
            delta += changeDelta
            continue
          }
          if (start >= to) {
            const delLen = to - from
            start -= delLen
            end -= delLen
          }
        }

        if (change.insert.length > 0) {
          assertRebaseOffset(from, 'insert at', sourceLen)
          const insertLen = change.insert.length
          if (from <= start) {
            start += insertLen
            end += insertLen
          } else if (from < end) {
            end += insertLen
            stepPartial = true
          }
        }

        if (stepPartial) status = 'partial'
        curStart = start
        curEnd = end
        const changeDelta = change.insert.length - (change.to - change.from)
        sourceLen += changeDelta
        delta += changeDelta
      }

      return Object.freeze({
        start: curStart,
        end: curEnd,
        status,
      })
    },
  })
}

export const composeMarkdownEditorPositionMapInstances = (
  maps: readonly MarkdownEditorPositionMap[],
): MarkdownEditorPositionMap => {
  const frozenMaps = Object.freeze([...maps])
  return composePositionMaps(() => frozenMaps)
}

const composePositionMaps = (
  getMaps: () => readonly MarkdownEditorPositionMap[],
): MarkdownEditorPositionMap => {
  return Object.freeze({
    map(offset: number, association: MarkdownEditorPositionAssociation) {
      return getMaps().reduce(
        (mapped, positionMap) => positionMap.map(mapped, association),
        offset,
      )
    },
    mapRange(range: MarkdownEditorCommandAnchor) {
      let mapped: MarkdownEditorMappedRange = Object.freeze({
        deleted: false,
        partiallyDeleted: false,
        range: Object.freeze({ ...range }),
      })
      for (const positionMap of getMaps()) {
        if (!mapped.range) return mapped
        const next = positionMap.mapRange(mapped.range)
        mapped = Object.freeze({
          deleted: mapped.deleted || next.deleted,
          partiallyDeleted: mapped.partiallyDeleted || next.partiallyDeleted,
          range: next.range,
        })
      }
      return mapped
    },
    rebase(anchor: MarkdownEditorCommandAnchor) {
      let current: MarkdownEditorRebasedAnchor = {
        ...anchor,
        status: 'mapped',
      }
      let partial = false
      for (const positionMap of getMaps()) {
        if (current.status === 'deleted') return current
        current = positionMap.rebase(current)
        if (current.status === 'partial') partial = true
      }
      if (current.status === 'deleted') return current
      return Object.freeze({
        start: current.start,
        end: current.end,
        status: partial ? ('partial' as const) : ('mapped' as const),
      })
    },
  })
}

export const composeMarkdownEditorPositionMaps = (
  stages: readonly (readonly MarkdownEditorChange[])[],
): MarkdownEditorPositionMap =>
  composeMarkdownEditorPositionMapInstances(
    stages.map((changes) => createMarkdownEditorPositionMap(changes)),
  )

export interface MarkdownEditorTransactionDispatcher {
  dispatch(transaction: MarkdownEditorTransaction): MarkdownEditorDispatchResult
}

export interface MarkdownEditorSelectionEvent {
  readonly revision: number
  readonly selection: MarkdownEditorResolvedSelection
}

export type MarkdownEditorInputMergeDirection = 'backward' | 'forward' | 'none'

export interface MarkdownEditorDispatchContext {
  readonly mergeDirection?: MarkdownEditorInputMergeDirection
  readonly now?: number
}

interface AppliedChanges {
  readonly inverse: readonly MarkdownEditorChange[]
  readonly value: string
}

interface HistoryStep {
  readonly changes: readonly MarkdownEditorChange[]
  readonly inverse: readonly MarkdownEditorChange[]
}

interface HistoryEntry {
  afterSelection: MarkdownEditorResolvedSelection
  readonly beforeSelection: MarkdownEditorResolvedSelection
  readonly history: Exclude<MarkdownEditorHistoryMode, 'skip'>
  readonly mergeDirection: MarkdownEditorInputMergeDirection
  readonly origin: MarkdownEditorTransactionOrigin
  retainedUnits: number
  readonly steps: HistoryStep[]
  timestamp: number
}

interface MarkdownEditorStoreMutation extends MarkdownEditorDispatchResult {
  readonly historyChanged: boolean
  readonly selectionChanged: boolean
  readonly valueChanged: boolean
}

const HISTORY_ENTRY_LIMIT = 100
const HISTORY_RETAINED_UNIT_LIMIT = 1_000_000
const INPUT_MERGE_WINDOW_MS = 1000

const segmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : undefined

const isFiniteInteger = (value: number) =>
  Number.isFinite(value) && Number.isInteger(value)

const isSplitSurrogateBoundary = (value: string, offset: number) => {
  if (offset <= 0 || offset >= value.length) return false
  const previous = value.charCodeAt(offset - 1)
  const next = value.charCodeAt(offset)
  return (
    previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff
  )
}

// Two of these Unicode scalars always have a break in between, except CRLF.
// Exclude the combining marks in the Cyrillic and kana blocks and Hangul Jamo.
const isSimpleGraphemeChar = (code: number) =>
  code <= 0x02ff ||
  (code >= 0x4e00 && code <= 0x9fff) ||
  (code >= 0x0370 && code <= 0x0482) ||
  (code >= 0x048a && code <= 0x052f) ||
  (code >= 0x05d0 && code <= 0x05ea) ||
  (code >= 0x0620 && code <= 0x064a) ||
  (code >= 0x2010 && code <= 0x2027) ||
  (code >= 0x2100 && code <= 0x27ff) ||
  (code >= 0x3000 && code <= 0x3029) ||
  (code >= 0x3041 && code <= 0x3096) ||
  (code >= 0x30a0 && code <= 0x30ff) ||
  (code >= 0x3400 && code <= 0x4dbf) ||
  (code >= 0xac00 && code <= 0xd7a3) ||
  (code >= 0xff01 && code <= 0xff9d)

// GB9c, GB11 and GB12/13 can depend on unbounded left context. Exclude
// Indic extenders/linkers, emoji extenders, ZWJ and regional indicators.
// After a different scalar only the first cluster can depend on earlier text.
const GRAPHEME_RESTART =
  /[^\p{Grapheme_Extend}\p{Emoji_Modifier}\p{Regional_Indicator}\u200d]/u
const GRAPHEME_RADIUS = 16

const isRegionalIndicator = (value: string, index: number) => {
  const point = value.codePointAt(index)!
  return point >= 0x1f1e6 && point <= 0x1f1ff
}

const findSegmentStart = (value: string, offset: number, end: number) => {
  if (offset <= GRAPHEME_RADIUS) return 0
  let start = offset - GRAPHEME_RADIUS
  if (isSplitSurrogateBoundary(value, start)) start -= 1
  const skip = value.slice(start, end).search(GRAPHEME_RESTART)
  if (skip >= 0 && start + skip < offset) return start + skip
  if (!isRegionalIndicator(value, start)) return -1

  // GB12/13 pair consecutive regional indicators from the start of the run.
  // Each indicator occupies two UTF-16 units. Align to a pair before slicing.
  let first = start
  while (first >= 2 && isRegionalIndicator(value, first - 2)) first -= 2
  return start - ((start - first) % 4)
}

const snapCluster = (
  start: number,
  end: number,
  offset: number,
  affinity: 'nearest' | 'start' | 'end',
) => {
  if (start === offset || affinity === 'start') return start
  if (affinity === 'end') return end
  return offset - start <= end - offset ? start : end
}

// The caller has validated the integer endpoints. Keep ordinary Latin and
// ideographic pairs out of the larger Unicode path, except for a possible CRLF.
const snapOffset = (
  value: string,
  offset: number,
  affinity: 'nearest' | 'start' | 'end',
) => {
  const len = value.length
  if (offset <= 0) return 0
  if (offset >= len) return len
  const prevCode = value.charCodeAt(offset - 1)
  const nextCode = value.charCodeAt(offset)
  if (prevCode <= 0x02ff && nextCode <= 0x02ff && prevCode !== 0x0d)
    return offset
  if (
    prevCode >= 0x4e00 &&
    prevCode <= 0x9fff &&
    nextCode >= 0x4e00 &&
    nextCode <= 0x9fff
  )
    return offset
  return snapUnicode(value, offset, affinity, prevCode, nextCode)
}

const snapUnicode = (
  value: string,
  offset: number,
  affinity: 'nearest' | 'start' | 'end',
  prevCode: number,
  nextCode: number,
) => {
  const len = value.length
  if (prevCode === 0x0d && nextCode === 0x0a) {
    if (!segmenter) return offset
    return affinity === 'end' ? offset + 1 : offset - 1
  }
  // An accent or variation selector can end the preceding cluster without
  // joining it to any of the simple characters above.
  if (
    prevCode === 0x0a ||
    nextCode === 0x0a ||
    (isSimpleGraphemeChar(nextCode) &&
      (isSimpleGraphemeChar(prevCode) ||
        (prevCode >= 0x0300 && prevCode <= 0x036f) ||
        (prevCode >= 0xfe00 && prevCode <= 0xfe0f)))
  ) {
    return offset
  }

  if (!segmenter) {
    if (!isSplitSurrogateBoundary(value, offset)) return offset
    return affinity === 'end' ? offset + 1 : offset - 1
  }

  // For a short document, segment once instead of cropping a cluster and
  // having to retry on the enclosing line.
  let start = 0
  let end = len
  if (len > 4 * GRAPHEME_RADIUS) {
    end = Math.min(len, offset + GRAPHEME_RADIUS)
    if (isSplitSurrogateBoundary(value, end)) end += 1
    start = findSegmentStart(value, offset, end)
  }
  if (start >= 0) {
    const seg = segmenter
      .segment(value.slice(start, end))
      .containing(offset - start)
    if (seg && (start === 0 || seg.index > 0)) {
      const from = start + seg.index
      // A known start needs no lookahead, even if the right edge was clipped.
      if (from === offset || affinity === 'start') return from
      const to = from + seg.segment.length
      if (end === len || to < end) {
        return snapCluster(from, to, offset, affinity)
      }
    }
  }

  // A cluster touching a clipped edge, or a run with no safe restart,
  // needs the complete enclosing line. LF is always followed by a break.
  const prevNl = value.lastIndexOf('\n', offset - 1)
  const lineStart = prevNl === -1 ? 0 : prevNl + 1
  const nextNl = value.indexOf('\n', offset)
  const lineEnd = nextNl === -1 ? len : nextNl + 1
  const lineSlice = value.slice(lineStart, lineEnd)
  const localTarget = offset - lineStart
  const seg = segmenter.segment(lineSlice).containing(localTarget)
  if (!seg) return offset
  const from = lineStart + seg.index
  return snapCluster(from, from + seg.segment.length, offset, affinity)
}

const isSelectionDirection = (
  direction: unknown,
): direction is MarkdownEditorSelectionDirection =>
  direction === 'backward' || direction === 'forward' || direction === 'none'

export const normalizeMarkdownEditorSelection = (
  value: string,
  selection: MarkdownEditorSelection,
): MarkdownEditorResolvedSelection | undefined => {
  const direction = selection.direction ?? 'none'
  const { start, end } = selection
  if (!Number.isInteger(start) || !isSelectionDirection(direction))
    return undefined
  if (start === end) {
    const caret = snapOffset(value, start, 'nearest')
    return {
      direction,
      end: caret,
      start: caret,
    }
  }

  if (!Number.isInteger(end) || start > end) return undefined
  return {
    direction,
    end: snapOffset(value, end, 'end'),
    start: snapOffset(value, start, 'start'),
  }
}

const cloneSelection = (
  selection: MarkdownEditorSelection,
): MarkdownEditorResolvedSelection =>
  Object.freeze({
    direction: selection.direction ?? 'none',
    end: selection.end,
    start: selection.start,
  })

// On V8 a slice of 13 or more UTF-16 units can keep its whole input alive.
// Joining two parts detaches a small slice without normalizing surrogates.
const retainText = (text: string, sourceLength: number) =>
  text.length >= 13 && text.length * 2 < sourceLength
    ? [text[0], text.slice(1)].join('')
    : text

const copyChanges = (
  changes: readonly MarkdownEditorChange[],
  sourceLength = 0,
) => {
  // Bound copying across the batch. Insertions can be slices of the new
  // document, just as deletions can be slices of the previous one.
  const share = sourceLength / Math.max(1, changes.length)
  const snapshot = new Array<MarkdownEditorChange>(changes.length)
  for (let i = 0; i < changes.length; i += 1) {
    const { from, insert, to } = changes[i]!
    snapshot[i] = {
      from,
      insert: typeof insert === 'string' ? retainText(insert, share) : insert,
      to,
    }
  }
  return snapshot
}

// Only public results and events expose edit arrays. Internal snapshots
// stay private and are shared read-only by position maps and history.
const freezeChanges = (changes: MarkdownEditorChange[]) => {
  for (const change of changes) Object.freeze(change)
  return Object.freeze(changes)
}

export const validateMarkdownEditorChanges = (
  value: string,
  changes: readonly MarkdownEditorChange[],
) => {
  let previousTo = 0
  for (let i = 0; i < changes.length; i += 1) {
    const change = changes[i]!
    const from = change.from
    if (!isFiniteInteger(from)) return false
    const to = change.to
    if (
      !isFiniteInteger(to) ||
      typeof change.insert !== 'string' ||
      from < previousTo ||
      to < from ||
      to > value.length ||
      (from !== previousTo && isSplitSurrogateBoundary(value, from)) ||
      (to !== from && isSplitSurrogateBoundary(value, to))
    ) {
      return false
    }
    previousTo = to
  }
  return true
}

export const applyMarkdownEditorChanges = (
  value: string,
  changes: readonly MarkdownEditorChange[],
): AppliedChanges | undefined => {
  const next = applyValue(value, changes)
  if (next === undefined) return undefined
  return { inverse: freezeChanges(invertChanges(value, changes)), value: next }
}

const invertChanges = (
  value: string,
  changes: readonly MarkdownEditorChange[],
) => {
  let delta = 0
  const inverse = new Array<MarkdownEditorChange>(changes.length)
  for (let i = 0; i < changes.length; i += 1) {
    const { from, to, insert } = changes[i]!
    const start = from + delta
    inverse[i] = {
      from: start,
      insert: retainText(value.slice(from, to), value.length),
      to: start + insert.length,
    }
    delta += insert.length - (to - from)
  }
  return inverse
}

const applyValue = (
  value: string,
  changes: readonly MarkdownEditorChange[],
) => {
  if (!validateMarkdownEditorChanges(value, changes)) return undefined
  let cursor = 0
  let result = ''
  // Bound the chain of intermediate strings retained by a large batch.
  const pieces: string[] | undefined = changes.length > 32 ? [] : undefined
  for (let i = 0; i < changes.length; i += 1) {
    const { from, to, insert } = changes[i]!
    // Omit unchanged text from the write, never from the map or inverse.
    if (to - from === insert.length && value.slice(from, to) === insert) {
      continue
    }
    if (pieces) pieces.push(value.slice(cursor, from), insert)
    else result += `${value.slice(cursor, from)}${insert}`
    cursor = to
  }
  const suffix = value.slice(cursor)
  if (pieces?.length) {
    pieces.push(suffix)
    return retainText(pieces.join(''), value.length)
  }
  if ((result.length + suffix.length) * 2 >= value.length) {
    return `${result}${suffix}`
  }
  // Avoid retaining a large original after a deletion.
  return result && suffix
    ? [result, suffix].join('')
    : retainText(result || suffix, value.length)
}

// Adjacent edits can be replayed as a single splice. Preserve the original
// stages for mapping and fall back if a skipped edit changed a boundary.
const replayRun = (
  value: string,
  stages: readonly (readonly MarkdownEditorChange[])[],
): string | undefined => {
  if (stages.length < 2 || stages[0]!.length !== 1 || stages[1]!.length !== 1)
    return
  const first = stages[0]![0]!
  let { from, to } = first
  let cursor = from + first.insert.length
  const forward = stages[1]![0]!.from === cursor
  const parts = [first.insert]
  for (let i = 1; i < stages.length; i++) {
    const step = stages[i]!
    if (step.length !== 1) return
    const change = step[0]!
    // Each internal cut must be safe both before and after the preceding
    // edit. The side still in the original text rules out a split at both.
    if (forward) {
      if (change.from !== cursor) return
      const next = value.charCodeAt(to)
      if (next >= 0xdc00 && next <= 0xdfff) return
      cursor += change.insert.length
      to += change.to - change.from
    } else {
      if (change.to !== from) return
      const previous = value.charCodeAt(from - 1)
      if (previous >= 0xd800 && previous <= 0xdbff) return
      from = change.from
    }
    if (change.insert) parts.push(change.insert)
  }
  if (!forward) parts.reverse()
  // The ordinary path still checks both outer endpoints and bounds.
  return applyValue(value, [{ from, to, insert: parts.join('') }])
}

const createReplayMap = (
  stages: readonly (readonly MarkdownEditorChange[])[],
): MarkdownEditorPositionMap => {
  // Keep the exact stage order for deleted ranges and anchor affinity.
  // Most undo and redo consumers only read the new value and selection.
  let maps: MarkdownEditorPositionMap[] | undefined
  return composePositionMaps(
    () =>
      (maps ??= stages.map((changes) =>
        createPositionMapFromSnapshot(changes),
      )),
  )
}

export { deriveMarkdownEditorChange } from '@fsusui/wasm/markdown-syntax-identity'

const selectionsEqual = (
  first: MarkdownEditorResolvedSelection,
  second: MarkdownEditorResolvedSelection,
) =>
  first.start === second.start &&
  first.end === second.end &&
  first.direction === second.direction

const retainedUnitsFor = (changes: readonly MarkdownEditorChange[]) => {
  let total = 0
  for (let i = 0; i < changes.length; i += 1) {
    const { from, to, insert } = changes[i]!
    total += to - from + insert.length
  }
  return total
}

const isCollapsed = (selection: MarkdownEditorResolvedSelection) =>
  selection.start === selection.end

const isMergeAdjacent = (
  previous: HistoryEntry,
  changes: readonly MarkdownEditorChange[],
  beforeSelection: MarkdownEditorResolvedSelection,
  afterSelection: MarkdownEditorResolvedSelection,
  direction: MarkdownEditorInputMergeDirection,
) => {
  if (
    direction === 'none' ||
    previous.mergeDirection !== direction ||
    changes.length !== 1 ||
    !isCollapsed(previous.afterSelection) ||
    !isCollapsed(beforeSelection) ||
    !isCollapsed(afterSelection) ||
    !selectionsEqual(previous.afterSelection, beforeSelection)
  ) {
    return false
  }

  const [change] = changes
  if (direction === 'backward') {
    return change.insert === '' && change.to === beforeSelection.start
  }
  return change.from === beforeSelection.start
}

const snapshotTransaction = (
  transaction: MarkdownEditorTransaction,
  changes: readonly MarkdownEditorChange[],
): MarkdownEditorTransaction =>
  Object.freeze({
    changes,
    documentIdentity: transaction.documentIdentity
      ? Object.freeze({ ...transaction.documentIdentity })
      : undefined,
    expectedRevision: transaction.expectedRevision,
    externalUpdate: transaction.externalUpdate,
    history: transaction.history,
    metadata: transaction.metadata
      ? Object.freeze({ ...transaction.metadata })
      : undefined,
    origin: transaction.origin,
    selection: transaction.selection
      ? cloneSelection(transaction.selection)
      : undefined,
  })

export class MarkdownEditorTransactionStore {
  #documentIdentity: MarkdownEditorDocumentIdentity
  #mergeBlocked = false
  #redo: HistoryEntry[] = []
  #retainedUnits = 0
  #revision = 0
  #selection: MarkdownEditorResolvedSelection
  #undo: HistoryEntry[] = []
  #value: string

  constructor(
    value: string,
    selection?: MarkdownEditorSelection,
    documentIdentity: MarkdownEditorDocumentIdentity = {
      epoch: 0,
      id: 'anonymous',
    },
  ) {
    this.#documentIdentity = Object.freeze({ ...documentIdentity })
    this.#value = value
    this.#selection = normalizeMarkdownEditorSelection(
      value,
      selection ?? {
        direction: 'none',
        end: value.length,
        start: value.length,
      },
    ) ?? {
      direction: 'none',
      end: value.length,
      start: value.length,
    }
  }

  get revision() {
    return this.#revision
  }

  get selection() {
    return cloneSelection(this.#selection)
  }

  get value() {
    return this.#value
  }

  get history(): MarkdownEditorHistoryState {
    return Object.freeze({
      canRedo: this.#redo.length > 0,
      canUndo: this.#undo.length > 0,
      redoDepth: this.#redo.length,
      retainedUnits: this.#retainedUnits,
      undoDepth: this.#undo.length,
    })
  }

  get documentIdentity() {
    return Object.freeze({ ...this.#documentIdentity })
  }

  switchDocument(
    documentIdentity: MarkdownEditorDocumentIdentity,
    value: string,
    selection?: MarkdownEditorSelection,
  ) {
    this.#documentIdentity = Object.freeze({ ...documentIdentity })
    this.#value = value
    this.#selection = normalizeMarkdownEditorSelection(
      value,
      selection ?? {
        direction: 'none',
        end: value.length,
        start: value.length,
      },
    ) ?? {
      direction: 'none',
      end: value.length,
      start: value.length,
    }
    this.#revision = 0
    this.#undo = []
    this.#redo = []
    this.#retainedUnits = 0
    this.#mergeBlocked = true
  }

  breakMergeGroup() {
    this.#mergeBlocked = true
  }

  reset(
    value: string,
    selection?: MarkdownEditorSelection,
  ): MarkdownEditorStoreMutation {
    const beforeSelection = this.selection
    const nextSelection = normalizeMarkdownEditorSelection(
      value,
      selection ?? {
        direction: 'none',
        end: value.length,
        start: value.length,
      },
    ) ?? {
      direction: 'none' as const,
      end: value.length,
      start: value.length,
    }
    const historyChanged = this.#undo.length > 0 || this.#redo.length > 0
    const selectionChanged = !selectionsEqual(beforeSelection, nextSelection)
    const valueChanged = this.#value !== value

    this.#value = value
    this.#selection = nextSelection
    this.#undo = []
    this.#redo = []
    this.#retainedUnits = 0
    this.#revision += 1
    this.breakMergeGroup()

    return Object.freeze({
      ...this.#result(true),
      historyChanged,
      selectionChanged,
      valueChanged,
    })
  }

  setSelection(selection: MarkdownEditorSelection, breakMerge = true) {
    const normalized = normalizeMarkdownEditorSelection(this.#value, selection)
    if (!normalized) return false
    const changed = !selectionsEqual(this.#selection, normalized)
    this.#selection = normalized
    if (changed && breakMerge) this.breakMergeGroup()
    return changed
  }

  dispatch(
    transaction: MarkdownEditorTransaction,
    context: MarkdownEditorDispatchContext = {},
  ): MarkdownEditorStoreMutation {
    const frozenTransaction = snapshotTransaction(
      transaction,
      copyChanges(transaction.changes, this.#value.length),
    )
    const beforeRevision = this.#revision
    if (
      frozenTransaction.documentIdentity &&
      (frozenTransaction.documentIdentity.id !== this.#documentIdentity.id ||
        frozenTransaction.documentIdentity.epoch !==
          this.#documentIdentity.epoch)
    ) {
      return this.#result(false, 'document-mismatch', beforeRevision)
    }
    if (
      frozenTransaction.expectedRevision !== undefined &&
      frozenTransaction.expectedRevision !== this.#revision
    ) {
      return this.#result(false, 'stale-revision', beforeRevision)
    }
    if (
      frozenTransaction.origin === 'external' &&
      frozenTransaction.history !== 'skip'
    ) {
      return this.#result(false, 'invalid-external-update', beforeRevision)
    }
    const externalUpdate =
      frozenTransaction.origin === 'external'
        ? (frozenTransaction.externalUpdate ?? 'reset')
        : undefined
    if (
      frozenTransaction.externalUpdate !== undefined &&
      frozenTransaction.origin !== 'external'
    ) {
      return this.#result(false, 'invalid-external-update', beforeRevision)
    }

    const beforeSelection = this.#selection
    const beforeValue = this.#value
    const nextValue = applyValue(beforeValue, frozenTransaction.changes)
    if (nextValue === undefined) {
      return this.#result(false, 'invalid-change', beforeRevision)
    }
    const positionMap = createPositionMapFromSnapshot(
      frozenTransaction.changes,
      {
        documentIdentity: this.#documentIdentity,
        source: this.#value,
      },
    )

    const nextSelection = frozenTransaction.selection
      ? normalizeMarkdownEditorSelection(nextValue, frozenTransaction.selection)
      : externalUpdate === 'reset'
        ? normalizeMarkdownEditorSelection(nextValue, {
            direction: 'none',
            end: nextValue.length,
            start: nextValue.length,
          })
        : externalUpdate === 'rebase'
          ? (() => {
              const range = positionMap.mapRange(beforeSelection).range
              return normalizeMarkdownEditorSelection(
                nextValue,
                range
                  ? { ...range, direction: beforeSelection.direction }
                  : {
                      direction: beforeSelection.direction,
                      end: nextValue.length,
                      start: nextValue.length,
                    },
              )
            })()
          : normalizeMarkdownEditorSelection(nextValue, beforeSelection)
    if (!nextSelection) {
      return this.#result(false, 'invalid-selection', beforeRevision)
    }

    const valueChanged = nextValue !== beforeValue
    const selectionChanged = !selectionsEqual(beforeSelection, nextSelection)
    if (
      !valueChanged &&
      !selectionChanged &&
      frozenTransaction.origin !== 'external'
    ) {
      return this.#result(true, undefined, beforeRevision, positionMap)
    }

    this.#value = nextValue
    this.#selection = nextSelection
    if (valueChanged) this.#revision += 1

    let historyChanged = false
    if (frozenTransaction.origin === 'external') {
      historyChanged = this.#undo.length > 0 || this.#redo.length > 0
      this.#undo = []
      this.#redo = []
      this.#retainedUnits = 0
      this.breakMergeGroup()
    } else if (valueChanged && frozenTransaction.history !== 'skip') {
      historyChanged = true
      this.#recordHistory(
        frozenTransaction,
        beforeValue,
        beforeSelection,
        nextSelection,
        context,
      )
    } else if (valueChanged) {
      if (this.#redo.length) {
        historyChanged = true
        for (let i = 0; i < this.#redo.length; i += 1) {
          this.#retainedUnits -= this.#redo[i]!.retainedUnits
        }
        this.#redo = []
      }
      this.breakMergeGroup()
    }

    return {
      ...this.#result(true, undefined, beforeRevision, positionMap),
      historyChanged,
      selectionChanged,
      valueChanged,
    }
  }

  undo(): MarkdownEditorStoreMutation {
    return this.#replayHistory(true)
  }

  redo(): MarkdownEditorStoreMutation {
    return this.#replayHistory(false)
  }

  #replayHistory(undo: boolean): MarkdownEditorStoreMutation {
    const beforeRevision = this.#revision
    const entry = (undo ? this.#undo : this.#redo).pop()
    if (!entry) return this.#result(false, 'no-history', beforeRevision)

    const stages = new Array<readonly MarkdownEditorChange[]>(
      entry.steps.length,
    )
    for (let i = 0; i < stages.length; i++) {
      stages[i] = undo
        ? entry.steps[stages.length - 1 - i]!.inverse
        : entry.steps[i]!.changes
    }
    let nextValue = replayRun(this.#value, stages)
    if (nextValue === undefined) {
      nextValue = this.#value
      for (const changes of stages) {
        const result = applyValue(nextValue, changes)
        if (result === undefined) {
          const source = undo ? this.#undo : this.#redo
          source.push(entry)
          return this.#result(false, 'invalid-change', beforeRevision)
        }
        nextValue = result
      }
    }

    const nextSelection = undo ? entry.beforeSelection : entry.afterSelection
    const selectionChanged = !selectionsEqual(this.#selection, nextSelection)
    this.#value = nextValue
    this.#selection = nextSelection
    this.#revision += 1
    const destination = undo ? this.#redo : this.#undo
    destination.push(entry)
    this.breakMergeGroup()
    return {
      ...this.#result(true, undefined, beforeRevision, createReplayMap(stages)),
      historyChanged: true,
      selectionChanged,
      valueChanged: true,
    }
  }

  #recordHistory(
    transaction: MarkdownEditorTransaction,
    beforeValue: string,
    beforeSelection: MarkdownEditorResolvedSelection,
    afterSelection: MarkdownEditorResolvedSelection,
    context: MarkdownEditorDispatchContext,
  ) {
    const timestamp = context.now ?? Date.now()
    const mergeDirection = context.mergeDirection ?? 'none'
    const retainedUnits = retainedUnitsFor(transaction.changes)
    // An oversized step evicts its entire group and all older entries.
    if (retainedUnits > HISTORY_RETAINED_UNIT_LIMIT) {
      this.#undo = []
      this.#redo = []
      this.#retainedUnits = 0
      this.#mergeBlocked = false
      return
    }
    const step = Object.freeze({
      changes: transaction.changes,
      inverse: invertChanges(beforeValue, transaction.changes),
    })
    const previous = this.#undo.at(-1)
    const canMerge =
      transaction.history === 'merge' &&
      !this.#mergeBlocked &&
      previous?.history === 'merge' &&
      previous.origin === 'input' &&
      transaction.origin === 'input' &&
      timestamp - previous.timestamp <= INPUT_MERGE_WINDOW_MS &&
      isMergeAdjacent(
        previous,
        transaction.changes,
        beforeSelection,
        afterSelection,
        mergeDirection,
      )

    if (this.#redo.length > 0) {
      for (let i = 0; i < this.#redo.length; i += 1) {
        this.#retainedUnits -= this.#redo[i]!.retainedUnits
      }
      this.#redo = []
    }

    if (canMerge && previous) {
      previous.afterSelection = cloneSelection(afterSelection)
      previous.retainedUnits += retainedUnits
      previous.steps.push(step)
      previous.timestamp = timestamp
      this.#retainedUnits += retainedUnits
    } else {
      this.#undo.push({
        afterSelection: cloneSelection(afterSelection),
        beforeSelection: cloneSelection(beforeSelection),
        history: transaction.history === 'merge' ? 'merge' : 'separate',
        mergeDirection,
        origin: transaction.origin,
        retainedUnits,
        steps: [step],
        timestamp,
      })
      this.#retainedUnits += retainedUnits
    }

    this.#mergeBlocked = false
    this.#evictHistory()
  }

  #evictHistory() {
    let dropCount = 0
    while (
      this.#undo.length - dropCount > HISTORY_ENTRY_LIMIT ||
      this.#retainedUnits > HISTORY_RETAINED_UNIT_LIMIT
    ) {
      const removed = this.#undo[dropCount]
      if (!removed) break
      this.#retainedUnits -= removed.retainedUnits
      dropCount += 1
    }
    if (dropCount > 0) {
      this.#undo.splice(0, dropCount)
    }
  }

  #result(
    accepted: boolean,
    reason?: MarkdownEditorTransactionRejection,
    beforeRevision = this.#revision,
    positionMap?: MarkdownEditorPositionMap,
  ): MarkdownEditorStoreMutation {
    return Object.freeze({
      accepted,
      beforeRevision,
      documentIdentity: this.documentIdentity,
      history: this.history,
      historyChanged: false,
      positionMap,
      reason,
      revision: this.#revision,
      selection: this.selection,
      selectionChanged: false,
      value: this.#value,
      valueChanged: false,
    })
  }
}

export const toMarkdownEditorTransactionEvent = (
  transaction: MarkdownEditorTransaction,
  result: MarkdownEditorDispatchResult,
): MarkdownEditorTransactionEvent =>
  Object.freeze({
    ...result,
    transaction: snapshotTransaction(
      transaction,
      freezeChanges(copyChanges(transaction.changes)),
    ),
  })
