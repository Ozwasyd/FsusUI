import type {
  MarkdownStableProjection,
  MarkdownStableSyntaxNode,
} from '@fsusui/wasm/markdown-runtime'
import {
  collectMarkdownLiveInlineDecorations,
  type MarkdownLiveRevealPlan,
} from './markdown-editor-live-reveal'
import type {
  MarkdownEditorFocusBlock,
  MarkdownEditorFocusState,
} from './markdown-editor-writing-aids'

export const MARKDOWN_LIVE_VISUAL_WINDOW_THRESHOLD = 50_000

export type MarkdownLiveVisualSegmentKind =
  | 'heading'
  | 'strong'
  | 'emphasis'
  | 'strong-emphasis'
  | 'inline-code'
  | 'link-label'
  | 'link-destination'
  | 'image-alt'
  | 'list-marker'
  | 'task-marker'
  | 'task-checked'
  | 'quote'
  | 'code-block'
  | 'code-language'
  | 'table-header'
  | 'table-marker'
  | 'malformed'
  | 'plain'

export interface MarkdownLiveVisualSegment {
  readonly key: string
  readonly start: number
  readonly end: number
  readonly text: string
  readonly kind: MarkdownLiveVisualSegmentKind
  readonly marker: boolean
  readonly revealed: boolean
  readonly dimmed: boolean
  readonly exempt: boolean
  readonly nodeId?: string
}

export interface MarkdownLiveVisualInput {
  readonly source: string
  readonly projection?: MarkdownStableProjection
  readonly reveal?: MarkdownLiveRevealPlan | null
  readonly focusState?: MarkdownEditorFocusState | null
  readonly activeNodeIds?: readonly string[] | ReadonlySet<string> | null
}

interface VisualSpan {
  readonly start: number
  readonly end: number
  readonly kind: MarkdownLiveVisualSegmentKind
  readonly marker: boolean
  readonly priority: number
}

type SweepEvent =
  | {
      readonly offset: number
      readonly type: 'visual-enter' | 'visual-exit'
      readonly span: VisualSpan
    }
  | {
      readonly offset: number
      readonly type: 'reveal-enter' | 'reveal-exit'
    }
  | {
      readonly offset: number
      readonly type: 'focus-enter' | 'focus-exit'
      readonly block: MarkdownEditorFocusBlock
    }

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff

const clampBoundary = (source: string, offset: number): number => {
  const clamped = Math.max(0, Math.min(source.length, Math.trunc(offset)))
  if (
    clamped > 0 &&
    clamped < source.length &&
    isHighSurrogate(source.charCodeAt(clamped - 1)) &&
    isLowSurrogate(source.charCodeAt(clamped))
  ) {
    return clamped - 1
  }
  return clamped
}

const FENCE_OPEN_WITH_LANG_RE =
  /^([ \t]*(?:`{3,}|~{3,}|:{3,}))([ \t]*)(\S(?:.*\S)?)[ \t]*$/
const TASK_CHECKBOX_RE = /\[[ xX]\]/
const TASK_CHECKED_RE = /\[[xX]\]/

interface CachedFocusResult {
  readonly focusState: MarkdownEditorFocusState
  readonly revealKey: string
  readonly segments: readonly MarkdownLiveVisualSegment[]
}

interface CachedFocusDimmedBase {
  readonly blockCount: number
  readonly blockRangeSig: number
  readonly blocks: readonly MarkdownEditorFocusBlock[]
  readonly segments: readonly MarkdownLiveVisualSegment[]
  readonly segStarts: Int32Array
  readonly segEnds: Int32Array
}

interface CachedBaseVisual {
  readonly source: string
  readonly runs: readonly BaseVisualRun[]
  plainSegments?: readonly MarkdownLiveVisualSegment[]
  lastFocusResult?: CachedFocusResult
  focusDimmedBase?: CachedFocusDimmedBase
}

interface BaseVisualRun {
  readonly start: number
  readonly end: number
  readonly kind: MarkdownLiveVisualSegmentKind
  readonly marker: boolean
  plainSegment?: MarkdownLiveVisualSegment
}

interface CachedWindowedBaseVisual extends CachedBaseVisual {
  readonly activeIdsRef: readonly string[] | ReadonlySet<string> | null
  readonly activeSet: ReadonlySet<string> | null
  readonly revealNodeId: string | null
}

const baseVisualCache = /*#__PURE__*/ new WeakMap<MarkdownStableProjection, CachedBaseVisual>()
const windowedBaseVisualCache = /*#__PURE__*/ new WeakMap<
  MarkdownStableProjection,
  CachedWindowedBaseVisual
>()

const isSortedByStart = (
  ranges: readonly { readonly start: number }[],
): boolean => {
  for (let i = 1; i < ranges.length; i += 1) {
    if (ranges[i]!.start < ranges[i - 1]!.start) return false
  }
  return true
}

const collectBlockSpans = (
  source: string,
  projection: MarkdownStableProjection,
  activeSet: ReadonlySet<string> | null,
  pushSpan: (
    start: number,
    end: number,
    kind: MarkdownLiveVisualSegmentKind,
    marker: boolean,
    priority: number,
  ) => void,
) => {
  const nodes = projection.nodes
  const visitNode = (node: MarkdownStableSyntaxNode) => {
    if (node.kind === 'malformed' || node.status === 'malformed') {
      pushSpan(node.rawRange.start, node.rawRange.end, 'malformed', false, 70)
      for (const range of node.rawMarkerRanges) {
        pushSpan(range.start, range.end, 'malformed', true, 75)
      }
      return
    }

    if (node.kind === 'heading') {
      pushSpan(node.rawRange.start, node.rawRange.end, 'heading', false, 10)
      for (const range of node.rawMarkerRanges) {
        pushSpan(range.start, range.end, 'heading', true, 20)
      }
      return
    }

    if (node.kind === 'quote') {
      pushSpan(node.rawRange.start, node.rawRange.end, 'quote', false, 10)
      for (const range of node.rawMarkerRanges) {
        pushSpan(range.start, range.end, 'quote', true, 20)
      }
      return
    }

    if (node.kind === 'list') {
      for (const range of node.rawMarkerRanges) {
        pushSpan(range.start, range.end, 'list-marker', true, 20)
      }
      return
    }

    if (node.kind === 'task') {
      const sortedMarkers = isSortedByStart(node.rawMarkerRanges)
        ? node.rawMarkerRanges
        : [...node.rawMarkerRanges].sort((left, right) => left.start - right.start)
      const contentRanges = node.rawContentRanges
      const orderedContents = isSortedByStart(contentRanges)
        ? contentRanges
        : [...contentRanges].sort((a, b) => a.start - b.start)
      let contentCursor = 0
      const contentLen = orderedContents.length

      for (let index = 0; index < sortedMarkers.length; index += 1) {
        const markerRange = sortedMarkers[index]!
        const markerText = source.slice(markerRange.start, markerRange.end)
        const isTaskCheckbox = TASK_CHECKBOX_RE.test(markerText)
        pushSpan(
          markerRange.start,
          markerRange.end,
          isTaskCheckbox ? 'task-marker' : 'list-marker',
          true,
          20,
        )
        if (TASK_CHECKED_RE.test(markerText)) {
          const limit =
            sortedMarkers[index + 1]?.start ?? node.rawRange.end
          while (
            contentCursor < contentLen &&
            orderedContents[contentCursor]!.start < markerRange.end
          ) {
            contentCursor += 1
          }
          let k = contentCursor
          while (k < contentLen && orderedContents[k]!.start < limit) {
            const contentRange = orderedContents[k]!
            if (contentRange.end <= limit) {
              pushSpan(
                contentRange.start,
                contentRange.end,
                'task-checked',
                false,
                10,
              )
            }
            k += 1
          }
          contentCursor = k
        }
      }
      return
    }

    if (
      node.kind === 'code' ||
      node.kind === 'mermaid' ||
      node.kind === 'latex'
    ) {
      pushSpan(node.rawRange.start, node.rawRange.end, 'code-block', false, 10)
      for (let index = 0; index < node.rawMarkerRanges.length; index += 1) {
        const range = node.rawMarkerRanges[index]!
        if (index === 0) {
          const markerText = source.slice(range.start, range.end)
          const match = markerText.match(FENCE_OPEN_WITH_LANG_RE)
          if (match) {
            const fenceEnd = range.start + match[1]!.length
            const langStart = fenceEnd + match[2]!.length
            const langEnd = langStart + match[3]!.length
            pushSpan(range.start, fenceEnd, 'code-block', true, 20)
            pushSpan(langStart, langEnd, 'code-language', false, 25)
            if (langEnd < range.end) {
              pushSpan(langEnd, range.end, 'code-block', true, 20)
            }
            continue
          }
        }
        pushSpan(range.start, range.end, 'code-block', true, 20)
      }
      return
    }

    if (node.kind === 'table') {
      if (node.table) {
        const { rows, separatorRow } = node.table
        for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
          const row = rows[rowIndex]!
          if (rowIndex === separatorRow) {
            pushSpan(
              row.rawRange.start,
              row.rawRange.end,
              'table-marker',
              true,
              20,
            )
            continue
          }

          const sortedCells = isSortedByStart(row.rawCellRanges)
            ? row.rawCellRanges
            : [...row.rawCellRanges].sort((left, right) => left.start - right.start)
          if (rowIndex < separatorRow) {
            for (const cell of sortedCells) {
              pushSpan(cell.start, cell.end, 'table-header', false, 10)
            }
          }

          let cursor = row.rawRange.start
          const scanPipes = (from: number, to: number) => {
            for (let offset = from; offset < to; offset += 1) {
              if (source.charCodeAt(offset) === 124 /* '|' */) {
                pushSpan(offset, offset + 1, 'table-marker', true, 20)
              }
            }
          }
          for (const cell of sortedCells) {
            if (cell.start > cursor) {
              scanPipes(cursor, cell.start)
            }
            cursor = Math.max(cursor, cell.end)
          }
          if (cursor < row.rawRange.end) {
            scanPipes(cursor, row.rawRange.end)
          }
        }
      } else {
        for (const range of node.rawMarkerRanges) {
          pushSpan(range.start, range.end, 'table-marker', true, 20)
        }
      }
      return
    }

    if (node.kind === 'footnote') {
      for (const range of node.rawMarkerRanges) {
        pushSpan(range.start, range.end, 'link-label', true, 35)
      }
      for (const range of node.rawContentRanges) {
        pushSpan(range.start, range.end, 'link-label', false, 30)
      }
      return
    }

    if (node.kind === 'explicit-paragraph') {
      for (const range of node.rawMarkerRanges) {
        pushSpan(range.start, range.end, 'plain', true, 20)
      }
    }
  }

  if (activeSet !== null && activeSet.size * 2 < nodes.length) {
    for (const id of activeSet) {
      const resolved = projection.resolve(id)
      if (resolved.status === 'current' && resolved.node) {
        visitNode(resolved.node)
      }
    }
    return
  }

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!
    if (activeSet && !activeSet.has(node.id)) {
      continue
    }
    visitNode(node)
  }
}

const collectInlineSpans = (
  source: string,
  projection: MarkdownStableProjection,
  activeSet: ReadonlySet<string> | null,
  pushSpan: (
    start: number,
    end: number,
    kind: MarkdownLiveVisualSegmentKind,
    marker: boolean,
    priority: number,
  ) => void,
) => {
  const decorations = collectMarkdownLiveInlineDecorations(source, projection, {
    activeNodeIds: activeSet,
  })
  for (const decoration of decorations) {
    if (
      decoration.markerKind === 'link' ||
      decoration.markerKind === 'image'
    ) {
      const delimiterKind: MarkdownLiveVisualSegmentKind =
        decoration.markerKind === 'image' ? 'image-alt' : 'link-label'
      for (const range of decoration.revealedRanges) {
        if (range.role === 'open' || range.role === 'close') {
          pushSpan(range.start, range.end, delimiterKind, true, 35)
        } else if (range.role === 'label') {
          pushSpan(range.start, range.end, 'link-label', false, 30)
        } else if (range.role === 'alt') {
          pushSpan(range.start, range.end, 'image-alt', false, 30)
        } else if (range.role === 'destination' || range.role === 'title') {
          pushSpan(range.start, range.end, 'link-destination', false, 50)
        } else if (range.role === 'source-escape') {
          pushSpan(range.start, range.end, 'malformed', false, 70)
        }
      }
      continue
    }

    if (
      decoration.markerKind === 'emphasis' ||
      decoration.markerKind === 'strong' ||
      decoration.markerKind === 'strong-emphasis'
    ) {
      const kind = decoration.markerKind
      for (const range of decoration.revealedRanges) {
        if (range.role === 'open' || range.role === 'close') {
          pushSpan(range.start, range.end, kind, true, 45)
        } else if (range.role === 'content') {
          pushSpan(range.start, range.end, kind, false, 40)
        }
      }
      continue
    }

    if (decoration.markerKind === 'code') {
      for (const range of decoration.revealedRanges) {
        if (range.role === 'open' || range.role === 'close') {
          pushSpan(range.start, range.end, 'inline-code', true, 65)
        } else if (range.role === 'content') {
          pushSpan(range.start, range.end, 'inline-code', false, 60)
        }
      }
      continue
    }

    if (decoration.markerKind === 'heading') {
      for (const range of decoration.revealedRanges) {
        if (range.role === 'open') {
          pushSpan(range.start, range.end, 'heading', true, 20)
        }
      }
    }
  }
}

const resolveActiveVisual = (
  activeVisuals: readonly VisualSpan[],
): { readonly kind: MarkdownLiveVisualSegmentKind; readonly marker: boolean } => {
  if (activeVisuals.length === 0) {
    return { kind: 'plain', marker: false }
  }

  let winner = activeVisuals[0]!
  for (let index = 1; index < activeVisuals.length; index += 1) {
    const candidate = activeVisuals[index]!
    if (
      candidate.priority > winner.priority ||
      (candidate.priority === winner.priority &&
        candidate.marker &&
        !winner.marker)
    ) {
      winner = candidate
    }
  }

  if (
    !winner.marker &&
    (winner.kind === 'strong' || winner.kind === 'emphasis')
  ) {
    let hasStrong = winner.kind === 'strong'
    let hasEmphasis = winner.kind === 'emphasis'
    for (const candidate of activeVisuals) {
      if (candidate.marker || candidate.priority < 40) continue
      if (candidate.kind === 'strong') hasStrong = true
      else if (candidate.kind === 'emphasis') hasEmphasis = true
      else if (candidate.kind === 'strong-emphasis') {
        hasStrong = true
        hasEmphasis = true
      }
    }
    if (hasStrong && hasEmphasis) {
      return { kind: 'strong-emphasis', marker: false }
    }
  }

  return { kind: winner.kind, marker: winner.marker }
}

const makeSegment = (
  source: string,
  start: number,
  end: number,
  kind: MarkdownLiveVisualSegmentKind,
  marker: boolean,
  revealed: boolean,
  dimmed: boolean,
  exempt: boolean,
  nodeId?: string,
): MarkdownLiveVisualSegment =>
  Object.freeze({
    dimmed,
    end,
    exempt,
    key: `${start}:${end}:${kind}:${marker ? 1 : 0}`,
    kind,
    marker,
    ...(nodeId !== undefined ? { nodeId } : {}),
    revealed,
    start,
    text: source.slice(start, end),
  })

const buildBaseVisualRuns = (
  source: string,
  projection: MarkdownStableProjection,
  activeSet: ReadonlySet<string> | null,
): readonly BaseVisualRun[] => {
  const events: Array<{
    readonly offset: number
    readonly type: 'visual-enter' | 'visual-exit'
    readonly span: VisualSpan
  }> = []
  const pushSpan = (
    rawStart: number,
    rawEnd: number,
    kind: MarkdownLiveVisualSegmentKind,
    marker: boolean,
    priority: number,
  ) => {
    const start = clampBoundary(source, rawStart)
    const end = clampBoundary(source, rawEnd)
    if (end <= start) return
    const span: VisualSpan = { end, kind, marker, priority, start }
    events.push({ offset: start, span, type: 'visual-enter' })
    events.push({ offset: end, span, type: 'visual-exit' })
  }

  collectBlockSpans(source, projection, activeSet, pushSpan)
  collectInlineSpans(source, projection, activeSet, pushSpan)

  if (events.length === 0) {
    return [
      {
        end: source.length,
        kind: 'plain',
        marker: false,
        start: 0,
      },
    ]
  }

  events.sort((left, right) => left.offset - right.offset)

  const activeVisuals: VisualSpan[] = []
  const runs: BaseVisualRun[] = []

  const emitInterval = (start: number, end: number) => {
    if (end <= start) return
    const { kind, marker } = resolveActiveVisual(activeVisuals)
    const previous = runs[runs.length - 1]
    if (
      previous &&
      previous.end === start &&
      previous.kind === kind &&
      previous.marker === marker
    ) {
      ;(previous as { end: number }).end = end
      return
    }
    runs.push({ end, kind, marker, start })
  }

  let cursor = 0
  let eventIndex = 0
  while (eventIndex < events.length) {
    const offset = events[eventIndex]!.offset
    if (offset > cursor) {
      emitInterval(cursor, offset)
      cursor = offset
    }
    while (eventIndex < events.length && events[eventIndex]!.offset === offset) {
      const event = events[eventIndex]!
      if (event.type === 'visual-enter') {
        activeVisuals.push(event.span)
      } else {
        const found = activeVisuals.indexOf(event.span)
        if (found !== -1) activeVisuals.splice(found, 1)
      }
      eventIndex += 1
    }
  }
  if (cursor < source.length) {
    emitInterval(cursor, source.length)
  }

  return runs
}

const getRunPlainSegment = (
  source: string,
  run: BaseVisualRun,
): MarkdownLiveVisualSegment => {
  let seg = run.plainSegment
  if (!seg) {
    seg = makeSegment(source, run.start, run.end, run.kind, run.marker, false, false, false)
    run.plainSegment = seg
  }
  return seg
}

const getPlainSegments = (
  cached: CachedBaseVisual,
): readonly MarkdownLiveVisualSegment[] => {
  if (cached.plainSegments) return cached.plainSegments
  const runs = cached.runs
  const out = new Array<MarkdownLiveVisualSegment>(runs.length)
  for (let i = 0; i < runs.length; i += 1) {
    out[i] = getRunPlainSegment(cached.source, runs[i]!)
  }
  const frozen = Object.freeze(out)
  cached.plainSegments = frozen
  return frozen
}

const getBaseVisualCache = (
  source: string,
  projection: MarkdownStableProjection,
): CachedBaseVisual => {
  const existing = baseVisualCache.get(projection)
  if (existing && existing.source === source) return existing
  const built: CachedBaseVisual = {
    runs: buildBaseVisualRuns(source, projection, null),
    source,
  }
  baseVisualCache.set(projection, built)
  return built
}

const getWindowedBaseVisualCache = (
  source: string,
  projection: MarkdownStableProjection,
  activeNodeIds: readonly string[] | ReadonlySet<string>,
  revealNodeId: string | null,
): CachedWindowedBaseVisual => {
  const existing = windowedBaseVisualCache.get(projection)
  if (
    existing &&
    existing.source === source &&
    existing.activeIdsRef === activeNodeIds &&
    (existing.revealNodeId === revealNodeId ||
      (revealNodeId !== null && existing.activeSet?.has(revealNodeId) === true))
  ) {
    return existing
  }
  let activeSet: ReadonlySet<string>
  if (
    activeNodeIds instanceof Set &&
    (revealNodeId === null || activeNodeIds.has(revealNodeId))
  ) {
    activeSet = activeNodeIds
  } else {
    const nextSet = new Set(activeNodeIds)
    if (revealNodeId !== null) nextSet.add(revealNodeId)
    activeSet = nextSet
  }
  const built: CachedWindowedBaseVisual = {
    activeIdsRef: activeNodeIds,
    activeSet,
    revealNodeId,
    runs: buildBaseVisualRuns(source, projection, activeSet),
    source,
  }
  windowedBaseVisualCache.set(projection, built)
  return built
}

const buildRevealRangesKey = (
  revealRanges: readonly { readonly start: number; readonly end: number }[] | null,
): string => {
  if (!revealRanges || revealRanges.length === 0) return ''
  if (revealRanges.length === 1) {
    const r = revealRanges[0]!
    return `${r.start}:${r.end}`
  }
  let key = ''
  for (let i = 0; i < revealRanges.length; i += 1) {
    const r = revealRanges[i]!
    if (i > 0) key += ','
    key += `${r.start}:${r.end}`
  }
  return key
}

const normalizeDisjointRanges = (
  source: string,
  ranges: readonly { readonly start: number; readonly end: number }[],
): Array<{ start: number; end: number }> => {
  const normalized: Array<{ start: number; end: number }> = []
  for (let i = 0; i < ranges.length; i += 1) {
    const range = ranges[i]!
    const start = clampBoundary(source, range.start)
    const end = clampBoundary(source, range.end)
    if (end > start) normalized.push({ end, start })
  }
  if (normalized.length <= 1) return normalized
  normalized.sort((a, b) => a.start - b.start || a.end - b.end)
  const merged: Array<{ start: number; end: number }> = [normalized[0]!]
  for (let i = 1; i < normalized.length; i += 1) {
    const curr = normalized[i]!
    const prev = merged[merged.length - 1]!
    if (curr.start <= prev.end) {
      if (curr.end > prev.end) prev.end = curr.end
    } else {
      merged.push(curr)
    }
  }
  return merged
}

const applyRevealToBaseRuns = (
  source: string,
  runs: readonly BaseVisualRun[],
  revealRanges: readonly { readonly start: number; readonly end: number }[],
): readonly MarkdownLiveVisualSegment[] => {
  const out: MarkdownLiveVisualSegment[] = []
  let rIdx = 0
  const rLen = revealRanges.length
  for (let i = 0; i < runs.length; i += 1) {
    const run = runs[i]!
    while (rIdx < rLen && revealRanges[rIdx]!.end <= run.start) {
      rIdx += 1
    }
    if (rIdx >= rLen || revealRanges[rIdx]!.start >= run.end) {
      out.push(getRunPlainSegment(source, run))
      continue
    }
    let pos = run.start
    let scan = rIdx
    while (scan < rLen && revealRanges[scan]!.start < run.end) {
      const rv = revealRanges[scan]!
      const overlapStart = rv.start > pos ? rv.start : pos
      const overlapEnd = rv.end < run.end ? rv.end : run.end
      if (overlapStart > pos) {
        out.push(
          makeSegment(source, pos, overlapStart, run.kind, run.marker, false, false, false),
        )
      }
      if (overlapEnd > overlapStart) {
        out.push(
          makeSegment(source, overlapStart, overlapEnd, run.kind, run.marker, true, false, false),
        )
      }
      pos = overlapEnd
      if (rv.end <= run.end) {
        scan += 1
      } else {
        break
      }
    }
    if (pos < run.end) {
      out.push(
        makeSegment(source, pos, run.end, run.kind, run.marker, false, false, false),
      )
    }
    rIdx = scan
  }
  return Object.freeze(out)
}

/**
 * Pure O(N) / O(S log S), SSR-safe visual segmentation for Live mode.
 * Produces a flat sorted list of non-overlapping segments covering
 * `[0, source.length]` with exact character fidelity (`join('') === source`).
 */
export const createMarkdownLiveVisualSegments = (
  input: MarkdownLiveVisualInput,
): readonly MarkdownLiveVisualSegment[] => {
  const { source, projection, reveal, focusState, activeNodeIds } = input
  if (source.length === 0) {
    return Object.freeze([])
  }

  const focusEnabled = Boolean(focusState?.enabled)
  const useWindow =
    projection &&
    projection.nodes.length > 0 &&
    source.length > MARKDOWN_LIVE_VISUAL_WINDOW_THRESHOLD &&
    activeNodeIds != null

  // Cached base-visual fast path for both unwindowed and windowed projections:
  // cursor moves, reveal updates, and intra-block Focus updates skip all block/inline
  // parsing, regex matching, and O(S log S) visual span sorting.
  if (projection && projection.nodes.length > 0) {
    const revealNodeId =
      reveal && reveal.state !== 'inactive' && reveal.target
        ? reveal.target.nodeId
        : null
    const cached: CachedBaseVisual = useWindow
      ? getWindowedBaseVisualCache(source, projection, activeNodeIds, revealNodeId)
      : getBaseVisualCache(source, projection)
    const rawRevealRanges =
      reveal && reveal.state !== 'inactive' && reveal.target
        ? reveal.target.revealedRanges
        : null
    const revealRanges =
      rawRevealRanges && rawRevealRanges.length > 0
        ? normalizeDisjointRanges(source, rawRevealRanges)
        : null

    if (!focusEnabled) {
      if (!revealRanges || revealRanges.length === 0) {
        return getPlainSegments(cached)
      }
      return applyRevealToBaseRuns(source, cached.runs, revealRanges)
    }

    const revealKey = buildRevealRangesKey(revealRanges)
    if (
      focusState &&
      cached.lastFocusResult &&
      cached.lastFocusResult.focusState === focusState &&
      cached.lastFocusResult.revealKey === revealKey
    ) {
      return cached.lastFocusResult.segments
    }

    // Focus enabled: build an all-dimmed baseline ONCE per (cached, blockLayout),
    // then incrementally patch ONLY the active/exempt/revealed intervals on caret moves!
    if (focusState) {
      const fBlocks = focusState.blocks
      const fLen = fBlocks.length
      let blockRangeSig = fLen | 0
      for (let i = 0; i < fLen; i += 1) {
        const b = fBlocks[i]!
        blockRangeSig =
          Math.imul(blockRangeSig ^ b.sourceRange[0], 16777619) ^ b.sourceRange[1]
      }
      let dimmedBase = cached.focusDimmedBase
      if (
        dimmedBase &&
        (dimmedBase.blockCount !== fLen ||
          dimmedBase.blockRangeSig !== blockRangeSig)
      ) {
        dimmedBase = undefined
      }

      const sweepFocusRange = (
        rangeStart: number,
        rangeEnd: number,
        blocksToUse: readonly MarkdownEditorFocusBlock[],
        revealsToUse: readonly { readonly start: number; readonly end: number }[] | null,
      ): MarkdownLiveVisualSegment[] => {
        const overlayEvents: Array<
          | { readonly offset: number; readonly type: 'reveal-enter' | 'reveal-exit' }
          | {
              readonly offset: number
              readonly type: 'focus-enter' | 'focus-exit'
              readonly block: MarkdownEditorFocusBlock
            }
        > = []
        if (revealsToUse) {
          for (let i = 0; i < revealsToUse.length; i += 1) {
            const range = revealsToUse[i]!
            if (range.end <= rangeStart || range.start >= rangeEnd) continue
            overlayEvents.push({
              offset: range.start < rangeStart ? rangeStart : range.start,
              type: 'reveal-enter',
            })
            overlayEvents.push({
              offset: range.end > rangeEnd ? rangeEnd : range.end,
              type: 'reveal-exit',
            })
          }
        }
        for (let i = 0; i < blocksToUse.length; i += 1) {
          const block = blocksToUse[i]!
          const start = clampBoundary(source, block.sourceRange[0])
          const end = clampBoundary(source, block.sourceRange[1])
          if (end <= start || end <= rangeStart || start >= rangeEnd) continue
          overlayEvents.push({ block, offset: start, type: 'focus-enter' })
          overlayEvents.push({ block, offset: end, type: 'focus-exit' })
        }
        let overlaySorted = true
        for (let i = 1; i < overlayEvents.length; i += 1) {
          if (overlayEvents[i]!.offset < overlayEvents[i - 1]!.offset) {
            overlaySorted = false
            break
          }
        }
        if (!overlaySorted) {
          overlayEvents.sort((left, right) => left.offset - right.offset)
        }

        const activeFocusBlocks: MarkdownEditorFocusBlock[] = []
        let revealDepth = 0
        const merged: Array<{
          start: number
          end: number
          kind: MarkdownLiveVisualSegmentKind
          marker: boolean
          revealed: boolean
          dimmed: boolean
          exempt: boolean
          nodeId?: string
        }> = []

        const emitFocusInterval = (
          start: number,
          end: number,
          kind: MarkdownLiveVisualSegmentKind,
          marker: boolean,
        ) => {
          if (end <= start) return
          const revealed = revealDepth > 0
          const focusBlock =
            activeFocusBlocks.length > 0
              ? activeFocusBlocks[activeFocusBlocks.length - 1]
              : undefined
          const dimmed = focusBlock ? focusBlock.dimmed : false
          const exempt = focusBlock ? focusBlock.exempt : true
          const nodeId = focusBlock?.id
          const previous = merged[merged.length - 1]
          if (
            previous &&
            previous.end === start &&
            previous.kind === kind &&
            previous.marker === marker &&
            previous.revealed === revealed &&
            previous.dimmed === dimmed &&
            previous.exempt === exempt &&
            previous.nodeId === nodeId
          ) {
            previous.end = end
            return
          }
          merged.push({ dimmed, end, exempt, kind, marker, nodeId, revealed, start })
        }

        const runs = cached.runs
        // Binary search first run with run.end > rangeStart
        let rLo = 0
        let rHi = runs.length
        while (rLo < rHi) {
          const mid = (rLo + rHi) >>> 1
          if (runs[mid]!.end <= rangeStart) rLo = mid + 1
          else rHi = mid
        }
        let runIndex = rLo
        let overlayIndex = 0
        let cursor = rangeStart
        while (cursor < rangeEnd) {
          while (runIndex < runs.length && runs[runIndex]!.end <= cursor) {
            runIndex += 1
          }
          while (
            overlayIndex < overlayEvents.length &&
            overlayEvents[overlayIndex]!.offset <= cursor
          ) {
            const event = overlayEvents[overlayIndex]!
            if (event.type === 'reveal-enter') {
              revealDepth += 1
            } else if (event.type === 'reveal-exit') {
              revealDepth = Math.max(0, revealDepth - 1)
            } else if (event.type === 'focus-enter') {
              activeFocusBlocks.push(event.block)
            } else if (event.type === 'focus-exit') {
              const found = activeFocusBlocks.indexOf(event.block)
              if (found !== -1) activeFocusBlocks.splice(found, 1)
            }
            overlayIndex += 1
          }
          const run = runs[runIndex]
          const runEnd = run ? (run.end < rangeEnd ? run.end : rangeEnd) : rangeEnd
          const nextOverlay =
            overlayIndex < overlayEvents.length
              ? overlayEvents[overlayIndex]!.offset
              : rangeEnd
          const nextOffset = runEnd < nextOverlay ? runEnd : nextOverlay
          if (nextOffset > cursor) {
            emitFocusInterval(
              cursor,
              nextOffset,
              run ? run.kind : 'plain',
              run ? run.marker : false,
            )
            cursor = nextOffset
          } else {
            break
          }
        }

        const out = new Array<MarkdownLiveVisualSegment>(merged.length)
        for (let i = 0; i < merged.length; i += 1) {
          const seg = merged[i]!
          out[i] = makeSegment(
            source,
            seg.start,
            seg.end,
            seg.kind,
            seg.marker,
            seg.revealed,
            seg.dimmed,
            seg.exempt,
            seg.nodeId,
          )
        }
        return out
      }

      if (!dimmedBase) {
        const allDimmedBlocks: MarkdownEditorFocusBlock[] = new Array(fLen)
        for (let i = 0; i < fLen; i += 1) {
          const b = fBlocks[i]!
          allDimmedBlocks[i] =
            b.dimmed && !b.exempt
              ? b
              : Object.freeze({
                  id: b.id,
                  kind: b.kind,
                  sourceRange: b.sourceRange,
                  active: false,
                  dimmed: true,
                  exempt: false,
                })
        }
        const baseSegs = sweepFocusRange(0, source.length, allDimmedBlocks, null)
        const segStarts = new Int32Array(baseSegs.length)
        const segEnds = new Int32Array(baseSegs.length)
        for (let i = 0; i < baseSegs.length; i += 1) {
          segStarts[i] = baseSegs[i]!.start
          segEnds[i] = baseSegs[i]!.end
        }
        dimmedBase = {
          blockCount: fLen,
          blockRangeSig,
          blocks: allDimmedBlocks,
          segments: baseSegs,
          segStarts,
          segEnds,
        }
        cached.focusDimmedBase = dimmedBase
      }

      // Collect non-dimmed (active/exempt) blocks and reveal ranges to patch incrementally
      const dirtyRanges: Array<{ start: number; end: number }> = []
      const dirtyBlocks: MarkdownEditorFocusBlock[] = []
      for (let i = 0; i < fLen; i += 1) {
        const b = fBlocks[i]!
        if (!b.dimmed || b.exempt) {
          const s = clampBoundary(source, b.sourceRange[0])
          const e = clampBoundary(source, b.sourceRange[1])
          if (e > s) {
            dirtyRanges.push({ start: s, end: e })
            dirtyBlocks.push(b)
          }
        }
      }
      if (revealRanges) {
        for (let i = 0; i < revealRanges.length; i += 1) {
          const r = revealRanges[i]!
          if (r.end > r.start) dirtyRanges.push({ start: r.start, end: r.end })
        }
      }

      if (dirtyRanges.length === 0) {
        const frozenResult = Object.freeze(dimmedBase.segments.slice())
        cached.lastFocusResult = { focusState, revealKey, segments: frozenResult }
        return frozenResult
      }

      // Fast incremental patch when few blocks are modified (99.9% of Focus updates)
      if (dirtyRanges.length <= 32) {
        const baseSegs = dimmedBase.segments
        const segStarts = dimmedBase.segStarts
        const segEnds = dimmedBase.segEnds
        const baseLen = baseSegs.length
        // Sort and merge dirty ranges expanded to enclosing base segment boundaries
        dirtyRanges.sort((a, b) => a.start - b.start || a.end - b.end)
        const patches: Array<{ segStartIdx: number; segEndIdx: number; pStart: number; pEnd: number }> = []
        for (let i = 0; i < dirtyRanges.length; i += 1) {
          const dr = dirtyRanges[i]!
          let lo = 0
          let hi = baseLen
          while (lo < hi) {
            const mid = (lo + hi) >>> 1
            if (segEnds[mid]! <= dr.start) lo = mid + 1
            else hi = mid
          }
          const segStartIdx = lo
          let eLo = segStartIdx
          let eHi = baseLen
          while (eLo < eHi) {
            const mid = (eLo + eHi) >>> 1
            if (segStarts[mid]! < dr.end) eLo = mid + 1
            else eHi = mid
          }
          const segEndIdx = eLo
          if (segStartIdx >= segEndIdx) continue
          const pStart = segStarts[segStartIdx]!
          const pEnd = segEnds[segEndIdx - 1]!
          const prev = patches[patches.length - 1]
          if (prev && segStartIdx <= prev.segEndIdx) {
            if (segEndIdx > prev.segEndIdx) {
              prev.segEndIdx = segEndIdx
              prev.pEnd = pEnd
            }
          } else {
            patches.push({ segStartIdx, segEndIdx, pStart, pEnd })
          }
        }

        // Gather all blocks overlapping any patch window
        const result: MarkdownLiveVisualSegment[] = []
        let prevSegIdx = 0
        for (let p = 0; p < patches.length; p += 1) {
          const patch = patches[p]!
          for (let s = prevSegIdx; s < patch.segStartIdx; s += 1) {
            result.push(baseSegs[s]!)
          }
          // Find overlapping focusState.blocks for [patch.pStart, patch.pEnd]
          const localBlocks: MarkdownEditorFocusBlock[] = []
          for (let b = 0; b < fLen; b += 1) {
            const blk = fBlocks[b]!
            if (blk.sourceRange[1] <= patch.pStart) continue
            if (blk.sourceRange[0] >= patch.pEnd) {
              if (b > 0 && blk.sourceRange[0] >= fBlocks[b - 1]!.sourceRange[0]) break
              continue
            }
            localBlocks.push(blk)
          }
          const localSegs = sweepFocusRange(
            patch.pStart,
            patch.pEnd,
            localBlocks,
            revealRanges,
          )
          for (let k = 0; k < localSegs.length; k += 1) {
            result.push(localSegs[k]!)
          }
          prevSegIdx = patch.segEndIdx
        }
        for (let s = prevSegIdx; s < baseLen; s += 1) {
          result.push(baseSegs[s]!)
        }

        const frozenResult = Object.freeze(result)
        cached.lastFocusResult = { focusState, revealKey, segments: frozenResult }
        return frozenResult
      }

      const fullSegs = sweepFocusRange(0, source.length, fBlocks, revealRanges)
      const frozenResult = Object.freeze(fullSegs)
      cached.lastFocusResult = { focusState, revealKey, segments: frozenResult }
      return frozenResult
    }
  }

  const events: SweepEvent[] = []
  const pushSpan = (
    rawStart: number,
    rawEnd: number,
    kind: MarkdownLiveVisualSegmentKind,
    marker: boolean,
    priority: number,
  ) => {
    const start = clampBoundary(source, rawStart)
    const end = clampBoundary(source, rawEnd)
    if (end <= start) return
    const span: VisualSpan = { end, kind, marker, priority, start }
    events.push({ offset: start, span, type: 'visual-enter' })
    events.push({ offset: end, span, type: 'visual-exit' })
  }

  if (projection && projection.nodes.length > 0) {
    let activeSet: ReadonlySet<string> | null = null
    if (useWindow) {
      const revealNodeId =
        reveal && reveal.state !== 'inactive' && reveal.target
          ? reveal.target.nodeId
          : null
      if (
        activeNodeIds instanceof Set &&
        (revealNodeId === null || activeNodeIds.has(revealNodeId))
      ) {
        activeSet = activeNodeIds
      } else {
        const nextSet = new Set(activeNodeIds)
        if (revealNodeId !== null) nextSet.add(revealNodeId)
        activeSet = nextSet
      }
    }

    collectBlockSpans(source, projection, activeSet, pushSpan)
    collectInlineSpans(source, projection, activeSet, pushSpan)
  }

  if (reveal && reveal.state !== 'inactive' && reveal.target) {
    for (const range of reveal.target.revealedRanges) {
      const start = clampBoundary(source, range.start)
      const end = clampBoundary(source, range.end)
      if (end <= start) continue
      events.push({ offset: start, type: 'reveal-enter' })
      events.push({ offset: end, type: 'reveal-exit' })
    }
  }

  if (focusEnabled && focusState) {
    for (const block of focusState.blocks) {
      const start = clampBoundary(source, block.sourceRange[0])
      const end = clampBoundary(source, block.sourceRange[1])
      if (end <= start) continue
      events.push({ block, offset: start, type: 'focus-enter' })
      events.push({ block, offset: end, type: 'focus-exit' })
    }
  }

  if (events.length === 0) {
    return Object.freeze([
      makeSegment(source, 0, source.length, 'plain', false, false, false, false),
    ])
  }

  events.sort((left, right) => left.offset - right.offset)

  const activeVisuals: VisualSpan[] = []
  const activeFocusBlocks: MarkdownEditorFocusBlock[] = []
  let revealDepth = 0

  const merged: Array<{
    start: number
    end: number
    kind: MarkdownLiveVisualSegmentKind
    marker: boolean
    revealed: boolean
    dimmed: boolean
    exempt: boolean
    nodeId?: string
  }> = []

  const emitInterval = (start: number, end: number) => {
    if (end <= start) return
    const { kind, marker } = resolveActiveVisual(activeVisuals)
    const revealed = revealDepth > 0
    const focusBlock =
      activeFocusBlocks.length > 0
        ? activeFocusBlocks[activeFocusBlocks.length - 1]
        : undefined
    const dimmed = focusEnabled ? (focusBlock ? focusBlock.dimmed : false) : false
    const exempt = focusEnabled ? (focusBlock ? focusBlock.exempt : true) : false
    const nodeId = focusEnabled ? focusBlock?.id : undefined

    const previous = merged[merged.length - 1]
    if (
      previous &&
      previous.end === start &&
      previous.kind === kind &&
      previous.marker === marker &&
      previous.revealed === revealed &&
      previous.dimmed === dimmed &&
      previous.exempt === exempt &&
      previous.nodeId === nodeId
    ) {
      previous.end = end
      return
    }

    merged.push({
      dimmed,
      end,
      exempt,
      kind,
      marker,
      nodeId,
      revealed,
      start,
    })
  }

  let cursor = 0
  let eventIndex = 0
  while (eventIndex < events.length) {
    const offset = events[eventIndex]!.offset
    if (offset > cursor) {
      emitInterval(cursor, offset)
      cursor = offset
    }
    while (
      eventIndex < events.length &&
      events[eventIndex]!.offset === offset
    ) {
      const event = events[eventIndex]!
      if (event.type === 'visual-enter') {
        activeVisuals.push(event.span)
      } else if (event.type === 'visual-exit') {
        const found = activeVisuals.indexOf(event.span)
        if (found !== -1) activeVisuals.splice(found, 1)
      } else if (event.type === 'reveal-enter') {
        revealDepth += 1
      } else if (event.type === 'reveal-exit') {
        revealDepth = Math.max(0, revealDepth - 1)
      } else if (event.type === 'focus-enter') {
        activeFocusBlocks.push(event.block)
      } else if (event.type === 'focus-exit') {
        const found = activeFocusBlocks.indexOf(event.block)
        if (found !== -1) activeFocusBlocks.splice(found, 1)
      }
      eventIndex += 1
    }
  }

  if (cursor < source.length) {
    emitInterval(cursor, source.length)
  }

  return Object.freeze(
    merged.map((segment) =>
      Object.freeze({
        dimmed: segment.dimmed,
        end: segment.end,
        exempt: segment.exempt,
        key: `${segment.start}:${segment.end}:${segment.kind}:${segment.marker ? 1 : 0}`,
        kind: segment.kind,
        marker: segment.marker,
        ...(segment.nodeId !== undefined ? { nodeId: segment.nodeId } : {}),
        revealed: segment.revealed,
        start: segment.start,
        text: source.slice(segment.start, segment.end),
      }),
    ),
  )
}
