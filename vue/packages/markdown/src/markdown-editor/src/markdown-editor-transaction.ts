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
): MarkdownEditorPositionMap => {
  const frozenChanges = cloneChanges(changes)
  // Most transactions are small or never queried. A null index keeps the
  // sequential path for those inputs and malformed stand-alone maps.
  let indexed: ReturnType<typeof indexPositionChanges> | undefined =
    frozenChanges.length < 16 ? null : undefined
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

    if (indexed === undefined) indexed = indexPositionChanges(frozenChanges)
    const left = indexed?.map(range.start, -1)
    const right = indexed?.map(range.end, 1)
    let deletedUnits = 0
    if (left && right) {
      deletedUnits = right.removed - left.removed
    } else {
      for (const change of frozenChanges) {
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
      left?.mapped ?? mapMarkdownEditorOffset(frozenChanges, range.start, -1)
    const end =
      right?.mapped ?? mapMarkdownEditorOffset(frozenChanges, range.end, 1)
    return Object.freeze({
      deleted: false,
      partiallyDeleted,
      range: Object.freeze({ end: Math.max(start, end), start }),
    })
  }

  let orderedChanges: readonly MarkdownEditorChange[] = frozenChanges
  if (frozenChanges.length > 1) {
    let sorted = true
    for (let i = 1; i < frozenChanges.length; i += 1) {
      const prev = frozenChanges[i - 1]!
      const cur = frozenChanges[i]!
      if (
        prev.from > cur.from ||
        (prev.from === cur.from && prev.to > cur.to)
      ) {
        sorted = false
        break
      }
    }
    if (!sorted) {
      orderedChanges = [...frozenChanges].sort(
        (left, right) => left.from - right.from || left.to - right.to,
      )
    }
  }

  let initialSourceLength: number
  if (options.source !== undefined) {
    initialSourceLength = options.source.length
  } else {
    let maximumOffset = 0
    for (let i = 0; i < frozenChanges.length; i += 1) {
      const c = frozenChanges[i]!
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
      if (indexed === undefined) indexed = indexPositionChanges(frozenChanges)
      return (
        indexed?.map(offset, association).mapped ??
        mapMarkdownEditorOffset(frozenChanges, offset, association)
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

      if (indexed === undefined) indexed = indexPositionChanges(frozenChanges)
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
  return Object.freeze({
    map(offset: number, association: MarkdownEditorPositionAssociation) {
      return frozenMaps.reduce(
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
      for (const positionMap of frozenMaps) {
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
      for (const positionMap of frozenMaps) {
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

const isSimpleStandaloneGraphemeChar = (code: number) =>
  (code >= 0x20 && code <= 0x7e) || (code >= 0x4e00 && code <= 0x9fff)

const clampOffset = (value: string, offset: number) => {
  if (!Number.isFinite(offset)) return 0
  return Math.max(0, Math.min(value.length, Math.trunc(offset)))
}

const snapOffset = (
  value: string,
  offset: number,
  affinity: 'nearest' | 'start' | 'end',
) => {
  const len = value.length
  const clamped = clampOffset(value, offset)
  if (clamped === 0 || clamped === len) return clamped

  // O(1) UAX #29 fast-path: boundary is guaranteed when both neighbors are simple
  // standalone BMP characters (printable ASCII / CJK), or around standalone LF.
  const prevCode = value.charCodeAt(clamped - 1)
  const nextCode = value.charCodeAt(clamped)
  if (
    prevCode === 0x0a ||
    (nextCode === 0x0a && prevCode !== 0x0d) ||
    (isSimpleStandaloneGraphemeChar(prevCode) &&
      isSimpleStandaloneGraphemeChar(nextCode))
  ) {
    return clamped
  }

  if (!segmenter) {
    if (!isSplitSurrogateBoundary(value, clamped)) return clamped
    if (affinity === 'start') return clamped - 1
    if (affinity === 'end') return clamped + 1
    return clamped - 1
  }

  // Local enclosing-line O(1) random access via Intl.Segmenter.containing()
  // (LF is always a mandatory UAX #29 grapheme break; keep CR+LF paired in line).
  const prevNl = value.lastIndexOf('\n', clamped - 1)
  const lineStart = prevNl === -1 ? 0 : prevNl + 1
  const nextNl = value.indexOf('\n', clamped)
  const lineEnd = nextNl === -1 ? len : nextNl + 1
  const lineSlice = value.slice(lineStart, lineEnd)
  const localTarget = clamped - lineStart
  const seg = segmenter.segment(lineSlice).containing(localTarget)
  if (!seg) return clamped
  const segStart = lineStart + seg.index
  if (segStart === clamped) return clamped
  const segEnd = segStart + seg.segment.length
  if (affinity === 'start') return segStart
  if (affinity === 'end') return segEnd
  return clamped - segStart <= segEnd - clamped ? segStart : segEnd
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
  if (
    !isFiniteInteger(selection.start) ||
    !isFiniteInteger(selection.end) ||
    selection.start > selection.end ||
    !isSelectionDirection(direction)
  ) {
    return undefined
  }

  if (selection.start === selection.end) {
    const caret = snapOffset(value, selection.start, 'nearest')
    return {
      direction,
      end: caret,
      start: caret,
    }
  }

  return {
    direction,
    end: snapOffset(value, selection.end, 'end'),
    start: snapOffset(value, selection.start, 'start'),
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

const cloneChanges = (changes: readonly MarkdownEditorChange[]) =>
  Object.freeze(
    changes.map((change) =>
      Object.freeze({
        from: change.from,
        insert: change.insert,
        to: change.to,
      }),
    ),
  )

export const validateMarkdownEditorChanges = (
  value: string,
  changes: readonly MarkdownEditorChange[],
) => {
  let previousTo = 0
  for (const [index, change] of changes.entries()) {
    if (
      !isFiniteInteger(change.from) ||
      !isFiniteInteger(change.to) ||
      typeof change.insert !== 'string' ||
      change.from < 0 ||
      change.to < change.from ||
      change.to > value.length ||
      (index > 0 && change.from < previousTo) ||
      isSplitSurrogateBoundary(value, change.from) ||
      isSplitSurrogateBoundary(value, change.to)
    ) {
      return false
    }
    previousTo = change.to
  }
  return true
}

export const applyMarkdownEditorChanges = (
  value: string,
  changes: readonly MarkdownEditorChange[],
): AppliedChanges | undefined => {
  if (!validateMarkdownEditorChanges(value, changes)) return undefined

  let cursor = 0
  let delta = 0
  const output: string[] = []
  const inverse: MarkdownEditorChange[] = []

  for (const change of changes) {
    output.push(value.slice(cursor, change.from), change.insert)
    const deleted = value.slice(change.from, change.to)
    const inverseFrom = change.from + delta
    inverse.push({
      from: inverseFrom,
      insert: deleted,
      to: inverseFrom + change.insert.length,
    })
    delta += change.insert.length - (change.to - change.from)
    cursor = change.to
  }
  output.push(value.slice(cursor))

  return {
    inverse: cloneChanges(inverse),
    value: output.join(''),
  }
}

export { deriveMarkdownEditorChange } from '@fsusui/wasm/markdown-syntax-identity'

const selectionsEqual = (
  first: MarkdownEditorResolvedSelection,
  second: MarkdownEditorResolvedSelection,
) =>
  first.start === second.start &&
  first.end === second.end &&
  first.direction === second.direction

const retainedUnitsFor = (
  changes: readonly MarkdownEditorChange[],
  inverse: readonly MarkdownEditorChange[],
) =>
  changes.reduce((total, change) => total + change.insert.length, 0) +
  inverse.reduce((total, change) => total + change.insert.length, 0)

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

const freezeTransaction = (
  transaction: MarkdownEditorTransaction,
): MarkdownEditorTransaction =>
  Object.freeze({
    changes: cloneChanges(transaction.changes),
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
    const frozenTransaction = freezeTransaction(transaction)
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

    const beforeSelection = this.selection
    const applied = applyMarkdownEditorChanges(
      this.#value,
      frozenTransaction.changes,
    )
    if (!applied) return this.#result(false, 'invalid-change', beforeRevision)
    const positionMap = createMarkdownEditorPositionMap(
      frozenTransaction.changes,
      {
        documentIdentity: this.#documentIdentity,
        source: this.#value,
      },
    )

    const nextSelection = frozenTransaction.selection
      ? normalizeMarkdownEditorSelection(
          applied.value,
          frozenTransaction.selection,
        )
      : externalUpdate === 'reset'
        ? normalizeMarkdownEditorSelection(applied.value, {
            direction: 'none',
            end: applied.value.length,
            start: applied.value.length,
          })
        : externalUpdate === 'rebase'
          ? (() => {
              const range = positionMap.mapRange(beforeSelection).range
              return normalizeMarkdownEditorSelection(
                applied.value,
                range
                  ? { ...range, direction: beforeSelection.direction }
                  : {
                      direction: beforeSelection.direction,
                      end: applied.value.length,
                      start: applied.value.length,
                    },
              )
            })()
          : normalizeMarkdownEditorSelection(applied.value, beforeSelection)
    if (!nextSelection) {
      return this.#result(false, 'invalid-selection', beforeRevision)
    }

    const valueChanged = applied.value !== this.#value
    const selectionChanged = !selectionsEqual(beforeSelection, nextSelection)
    if (
      !valueChanged &&
      !selectionChanged &&
      frozenTransaction.origin !== 'external'
    ) {
      return this.#result(true, undefined, beforeRevision, positionMap)
    }

    this.#value = applied.value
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
        applied.inverse,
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

    let nextValue = this.#value
    const stages: (readonly MarkdownEditorChange[])[] = []
    const start = undo ? entry.steps.length - 1 : 0
    const end = undo ? -1 : entry.steps.length
    const direction = undo ? -1 : 1
    for (let index = start; index !== end; index += direction) {
      const step = entry.steps[index]!
      const changes = undo ? step.inverse : step.changes
      const applied = applyMarkdownEditorChanges(nextValue, changes)
      if (!applied) {
        const source = undo ? this.#undo : this.#redo
        source.push(entry)
        return this.#result(false, 'invalid-change', beforeRevision)
      }
      // Position-map creation snapshots these already-frozen history changes.
      stages.push(changes)
      nextValue = applied.value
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
      ...this.#result(
        true,
        undefined,
        beforeRevision,
        composeMarkdownEditorPositionMaps(stages),
      ),
      historyChanged: true,
      selectionChanged,
      valueChanged: true,
    }
  }

  #recordHistory(
    transaction: MarkdownEditorTransaction,
    inverse: readonly MarkdownEditorChange[],
    beforeSelection: MarkdownEditorResolvedSelection,
    afterSelection: MarkdownEditorResolvedSelection,
    context: MarkdownEditorDispatchContext,
  ) {
    const timestamp = context.now ?? Date.now()
    const mergeDirection = context.mergeDirection ?? 'none'
    const step = Object.freeze({
      changes: cloneChanges(transaction.changes),
      inverse: cloneChanges(inverse),
    })
    const retainedUnits = retainedUnitsFor(step.changes, step.inverse)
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
    transaction: freezeTransaction(transaction),
  })
