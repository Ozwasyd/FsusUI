import { createMarkdownEditorProjection } from './markdown-editor-projection'
import { MarkdownRuntimeError } from './markdown-runtime-error'
import {
  createMarkdownSourceCoordinateMap,
  type MarkdownSourceCoordinateMap,
  type MarkdownSourceRange,
} from './markdown-source-coordinate-map'
import {
  stabilizeMarkdownEditorProjection,
  type MarkdownDocumentIdentity,
  type MarkdownStableProjection,
} from './markdown-syntax-identity'

export type SourceSelection = {
  readonly anchor: number
  readonly focus: number
}

export type MarkdownSourceSelection = SourceSelection

export type MarkdownAnchorAffinity = 'before' | 'after'

export type MarkdownVisualKind = 'text' | 'hidden' | 'atomic' | 'virtual'

export type MarkdownVisualPointName =
  | 'start'
  | 'end'
  | 'caret'
  | 'before'
  | 'after'
  | 'inside-source'

export type MarkdownSelectionDirection = 'collapsed' | 'forward' | 'backward'

export const MARKDOWN_POINTER_PLATFORMS = Object.freeze([
  'source',
  'live',
  'split',
  'preview',
] as const)

export type MarkdownPointerPlatform =
  (typeof MARKDOWN_POINTER_PLATFORMS)[number]

export type MarkdownHiddenTraversalDirection = 'forward' | 'backward'

export interface MarkdownPointerHit {
  readonly anchorId: string
  readonly point: MarkdownVisualPointName
  readonly affinity?: MarkdownAnchorAffinity
  readonly localOffset?: number
}

export interface MarkdownPointerSourcePosition {
  readonly offset: number
  readonly end: number
  readonly platform: MarkdownPointerPlatform
  readonly hidden: boolean
  readonly virtual: boolean
  readonly anchorId: string
}

export interface MarkdownHiddenTraversalQuery {
  readonly anchorId: string
  readonly direction: MarkdownHiddenTraversalDirection
}

export interface MarkdownHiddenTraversal {
  readonly offset: number
  readonly crossed: boolean
  readonly hidden: boolean
  readonly nextAnchorId: string
}

export interface MarkdownRevealHighlight {
  readonly anchorId: string
  readonly hidden: boolean
  readonly virtual: boolean
  readonly range: MarkdownSourceRange
}

export interface MarkdownSourceReveal {
  readonly identity: string
  readonly documentIdentity: MarkdownDocumentIdentity
  readonly highlights: readonly MarkdownRevealHighlight[]
  readonly reveal: MarkdownRevealTarget
}

export type MarkdownAnchorSyntaxRange =
  | readonly [number, number]
  | MarkdownSourceRange

export interface MarkdownAnchorSyntaxInput {
  readonly id: string
  readonly range: MarkdownAnchorSyntaxRange
  readonly projectionId?: string
  readonly hidden?: boolean
  readonly parentId?: string
  readonly atomic?: boolean
  readonly virtual?: boolean
}

export interface MarkdownAnchorMapInput {
  readonly identity: string | MarkdownDocumentIdentity
  readonly source: string
  readonly syntax?: readonly MarkdownAnchorSyntaxInput[]
  readonly projection?: MarkdownStableProjection
}

export interface MarkdownSourcePosition {
  readonly offset: number
  readonly affinity: MarkdownAnchorAffinity
}

export interface MarkdownVisualPoint {
  readonly kind: MarkdownVisualKind
  readonly anchorId: string
  readonly side?: MarkdownAnchorAffinity
  readonly point?: MarkdownVisualPointName
  readonly localOffset?: number
  readonly sourceOffset: number
  readonly hidden?: boolean
  readonly parentId?: string
  readonly virtual?: boolean
}

export interface MarkdownVisualSelection {
  readonly identity: string
  readonly documentIdentity: MarkdownDocumentIdentity
  readonly direction: MarkdownSelectionDirection
  readonly anchor: MarkdownVisualPoint
  readonly focus: MarkdownVisualPoint
}

export interface MarkdownVisualPointQuery {
  readonly anchorId: string
  readonly point: MarkdownVisualPointName
}

export interface MarkdownRevealQuery {
  readonly anchorId: string
}

export interface MarkdownRevealTarget {
  readonly virtual: boolean
  readonly identity: string
  readonly documentIdentity: MarkdownDocumentIdentity
  readonly anchorId: string
  readonly range: MarkdownSourceRange
}

export interface MarkdownRangeMutation {
  readonly delete?: readonly [number, number]
  readonly insert?: {
    readonly at: number
    readonly text?: string
    readonly length?: number
  }
}

export type MarkdownRemappedRange =
  | { readonly status: 'deleted' }
  | {
      readonly status: 'partial'
      readonly range: MarkdownSourceRange
    }
  | {
      readonly status: 'mapped'
      readonly range: MarkdownSourceRange
    }

export interface MarkdownAnchorSyntaxNode {
  readonly id: string
  readonly projectionId: string
  readonly start: number
  readonly end: number
  readonly hidden: boolean
  readonly atomic: boolean
  readonly virtual: boolean
  readonly parentId?: string
}

export interface MarkdownAnchorMap {
  readonly identity: string
  readonly documentIdentity: MarkdownDocumentIdentity
  readonly source: string
  readonly coordinates: MarkdownSourceCoordinateMap
  readonly syntax: readonly MarkdownAnchorSyntaxNode[]
  sourceSelectionToVisual(selection: SourceSelection): MarkdownVisualSelection
  visualAnchorToSourceSelection(
    visual: MarkdownVisualSelection,
  ): SourceSelection
  sourcePositionToVisual(position: MarkdownSourcePosition): MarkdownVisualPoint
  visualPointToSource(query: MarkdownVisualPointQuery): {
    readonly offset: number
    readonly end: number
  }
  reveal(query: MarkdownRevealQuery): MarkdownRevealTarget
  remapRange(
    range: MarkdownSourceRange,
    mutation: MarkdownRangeMutation,
  ): MarkdownRemappedRange
  sourceRangeToVisual(range: MarkdownSourceRange): MarkdownVisualSelection
  pointerHitToSource(
    hit: MarkdownPointerHit,
    options?: { readonly platform?: MarkdownPointerPlatform },
  ): MarkdownPointerSourcePosition
  traverseHiddenMarker(
    query: MarkdownHiddenTraversalQuery,
  ): MarkdownHiddenTraversal
  sourceRangeToReveal(range: MarkdownSourceRange): MarkdownSourceReveal
}

const documentIdentityOf = (
  identity: string | MarkdownDocumentIdentity,
): MarkdownDocumentIdentity => {
  if (typeof identity === 'string') {
    if (!identity) {
      throw new MarkdownRuntimeError(
        'protocol',
        'anchor map requires a document identity',
      )
    }
    return Object.freeze({ id: identity, epoch: 0 })
  }
  if (!identity?.id) {
    throw new MarkdownRuntimeError(
      'protocol',
      'anchor map requires a document identity',
    )
  }
  if (!Number.isInteger(identity.epoch)) {
    throw new MarkdownRuntimeError(
      'protocol',
      'anchor map requires a document epoch',
    )
  }
  return Object.freeze({ id: identity.id, epoch: identity.epoch })
}

const identityKeyOf = (
  identity: string | MarkdownDocumentIdentity,
  documentIdentity: MarkdownDocumentIdentity,
) => (typeof identity === 'string' ? identity : documentIdentity.id)

const assertIntegerInRange = (value: number, label: string, max: number) => {
  if (!Number.isInteger(value) || value < 0 || value > max) {
    throw new MarkdownRuntimeError(
      'protocol',
      `${label} ${String(value)} is outside the map`,
    )
  }
}

const asRange = (range: MarkdownAnchorSyntaxRange): MarkdownSourceRange => {
  if ('start' in range) {
    return { start: range.start, end: range.end }
  }
  return { start: range[0], end: range[1] }
}

const rangeLength = (node: MarkdownAnchorSyntaxNode) => node.end - node.start

const isSmallerNode = (
  candidate: MarkdownAnchorSyntaxNode,
  current: MarkdownAnchorSyntaxNode,
): boolean => {
  const spanDiff =
    candidate.end - candidate.start - (current.end - current.start)
  if (spanDiff !== 0) return spanDiff < 0
  if (candidate.start !== current.start) return candidate.start < current.start
  return candidate.id.localeCompare(current.id) < 0
}

const freezePoint = (point: MarkdownVisualPoint): MarkdownVisualPoint => {
  const out: Record<string, unknown> = {
    kind: point.kind,
    anchorId: point.anchorId,
    sourceOffset: point.sourceOffset,
  }
  if (point.side !== undefined) out.side = point.side
  if (point.point !== undefined) out.point = point.point
  if (point.localOffset !== undefined) out.localOffset = point.localOffset
  if (point.hidden !== undefined) out.hidden = point.hidden
  if (point.parentId !== undefined) out.parentId = point.parentId
  if (point.virtual !== undefined) out.virtual = point.virtual
  return Object.freeze(out as unknown as MarkdownVisualPoint)
}

interface ElementarySweepTable {
  readonly pts: Int32Array
  readonly nodeByRank: readonly MarkdownAnchorSyntaxNode[]
  readonly ptBestCovering: Int32Array
  readonly ptBestAtomic: Int32Array
  readonly ptBestAtStart: Int32Array
  readonly ptBestAtEnd: Int32Array
  readonly segBestCovering: Int32Array
  readonly segBestAtomic: Int32Array
}

const heapPush = (heap: Int32Array, size: number, val: number): number => {
  let idx = size
  heap[idx] = val
  while (idx > 0) {
    const parent = (idx - 1) >>> 1
    const pVal = heap[parent]!
    if (pVal <= val) break
    heap[idx] = pVal
    idx = parent
  }
  heap[idx] = val
  return size + 1
}

const heapPop = (heap: Int32Array, size: number): number => {
  const nextSize = size - 1
  if (nextSize <= 0) return 0
  const val = heap[nextSize]!
  let idx = 0
  const half = nextSize >>> 1
  while (idx < half) {
    let child = (idx << 1) + 1
    let cVal = heap[child]!
    const right = child + 1
    if (right < nextSize && heap[right]! < cVal) {
      child = right
      cVal = heap[right]!
    }
    if (val <= cVal) break
    heap[idx] = cVal
    idx = child
  }
  heap[idx] = val
  return nextSize
}

const buildElementarySweepTable = (
  syntax: readonly MarkdownAnchorSyntaxNode[],
): ElementarySweepTable => {
  const n = syntax.length
  const nodeByRank = [...syntax].sort((a, b) => {
    const spanDiff = a.end - a.start - (b.end - b.start)
    if (spanDiff !== 0) return spanDiff
    if (a.start !== b.start) return a.start - b.start
    return a.id.localeCompare(b.id)
  })

  // Collect & sort unique endpoints into pts: Int32Array
  const rawPts = new Int32Array(n * 2)
  for (let r = 0; r < n; r += 1) {
    const node = nodeByRank[r]!
    rawPts[r * 2] = node.start
    rawPts[r * 2 + 1] = node.end
  }
  rawPts.sort()
  let m = 0
  for (let i = 0; i < rawPts.length; i += 1) {
    if (i === 0 || rawPts[i] !== rawPts[i - 1]) {
      rawPts[m++] = rawPts[i]!
    }
  }
  const pts = rawPts.subarray(0, m)

  // Sort start and end events by endpoint value (using rank order as tie-breaker).
  // Pack (pos * stride + rank) into Float64Array (53-bit exact int) for native C++
  // comparator-free TypedArray.prototype.sort() when n <= 2^20.
  const startOrder = new Int32Array(n)
  const endOrder = new Int32Array(n)
  if (n <= 1048576) {
    const stride = 1048576
    const startKeys = new Float64Array(n)
    const endKeys = new Float64Array(n)
    for (let r = 0; r < n; r += 1) {
      const node = nodeByRank[r]!
      startKeys[r] = node.start * stride + r
      endKeys[r] = node.end * stride + r
    }
    startKeys.sort()
    endKeys.sort()
    for (let i = 0; i < n; i += 1) {
      startOrder[i] = startKeys[i]! % stride
      endOrder[i] = endKeys[i]! % stride
    }
  } else {
    for (let r = 0; r < n; r += 1) {
      startOrder[r] = r
      endOrder[r] = r
    }
    startOrder.sort((a, b) => nodeByRank[a]!.start - nodeByRank[b]!.start || a - b)
    endOrder.sort((a, b) => nodeByRank[a]!.end - nodeByRank[b]!.end || a - b)
  }

  const ptBestCovering = new Int32Array(m).fill(-1)
  const ptBestAtomic = new Int32Array(m).fill(-1)
  const ptBestAtStart = new Int32Array(m).fill(-1)
  const ptBestAtEnd = new Int32Array(m).fill(-1)
  const segBestCovering = new Int32Array(m).fill(-1)
  const segBestAtomic = new Int32Array(m).fill(-1)

  const active = new Uint8Array(n)
  const coverHeap = new Int32Array(n)
  let coverSize = 0
  const atomicHeap = new Int32Array(n)
  let atomicSize = 0

  let sCursor = 0
  let eCursor = 0

  for (let k = 0; k < m; k += 1) {
    const e = pts[k]!
    while (sCursor < n && nodeByRank[startOrder[sCursor]!]!.start === e) {
      const r = startOrder[sCursor++]!
      if (ptBestAtStart[k] === -1) ptBestAtStart[k] = r
      active[r] = 1
      coverSize = heapPush(coverHeap, coverSize, r)
      const node = nodeByRank[r]!
      if (node.atomic && node.end > node.start) {
        atomicSize = heapPush(atomicHeap, atomicSize, r)
      }
    }

    while (coverSize > 0 && active[coverHeap[0]!] === 0) {
      coverSize = heapPop(coverHeap, coverSize)
    }
    if (coverSize > 0) ptBestCovering[k] = coverHeap[0]!

    while (eCursor < n && nodeByRank[endOrder[eCursor]!]!.end === e) {
      const r = endOrder[eCursor++]!
      if (ptBestAtEnd[k] === -1) ptBestAtEnd[k] = r
      active[r] = 0
    }

    while (coverSize > 0 && active[coverHeap[0]!] === 0) {
      coverSize = heapPop(coverHeap, coverSize)
    }
    while (atomicSize > 0 && active[atomicHeap[0]!] === 0) {
      atomicSize = heapPop(atomicHeap, atomicSize)
    }
    if (atomicSize > 0) {
      ptBestAtomic[k] = atomicHeap[0]!
      segBestAtomic[k] = atomicHeap[0]!
    }
    if (coverSize > 0) {
      segBestCovering[k] = coverHeap[0]!
    }
  }

  return {
    pts,
    nodeByRank,
    ptBestCovering,
    ptBestAtomic,
    ptBestAtStart,
    ptBestAtEnd,
    segBestCovering,
    segBestAtomic,
  }
}

interface CenteredIntervalNode<T> {
  readonly center: number
  readonly byStart: readonly T[]
  readonly byEnd: readonly T[]
  readonly left: CenteredIntervalNode<T> | null
  readonly right: CenteredIntervalNode<T> | null
}

const buildCenteredIntervalNode = <T>(
  byStartAll: readonly T[],
  getStart: (item: T) => number,
  getEnd: (item: T) => number,
): CenteredIntervalNode<T> | null => {
  const len = byStartAll.length
  if (len === 0) return null
  if (len <= 16) {
    const byEnd = [...byStartAll].sort((a, b) => getEnd(b) - getEnd(a))
    const mid = byStartAll[len >>> 1]!
    return {
      center: (getStart(mid) + getEnd(mid)) >>> 1,
      byStart: byStartAll,
      byEnd,
      left: null,
      right: null,
    }
  }
  const midItem = byStartAll[len >>> 1]!
  const center = getStart(midItem)
  const leftItems: T[] = []
  const rightItems: T[] = []
  const crossing: T[] = []
  for (let i = 0; i < len; i += 1) {
    const item = byStartAll[i]!
    const s = getStart(item)
    const e = getEnd(item)
    if (e < center) leftItems.push(item)
    else if (s > center) rightItems.push(item)
    else crossing.push(item)
  }
  const byEnd = [...crossing].sort((a, b) => getEnd(b) - getEnd(a))
  return {
    center,
    byStart: crossing,
    byEnd,
    left: leftItems.length > 0 ? buildCenteredIntervalNode(leftItems, getStart, getEnd) : null,
    right: rightItems.length > 0 ? buildCenteredIntervalNode(rightItems, getStart, getEnd) : null,
  }
}

const buildCenteredIntervalTree = <T>(
  items: readonly T[],
  getStart: (item: T) => number,
  getEnd: (item: T) => number,
): CenteredIntervalNode<T> | null => {
  if (items.length === 0) return null
  const byStartAll = [...items].sort((a, b) => getStart(a) - getStart(b))
  return buildCenteredIntervalNode(byStartAll, getStart, getEnd)
}

const queryCenteredPoint = <T>(
  root: CenteredIntervalNode<T> | null,
  point: number,
  getStart: (item: T) => number,
  getEnd: (item: T) => number,
  visit: (item: T) => void,
) => {
  let node = root
  while (node !== null) {
    if (point < node.center) {
      const arr = node.byStart
      for (let i = 0; i < arr.length; i += 1) {
        const item = arr[i]!
        if (getStart(item) > point) break
        if (getEnd(item) >= point) visit(item)
      }
      node = node.left
    } else if (point > node.center) {
      const arr = node.byEnd
      for (let i = 0; i < arr.length; i += 1) {
        const item = arr[i]!
        if (getEnd(item) < point) break
        if (getStart(item) <= point) visit(item)
      }
      node = node.right
    } else {
      const arr = node.byStart
      for (let i = 0; i < arr.length; i += 1) {
        const item = arr[i]!
        if (getStart(item) <= point && getEnd(item) >= point) visit(item)
      }
      break
    }
  }
}

const queryCenteredRange = <T>(
  root: CenteredIntervalNode<T> | null,
  start: number,
  end: number,
  closed: boolean,
  getStart: (item: T) => number,
  getEnd: (item: T) => number,
  visit: (item: T) => void,
) => {
  if (root === null) return
  const stack: CenteredIntervalNode<T>[] = [root]
  while (stack.length > 0) {
    const node = stack.pop()!
    if (closed) {
      if (end < node.center) {
        const arr = node.byStart
        for (let i = 0; i < arr.length; i += 1) {
          const item = arr[i]!
          if (getStart(item) > end) break
          if (getEnd(item) >= start) visit(item)
        }
        if (node.left) stack.push(node.left)
      } else if (start > node.center) {
        const arr = node.byEnd
        for (let i = 0; i < arr.length; i += 1) {
          const item = arr[i]!
          if (getEnd(item) < start) break
          if (getStart(item) <= end) visit(item)
        }
        if (node.right) stack.push(node.right)
      } else {
        const arr = node.byStart
        for (let i = 0; i < arr.length; i += 1) {
          const item = arr[i]!
          if (getStart(item) <= end && getEnd(item) >= start) visit(item)
        }
        if (node.left) stack.push(node.left)
        if (node.right) stack.push(node.right)
      }
    } else {
      if (end <= node.center) {
        const arr = node.byStart
        for (let i = 0; i < arr.length; i += 1) {
          const item = arr[i]!
          if (getStart(item) >= end) break
          if (getEnd(item) > start) visit(item)
        }
        if (node.left) stack.push(node.left)
      } else if (start >= node.center) {
        const arr = node.byEnd
        for (let i = 0; i < arr.length; i += 1) {
          const item = arr[i]!
          if (getEnd(item) <= start) break
          if (getStart(item) < end) visit(item)
        }
        if (node.right) stack.push(node.right)
      } else {
        const arr = node.byStart
        for (let i = 0; i < arr.length; i += 1) {
          const item = arr[i]!
          if (getStart(item) < end && getEnd(item) > start) visit(item)
        }
        if (node.left) stack.push(node.left)
        if (node.right) stack.push(node.right)
      }
    }
  }
}

export const createMarkdownAnchorMap = (
  input: MarkdownAnchorMapInput,
): MarkdownAnchorMap => {
  if (!input || typeof input.source !== 'string') {
    throw new MarkdownRuntimeError(
      'protocol',
      'anchor map requires a source string',
    )
  }

  const documentIdentity = documentIdentityOf(input.identity)
  const identity = identityKeyOf(input.identity, documentIdentity)
  const coordinates = createMarkdownSourceCoordinateMap(input.source)
  const source = coordinates.rawSource
  const documentAnchorId = `doc:${documentIdentity.id}:${documentIdentity.epoch}`
  const projection =
    input.projection ??
    stabilizeMarkdownEditorProjection(
      createMarkdownEditorProjection(source),
      documentIdentity,
    )

  if (
    projection.documentIdentity.id !== documentIdentity.id ||
    projection.documentIdentity.epoch !== documentIdentity.epoch
  ) {
    throw new MarkdownRuntimeError(
      'protocol',
      'anchor projection identity does not match the map',
    )
  }
  if (projection.normalizedSource !== coordinates.normalizedSource) {
    throw new MarkdownRuntimeError(
      'protocol',
      'anchor projection source does not match the map',
    )
  }

  const projectionNodes = projection.nodes
  const byId = new Map<string, MarkdownAnchorSyntaxNode>()
  let syntax: MarkdownAnchorSyntaxNode[]

  if (input.syntax === undefined) {
    // Direct fast path: derive syntax directly from projection nodes without
    // allocating intermediate syntaxFromProjection wrappers, projectionById Map,
    // or running the parentId verification loop.
    const nodeCount = projectionNodes.length
    const sourceLen = source.length
    syntax = new Array(nodeCount)
    for (let i = 0; i < nodeCount; i += 1) {
      const pNode = projectionNodes[i]!
      const id = pNode.id
      if (!id) {
        throw new MarkdownRuntimeError('protocol', 'anchor syntax requires an id')
      }
      if (byId.has(id)) {
        throw new MarkdownRuntimeError(
          'protocol',
          `duplicate anchor syntax id: ${id}`,
        )
      }
      const start = pNode.rawRange.start
      const end = pNode.rawRange.end
      if (
        !Number.isInteger(start) ||
        start < 0 ||
        start > sourceLen
      ) {
        assertIntegerInRange(start, 'syntax start', sourceLen)
      }
      if (
        !Number.isInteger(end) ||
        end < 0 ||
        end > sourceLen
      ) {
        assertIntegerInRange(end, 'syntax end', sourceLen)
      }
      if (end < start) {
        throw new MarkdownRuntimeError(
          'protocol',
          `syntax range ${id} is inverted`,
        )
      }
      const node: MarkdownAnchorSyntaxNode = Object.freeze({
        id,
        projectionId: id,
        start,
        end,
        hidden: false,
        atomic: pNode.presentation === 'live-atomic',
        virtual: false,
      })
      syntax[i] = node
      byId.set(id, node)
    }
  } else {
    const syntaxInput = input.syntax
    const projectionById = new Map<string, (typeof projectionNodes)[number]>()
    for (let i = 0; i < projectionNodes.length; i += 1) {
      const node = projectionNodes[i]!
      projectionById.set(node.id, node)
    }

    // Lazy static centered interval tree for entries that omit entry.projectionId
    let projTree: CenteredIntervalNode<(typeof projectionNodes)[number]> | null | undefined
    const findContainingProjection = (start: number, end: number) => {
      if (projTree === undefined) {
        projTree = buildCenteredIntervalTree(
          projectionNodes,
          (n) => n.rawRange.start,
          (n) => n.rawRange.end,
        )
      }
      let best: (typeof projectionNodes)[number] | undefined
      let bestSpan = Number.POSITIVE_INFINITY
      queryCenteredPoint(
        projTree,
        start,
        (n) => n.rawRange.start,
        (n) => n.rawRange.end,
        (candidate) => {
          if (candidate.rawRange.end < end) return
          const span = candidate.rawRange.end - candidate.rawRange.start
          if (
            !best ||
            span < bestSpan ||
            (span === bestSpan && candidate.id.localeCompare(best.id) < 0)
          ) {
            best = candidate
            bestSpan = span
          }
        },
      )
      return best
    }

    syntax = new Array(syntaxInput.length)
    let hasAnyParent = false
    for (let i = 0; i < syntaxInput.length; i += 1) {
      const entry = syntaxInput[i]!
      if (!entry.id) {
        throw new MarkdownRuntimeError('protocol', 'anchor syntax requires an id')
      }
      if (byId.has(entry.id)) {
        throw new MarkdownRuntimeError(
          'protocol',
          `duplicate anchor syntax id: ${entry.id}`,
        )
      }
      const range = asRange(entry.range)
      assertIntegerInRange(range.start, 'syntax start', source.length)
      assertIntegerInRange(range.end, 'syntax end', source.length)
      if (range.end < range.start) {
        throw new MarkdownRuntimeError(
          'protocol',
          `syntax range ${entry.id} is inverted`,
        )
      }
      const projectionNode = entry.projectionId
        ? projectionById.get(entry.projectionId)
        : findContainingProjection(range.start, range.end)
      if (!projectionNode) {
        throw new MarkdownRuntimeError(
          'protocol',
          `anchor syntax ${entry.id} is not bound to the projection`,
        )
      }
      if (
        projectionNode.rawRange.start > range.start ||
        projectionNode.rawRange.end < range.end
      ) {
        throw new MarkdownRuntimeError(
          'protocol',
          `anchor syntax ${entry.id} escapes projection ${projectionNode.id}`,
        )
      }
      const hasParent = entry.parentId !== undefined
      if (hasParent) hasAnyParent = true
      const node: MarkdownAnchorSyntaxNode = hasParent
        ? Object.freeze({
            id: entry.id,
            projectionId: projectionNode.id,
            start: range.start,
            end: range.end,
            hidden: entry.hidden === true,
            atomic: entry.atomic === true,
            virtual: entry.virtual === true,
            parentId: entry.parentId,
          })
        : Object.freeze({
            id: entry.id,
            projectionId: projectionNode.id,
            start: range.start,
            end: range.end,
            hidden: entry.hidden === true,
            atomic: entry.atomic === true,
            virtual: entry.virtual === true,
          })
      syntax[i] = node
      byId.set(node.id, node)
    }

    if (hasAnyParent) {
      for (let i = 0; i < syntax.length; i += 1) {
        const node = syntax[i]!
        if (node.parentId === undefined) continue
        const parent = byId.get(node.parentId)
        if (!parent) {
          throw new MarkdownRuntimeError(
            'protocol',
            `syntax parent ${node.parentId} is missing`,
          )
        }
        if (parent.projectionId !== node.projectionId) {
          throw new MarkdownRuntimeError(
            'protocol',
            `anchor syntax ${node.id} crosses projection identity`,
          )
        }
      }
    }
  }

  // Static centered interval tree guarantees O(log N + K) stabbing & range overlap
  // even when wide enclosing nodes span the entire document!
  const getSyntaxStart = (n: MarkdownAnchorSyntaxNode) => n.start
  const getSyntaxEnd = (n: MarkdownAnchorSyntaxNode) => n.end
  let syntaxTree: CenteredIntervalNode<MarkdownAnchorSyntaxNode> | null | undefined
  let syntaxOrderMap: Map<MarkdownAnchorSyntaxNode, number> | null = null
  const ensureSyntaxTree = () => {
    if (syntaxTree === undefined) {
      syntaxTree = buildCenteredIntervalTree(syntax, getSyntaxStart, getSyntaxEnd)
    }
    return syntaxTree
  }

  // Lazy boundary lookup maps (only built if traverseHiddenMarker / nodeAtBoundary is used)
  let startBestAll: Map<number, MarkdownAnchorSyntaxNode> | null = null
  let startBestVisible: Map<number, MarkdownAnchorSyntaxNode> | null = null
  let endBestAll: Map<number, MarkdownAnchorSyntaxNode> | null = null
  let endBestVisible: Map<number, MarkdownAnchorSyntaxNode> | null = null

  const ensureBoundaryMaps = () => {
    if (startBestAll !== null) return
    startBestAll = new Map()
    startBestVisible = new Map()
    endBestAll = new Map()
    endBestVisible = new Map()
    for (let i = 0; i < syntax.length; i += 1) {
      const node = syntax[i]!
      const prevSA = startBestAll.get(node.start)
      if (!prevSA || isSmallerNode(node, prevSA)) startBestAll.set(node.start, node)
      const prevEA = endBestAll.get(node.end)
      if (!prevEA || isSmallerNode(node, prevEA)) endBestAll.set(node.end, node)
      if (!node.hidden) {
        const prevSV = startBestVisible.get(node.start)
        if (!prevSV || isSmallerNode(node, prevSV)) startBestVisible.set(node.start, node)
        const prevEV = endBestVisible.get(node.end)
        if (!prevEV || isSmallerNode(node, prevEV)) endBestVisible.set(node.end, node)
      }
    }
  }

  const requireNode = (anchorId: string) => {
    const node = byId.get(anchorId)
    if (!node) {
      throw new MarkdownRuntimeError(
        'protocol',
        `unknown visual anchor: ${anchorId}`,
      )
    }
    return node
  }

  let syntaxSweep: ElementarySweepTable | null = null
  const ensureSyntaxSweep = () => {
    if (syntaxSweep === null) {
      syntaxSweep = buildElementarySweepTable(syntax)
    }
    return syntaxSweep
  }

  const locate = (
    offset: number,
    affinity: MarkdownAnchorAffinity,
  ): MarkdownVisualPoint => {
    assertIntegerInRange(offset, 'source offset', source.length)

    let bestAtomic: MarkdownAnchorSyntaxNode | undefined
    let bestAtStart: MarkdownAnchorSyntaxNode | undefined
    let bestAtEnd: MarkdownAnchorSyntaxNode | undefined
    let bestCovering: MarkdownAnchorSyntaxNode | undefined

    if (syntax.length <= 16) {
      for (let i = 0; i < syntax.length; i += 1) {
        const node = syntax[i]!
        if (node.start <= offset && node.end >= offset) {
          if (node.atomic && offset < node.end) {
            if (!bestAtomic || isSmallerNode(node, bestAtomic)) bestAtomic = node
          }
          if (!bestCovering || isSmallerNode(node, bestCovering)) bestCovering = node
          if (node.start === offset) {
            if (!bestAtStart || isSmallerNode(node, bestAtStart)) bestAtStart = node
          }
          if (node.end === offset) {
            if (!bestAtEnd || isSmallerNode(node, bestAtEnd)) bestAtEnd = node
          }
        }
      }
    } else {
      const table = ensureSyntaxSweep()
      const pts = table.pts
      const m = pts.length
      if (m > 0 && offset >= pts[0]! && offset <= pts[m - 1]!) {
        let lo = 0
        let hi = m - 1
        while (lo < hi) {
          const mid = (lo + hi + 1) >>> 1
          if (pts[mid]! <= offset) lo = mid
          else hi = mid - 1
        }
        const nodes = table.nodeByRank
        if (pts[lo] === offset) {
          const a = table.ptBestAtomic[lo]!
          if (a >= 0) bestAtomic = nodes[a]
          const c = table.ptBestCovering[lo]!
          if (c >= 0) bestCovering = nodes[c]
          const s = table.ptBestAtStart[lo]!
          if (s >= 0) bestAtStart = nodes[s]
          const e = table.ptBestAtEnd[lo]!
          if (e >= 0) bestAtEnd = nodes[e]
        } else {
          const a = table.segBestAtomic[lo]!
          if (a >= 0) bestAtomic = nodes[a]
          const c = table.segBestCovering[lo]!
          if (c >= 0) bestCovering = nodes[c]
        }
      }
    }

    if (bestAtomic) {
      return freezePoint({
        kind: 'atomic',
        anchorId: bestAtomic.id,
        side: affinity,
        point: affinity,
        localOffset: offset - bestAtomic.start,
        sourceOffset: offset,
        virtual: bestAtomic.virtual,
        hidden: bestAtomic.hidden,
        parentId: bestAtomic.parentId,
      })
    }

    if (bestCovering) {
      const node =
        affinity === 'after' && bestAtStart
          ? bestAtStart
          : affinity === 'before' && bestAtEnd
            ? bestAtEnd
            : bestCovering
      const localOffset = offset - node.start
      const point: MarkdownVisualPointName =
        offset === node.start ? 'start' : offset === node.end ? 'end' : 'caret'
      return freezePoint({
        kind: node.atomic
          ? 'atomic'
          : node.hidden
            ? 'hidden'
            : node.virtual
              ? 'virtual'
              : 'text',
        anchorId: node.id,
        point,
        localOffset,
        sourceOffset: offset,
        hidden: node.hidden,
        virtual: node.virtual,
        parentId: node.parentId,
      })
    }

    return freezePoint({
      kind: 'text',
      anchorId: documentAnchorId,
      point:
        offset === 0 ? 'start' : offset === source.length ? 'end' : 'caret',
      localOffset: offset,
      sourceOffset: offset,
    })
  }

  const resolvePoint = (point: MarkdownVisualPoint) => {
    assertIntegerInRange(
      point.sourceOffset,
      'visual source offset',
      source.length,
    )
    if (point.anchorId === documentAnchorId) {
      if (point.kind !== 'text' || !Number.isInteger(point.localOffset)) {
        throw new MarkdownRuntimeError(
          'protocol',
          'document visual point is not resolvable',
        )
      }
      assertIntegerInRange(
        point.localOffset as number,
        'visual local offset',
        source.length,
      )
      if (point.sourceOffset !== point.localOffset) {
        throw new MarkdownRuntimeError(
          'protocol',
          'document visual point does not match its source offset',
        )
      }
      return point.localOffset as number
    }

    const node = requireNode(point.anchorId)
    const expectedKind: MarkdownVisualKind = node.atomic
      ? 'atomic'
      : node.hidden
        ? 'hidden'
        : node.virtual
          ? 'virtual'
          : 'text'
    if (point.kind !== expectedKind) {
      throw new MarkdownRuntimeError(
        'protocol',
        `visual point kind does not match anchor ${point.anchorId}`,
      )
    }

    let offset: number
    if (Number.isInteger(point.localOffset)) {
      const localOffset = point.localOffset as number
      if (localOffset < 0 || localOffset > rangeLength(node)) {
        throw new MarkdownRuntimeError(
          'protocol',
          'visual local offset is outside the anchor',
        )
      }
      offset = node.start + localOffset
    } else if (point.point === 'start' || point.point === 'before') {
      offset = node.start
    } else if (point.point === 'end' || point.point === 'after') {
      offset = node.end
    } else if (point.point === 'inside-source') {
      offset = node.start
    } else {
      throw new MarkdownRuntimeError(
        'protocol',
        'visual point is not resolvable',
      )
    }
    if (point.sourceOffset !== offset) {
      throw new MarkdownRuntimeError(
        'protocol',
        `visual point does not match anchor ${point.anchorId}`,
      )
    }
    return offset
  }

  const sourceSelectionToVisual = (selection: SourceSelection) => {
    assertIntegerInRange(selection.anchor, 'selection anchor', source.length)
    assertIntegerInRange(selection.focus, 'selection focus', source.length)
    const direction: MarkdownSelectionDirection =
      selection.anchor === selection.focus
        ? 'collapsed'
        : selection.focus > selection.anchor
          ? 'forward'
          : 'backward'
    const anchorAffinity: MarkdownAnchorAffinity =
      direction === 'backward' ? 'after' : 'before'
    const focusAffinity: MarkdownAnchorAffinity =
      direction === 'forward' ? 'after' : 'before'
    return Object.freeze({
      identity,
      documentIdentity,
      direction,
      anchor: locate(selection.anchor, anchorAffinity),
      focus: locate(selection.focus, focusAffinity),
    })
  }

  const visualAnchorToSourceSelection = (visual: MarkdownVisualSelection) => {
    if (
      visual.identity !== identity ||
      visual.documentIdentity.id !== documentIdentity.id ||
      visual.documentIdentity.epoch !== documentIdentity.epoch
    ) {
      throw new MarkdownRuntimeError(
        'protocol',
        'visual selection identity does not match the map',
      )
    }
    const anchor = resolvePoint(visual.anchor)
    const focus = resolvePoint(visual.focus)
    const direction: MarkdownSelectionDirection =
      anchor === focus ? 'collapsed' : focus > anchor ? 'forward' : 'backward'
    if (visual.direction !== direction) {
      throw new MarkdownRuntimeError(
        'protocol',
        'visual selection direction does not match its anchors',
      )
    }
    return Object.freeze({ anchor, focus })
  }

  const sourcePositionToVisual = (position: MarkdownSourcePosition) => {
    if (position.affinity !== 'before' && position.affinity !== 'after') {
      throw new MarkdownRuntimeError(
        'protocol',
        'source position requires affinity',
      )
    }
    return locate(position.offset, position.affinity)
  }

  const visualPointToSource = (query: MarkdownVisualPointQuery) => {
    const node = requireNode(query.anchorId)
    if (query.point === 'end' || query.point === 'after') {
      return Object.freeze({ offset: node.end, end: node.end })
    }
    return Object.freeze({ offset: node.start, end: node.end })
  }

  const reveal = (query: MarkdownRevealQuery) => {
    const node = requireNode(query.anchorId)
    return Object.freeze({
      virtual: node.virtual,
      identity,
      documentIdentity,
      anchorId: node.id,
      range: Object.freeze({ start: node.start, end: node.end }),
    })
  }

  const remapRange = (
    range: MarkdownSourceRange,
    mutation: MarkdownRangeMutation,
  ): MarkdownRemappedRange => {
    assertIntegerInRange(range.start, 'remap start', source.length)
    assertIntegerInRange(range.end, 'remap end', source.length)
    let start = Math.min(range.start, range.end)
    let end = Math.max(range.start, range.end)
    let partial = false

    if (mutation.delete) {
      const deleteStart = mutation.delete[0]
      const deleteEnd = mutation.delete[1]
      assertIntegerInRange(deleteStart, 'delete start', source.length)
      assertIntegerInRange(deleteEnd, 'delete end', source.length)
      if (deleteEnd < deleteStart) {
        throw new MarkdownRuntimeError('protocol', 'delete range is inverted')
      }

      const fullyCovered =
        start >= deleteStart &&
        end <= deleteEnd &&
        (start < end ||
          (start === end && start >= deleteStart && start < deleteEnd))
      if (fullyCovered) {
        return Object.freeze({ status: 'deleted' as const })
      }

      const overlaps = start < deleteEnd && end > deleteStart
      if (overlaps) {
        const nextStart = start < deleteStart ? start : deleteStart
        const nextEnd =
          end > deleteEnd ? end - (deleteEnd - deleteStart) : deleteStart
        return Object.freeze({
          status: 'partial' as const,
          range: Object.freeze({
            start: nextStart,
            end: Math.max(nextStart, nextEnd),
          }),
        })
      }

      if (start >= deleteEnd) {
        const delta = deleteEnd - deleteStart
        start -= delta
        end -= delta
      }
    }

    if (mutation.insert) {
      const at = mutation.insert.at
      const length =
        mutation.insert.length ??
        (typeof mutation.insert.text === 'string'
          ? mutation.insert.text.length
          : 0)
      assertIntegerInRange(at, 'insert at', source.length)
      if (!Number.isInteger(length) || length < 0) {
        throw new MarkdownRuntimeError('protocol', 'insert length is invalid')
      }
      if (at <= start) {
        start += length
        end += length
      } else if (at < end) {
        end += length
        partial = true
      }
    }

    return Object.freeze({
      status: partial ? ('partial' as const) : ('mapped' as const),
      range: Object.freeze({ start, end }),
    })
  }

  const sourceRangeToVisual = (range: MarkdownSourceRange) =>
    sourceSelectionToVisual({ anchor: range.start, focus: range.end })

  const resolveHitOffset = (
    hit: MarkdownPointerHit,
    node: MarkdownAnchorSyntaxNode,
  ) => {
    if (Number.isInteger(hit.localOffset)) {
      const raw = node.start + (hit.localOffset as number)
      assertIntegerInRange(raw, 'pointer local offset', source.length)
      if (raw < node.start || raw > node.end) {
        throw new MarkdownRuntimeError(
          'protocol',
          'pointer local offset is outside the anchor',
        )
      }
      return raw
    }
    if (hit.point === 'end' || hit.point === 'after') return node.end
    if (hit.point === 'caret' && hit.affinity === 'after') return node.end
    return node.start
  }

  const pointerHitToSource = (
    hit: MarkdownPointerHit,
    options?: { readonly platform?: MarkdownPointerPlatform },
  ): MarkdownPointerSourcePosition => {
    const platform = options?.platform ?? 'live'
    if (!MARKDOWN_POINTER_PLATFORMS.includes(platform)) {
      throw new MarkdownRuntimeError(
        'protocol',
        `unknown pointer platform: ${String(platform)}`,
      )
    }
    const node = requireNode(hit.anchorId)
    const raw = resolveHitOffset(hit, node)
    const boundary = coordinates.graphemeBoundaryAt(raw)
    const offset =
      hit.affinity === 'after' && raw > boundary.start && raw < boundary.end
        ? boundary.end
        : raw > boundary.start && raw < boundary.end
          ? boundary.start
          : raw
    return Object.freeze({
      offset,
      end: node.end,
      platform,
      hidden: node.hidden,
      virtual: node.virtual,
      anchorId: node.id,
    })
  }

  const nodeAtBoundary = (
    offset: number,
    side: 'start' | 'end',
    preferVisible: boolean,
  ) => {
    ensureBoundaryMaps()
    if (side === 'start') {
      return (
        (preferVisible ? startBestVisible!.get(offset) : undefined) ??
        startBestAll!.get(offset)
      )
    }
    return (
      (preferVisible ? endBestVisible!.get(offset) : undefined) ??
      endBestAll!.get(offset)
    )
  }

  const traverseHiddenMarker = (
    query: MarkdownHiddenTraversalQuery,
  ): MarkdownHiddenTraversal => {
    const node = requireNode(query.anchorId)
    if (query.direction !== 'forward' && query.direction !== 'backward') {
      throw new MarkdownRuntimeError(
        'protocol',
        'hidden traversal requires a direction',
      )
    }
    if (query.direction === 'forward') {
      const next = nodeAtBoundary(node.end, 'start', true)
      return Object.freeze({
        offset: node.end,
        crossed: node.hidden,
        hidden: node.hidden,
        nextAnchorId: next?.id ?? documentAnchorId,
      })
    }
    const previous = nodeAtBoundary(node.start, 'end', true)
    return Object.freeze({
      offset: node.start,
      crossed: node.hidden,
      hidden: node.hidden,
      nextAnchorId: previous?.id ?? documentAnchorId,
    })
  }

  const sourceRangeToReveal = (
    range: MarkdownSourceRange,
  ): MarkdownSourceReveal => {
    assertIntegerInRange(range.start, 'reveal start', source.length)
    assertIntegerInRange(range.end, 'reveal end', source.length)
    const start = Math.min(range.start, range.end)
    const end = Math.max(range.start, range.end)

    const overlapping: MarkdownAnchorSyntaxNode[] = []
    let bestExact: MarkdownAnchorSyntaxNode | undefined
    let bestOverlap: MarkdownAnchorSyntaxNode | undefined

    const recordHit = (node: MarkdownAnchorSyntaxNode) => {
      overlapping.push(node)
      if (!bestOverlap || isSmallerNode(node, bestOverlap)) bestOverlap = node
      if (node.start === start && node.end === end) {
        if (!bestExact || isSmallerNode(node, bestExact)) bestExact = node
      }
    }

    if (syntax.length <= 16) {
      for (let i = 0; i < syntax.length; i += 1) {
        const node = syntax[i]!
        const matches =
          start === end
            ? node.start <= start && node.end >= end
            : node.start < end && node.end > start
        if (matches) recordHit(node)
      }
    } else {
      queryCenteredRange(
        ensureSyntaxTree(),
        start,
        end,
        start === end,
        getSyntaxStart,
        getSyntaxEnd,
        recordHit,
      )
      if (overlapping.length > 1) {
        if (syntaxOrderMap === null) {
          syntaxOrderMap = new Map()
          for (let i = 0; i < syntax.length; i += 1) {
            syntaxOrderMap.set(syntax[i]!, i)
          }
        }
        const order = syntaxOrderMap
        overlapping.sort((a, b) => order.get(a)! - order.get(b)!)
      }
    }

    const highlights = overlapping.map((node) =>
      Object.freeze({
        anchorId: node.id,
        hidden: node.hidden,
        virtual: node.virtual,
        range: Object.freeze({ start: node.start, end: node.end }),
      }),
    )
    const revealNode = bestExact ?? bestOverlap
    return Object.freeze({
      identity,
      documentIdentity,
      highlights: Object.freeze(highlights),
      reveal: revealNode
        ? reveal({ anchorId: revealNode.id })
        : Object.freeze({
            virtual: false,
            identity,
            documentIdentity,
            anchorId: documentAnchorId,
            range: Object.freeze({ start, end }),
          }),
    })
  }

  return Object.freeze({
    identity,
    documentIdentity,
    source,
    coordinates,
    syntax: Object.freeze(syntax),
    sourceSelectionToVisual,
    visualAnchorToSourceSelection,
    sourcePositionToVisual,
    visualPointToSource,
    reveal,
    remapRange,
    sourceRangeToVisual,
    pointerHitToSource,
    traverseHiddenMarker,
    sourceRangeToReveal,
  })
}
