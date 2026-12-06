import {
  createMarkdownProjectionTask,
  planMarkdownProjectionInvalidation,
  type MarkdownDocumentIdentity,
  type MarkdownStableProjection,
  type MarkdownStableSyntaxNode,
} from '@fsusui/wasm/markdown-runtime'
import type {
  MarkdownAnchorMap,
  MarkdownVisualPoint,
} from './markdown-editor-anchor-map'
import {
  matchesMarkdownEditorDocument,
  type MarkdownEditorMode,
} from './markdown-editor-live-contract'
import { createMarkdownLiveAnchorMap } from './markdown-editor-live-selection'
import {
  findNarrowestMarkdownSyntaxNodeAtOffset,
  resolveMarkdownEditorProjection,
} from './markdown-editor-syntax'
import type { MarkdownEditorSelection } from './markdown-editor-transaction'

export const MARKDOWN_LIVE_LAYOUT_TRIGGERS = Object.freeze([
  'marker-reveal',
  'marker-hide',
  'image-load',
  'font-load',
  'mermaid-result',
  'latex-result',
  'shiki-result',
  'attachment-result',
  'embed-result',
  'projection-worker-commit',
  'block-height-change',
  'virtual-mount',
  'virtual-unmount',
  'zoom',
  'dpi',
  'visual-viewport',
  'soft-keyboard',
  'theme',
  'locale',
  'density',
  'mode-switch',
] as const)

export type MarkdownLiveLayoutTrigger =
  (typeof MARKDOWN_LIVE_LAYOUT_TRIGGERS)[number]

export const MARKDOWN_LIVE_LAYOUT_GESTURES = Object.freeze([
  'wheel',
  'trackpad',
  'touch',
  'scrollbar',
  'selection-drag',
] as const)

export type MarkdownLiveLayoutGesture =
  (typeof MARKDOWN_LIVE_LAYOUT_GESTURES)[number]

export const MARKDOWN_LIVE_LAYOUT_BUDGET = Object.freeze({
  maxMountedNodes: 96,
  maxRemountOnInput: 16,
})

export type MarkdownLiveLayoutAction =
  | 'restore'
  | 'yield'
  | 'reject-stale'
  | 'noop'

export type MarkdownLiveLayoutOrigin =
  | 'input'
  | 'document-switch'
  | 'mode-switch'
  | 'feature'
  | 'initial'

export interface MarkdownLiveLayoutAnchor {
  readonly affinity: 'before' | 'after'
  readonly documentIdentity: MarkdownDocumentIdentity
  readonly nodeId: string | null
  readonly range: Readonly<{ end: number; start: number }>
  readonly revision: number
  readonly sourceOffset: number
  readonly visual: MarkdownVisualPoint
}

export interface MarkdownLiveLayoutPlan {
  readonly action: MarkdownLiveLayoutAction
  readonly anchor: MarkdownLiveLayoutAnchor | null
  readonly caret: MarkdownEditorSelection
  readonly reducedMotion: boolean
  readonly rejected?:
    | 'composition-active'
    | 'stale-document'
    | 'user-scroll'
  readonly scrollIntoView: false
  readonly smooth: boolean
  readonly sourceUnchanged: true
  readonly trigger: MarkdownLiveLayoutTrigger
}

export interface MarkdownLiveFeatureCommit {
  readonly accepted: boolean
  readonly reason?:
    | 'aborted'
    | 'stale-document'
    | 'stale-node'
    | 'stale-revision'
  readonly visualUnchanged: boolean
}

export interface MarkdownLiveVirtualWindow {
  readonly budget: {
    readonly maxMountedNodes: number
    readonly maxRemountOnInput: number
    readonly mounted: number
    readonly remounted: number
  }
  readonly fullRemount: boolean
  readonly mountedNodeIds: readonly string[]
  readonly remountedNodeIds: readonly string[]
  readonly retainedNodeIds: readonly string[]
}

export type MarkdownLiveLayoutMutationKind =
  | 'dom-anchor'
  | 'scroll-into-view'
  | 'stale-commit'
  | 'full-mount-input'

const clampOffset = (source: string, offset: number) =>
  Math.max(0, Math.min(source.length, offset))

const caretOf = (selection: MarkdownEditorSelection) =>
  selection.direction === 'backward' ? selection.start : selection.end

export const captureMarkdownLiveLayoutAnchor = (input: {
  readonly anchorMap?: MarkdownAnchorMap
  readonly documentIdentity: MarkdownDocumentIdentity
  readonly projection?: MarkdownStableProjection
  readonly revision: number
  readonly selection: MarkdownEditorSelection
  readonly source: string
}): MarkdownLiveLayoutAnchor => {
  const projection = resolveMarkdownEditorProjection(
    input.source,
    input.documentIdentity,
    input.projection,
  )
  const map =
    input.anchorMap ??
    createMarkdownLiveAnchorMap({
      documentIdentity: input.documentIdentity,
      projection,
      source: input.source,
    })
  const offset = clampOffset(input.source, caretOf(input.selection))
  const affinity =
    input.selection.direction === 'backward' ? 'before' : 'after'
  const visual = map.sourcePositionToVisual({ affinity, offset })
  const node = findNarrowestMarkdownSyntaxNodeAtOffset(projection.nodes, offset)
  return Object.freeze({
    affinity,
    documentIdentity: input.documentIdentity,
    nodeId: node?.id ?? visual.anchorId,
    range: Object.freeze(
      node
        ? { end: node.rawRange.end, start: node.rawRange.start }
        : { end: offset, start: offset },
    ),
    revision: input.revision,
    sourceOffset: offset,
    visual,
  })
}

export const resolveMarkdownLiveLayoutStability = (input: {
  readonly anchorMap?: MarkdownAnchorMap
  readonly composing?: boolean
  readonly currentIdentity?: MarkdownDocumentIdentity
  readonly documentIdentity?: MarkdownDocumentIdentity
  readonly expectedRevision?: number
  readonly gesture?: MarkdownLiveLayoutGesture | null
  readonly previousAnchor?: MarkdownLiveLayoutAnchor | null
  readonly projection?: MarkdownStableProjection
  readonly reducedMotion?: boolean
  readonly revision?: number
  readonly selection: MarkdownEditorSelection
  readonly source: string
  readonly trigger: MarkdownLiveLayoutTrigger
}): MarkdownLiveLayoutPlan => {
  const identity = input.documentIdentity ?? { epoch: 0, id: 'live-layout' }
  const revision = input.revision ?? 0
  const reducedMotion = Boolean(input.reducedMotion)
  const empty = (
    action: MarkdownLiveLayoutAction,
    rejected?: MarkdownLiveLayoutPlan['rejected'],
  ): MarkdownLiveLayoutPlan =>
    Object.freeze({
      action,
      anchor: input.previousAnchor ?? null,
      caret: input.selection,
      reducedMotion,
      rejected,
      scrollIntoView: false,
      smooth: false,
      sourceUnchanged: true,
      trigger: input.trigger,
    })

  if (input.composing) return empty('noop', 'composition-active')
  if (
    (input.expectedRevision !== undefined &&
      input.revision !== undefined &&
      input.expectedRevision !== input.revision) ||
    !matchesMarkdownEditorDocument(input.documentIdentity, input.currentIdentity)
  ) {
    return empty('reject-stale', 'stale-document')
  }
  if (input.gesture) return empty('yield', 'user-scroll')

  const remappedOffset = clampOffset(
    input.source,
    input.previousAnchor?.sourceOffset ?? caretOf(input.selection),
  )
  const nextSelection =
    input.trigger === 'mode-switch' && input.previousAnchor
      ? Object.freeze({
          direction: input.selection.direction ?? 'none',
          end:
            input.selection.start === input.selection.end
              ? remappedOffset
              : input.selection.end,
          start:
            input.selection.start === input.selection.end
              ? remappedOffset
              : input.selection.start,
        })
      : input.selection
  const anchor = captureMarkdownLiveLayoutAnchor({
    anchorMap: input.anchorMap,
    documentIdentity: identity,
    projection: input.projection,
    revision,
    selection: nextSelection,
    source: input.source,
  })
  return Object.freeze({
    action: 'restore',
    anchor: Object.freeze({
      ...anchor,
      sourceOffset: remappedOffset,
    }),
    caret: nextSelection,
    reducedMotion,
    scrollIntoView: false,
    smooth: !reducedMotion,
    sourceUnchanged: true,
    trigger: input.trigger,
  })
}

export const retainMarkdownLiveLayoutAcrossModes = (input: {
  readonly anchorMap?: MarkdownAnchorMap
  readonly documentIdentity: MarkdownDocumentIdentity
  readonly from: MarkdownEditorMode
  readonly projection?: MarkdownStableProjection
  readonly revision: number
  readonly selection: MarkdownEditorSelection
  readonly source: string
  readonly to: MarkdownEditorMode
}) => {
  const projection = resolveMarkdownEditorProjection(
    input.source,
    input.documentIdentity,
    input.projection,
  )
  const anchorMap =
    input.anchorMap ??
    createMarkdownLiveAnchorMap({
      documentIdentity: input.documentIdentity,
      projection,
      source: input.source,
    })
  const first = resolveMarkdownLiveLayoutStability({
    anchorMap,
    documentIdentity: input.documentIdentity,
    projection,
    revision: input.revision,
    selection: input.selection,
    source: input.source,
    trigger: 'mode-switch',
  })
  const second = resolveMarkdownLiveLayoutStability({
    anchorMap,
    documentIdentity: input.documentIdentity,
    previousAnchor: first.anchor,
    projection,
    revision: input.revision,
    selection: input.selection,
    source: input.source,
    trigger: 'mode-switch',
  })
  return Object.freeze({
    drifted:
      first.anchor?.sourceOffset !== second.anchor?.sourceOffset ||
      first.caret.start !== second.caret.start ||
      first.caret.end !== second.caret.end,
    first,
    from: input.from,
    second,
    to: input.to,
  })
}

export const commitMarkdownLiveFeatureResult = (input: {
  readonly aborted?: boolean
  readonly expected: {
    readonly documentIdentity: MarkdownDocumentIdentity
    readonly nodeId: string
    readonly revision: number
  }
  readonly incoming: {
    readonly documentIdentity: MarkdownDocumentIdentity
    readonly nodeId: string
    readonly revision: number
  }
}): MarkdownLiveFeatureCommit => {
  if (input.aborted) {
    return Object.freeze({
      accepted: false,
      reason: 'aborted',
      visualUnchanged: true,
    })
  }
  if (
    !matchesMarkdownEditorDocument(
      input.expected.documentIdentity,
      input.incoming.documentIdentity,
    )
  ) {
    return Object.freeze({
      accepted: false,
      reason: 'stale-document',
      visualUnchanged: true,
    })
  }
  if (input.expected.revision !== input.incoming.revision) {
    return Object.freeze({
      accepted: false,
      reason: 'stale-revision',
      visualUnchanged: true,
    })
  }
  if (input.expected.nodeId !== input.incoming.nodeId) {
    return Object.freeze({
      accepted: false,
      reason: 'stale-node',
      visualUnchanged: true,
    })
  }
  const task = createMarkdownProjectionTask({
    documentIdentity: input.expected.documentIdentity,
    revision: input.expected.revision,
    taskId: `live-feature:${input.expected.nodeId}`,
  })
  const committed = task.commit(
    {
      documentIdentity: input.incoming.documentIdentity,
      revision: input.incoming.revision,
    },
    input.incoming.nodeId,
  )
  if ('reason' in committed) {
    return Object.freeze({
      accepted: false,
      reason:
        committed.reason === 'document-switch'
          ? 'stale-document'
          : committed.reason,
      visualUnchanged: true,
    })
  }
  return Object.freeze({ accepted: true, visualUnchanged: false })
}

const distanceToCaret = (node: MarkdownStableSyntaxNode, caret: number) => {
  if (caret >= node.rawRange.start && caret <= node.rawRange.end) return 0
  if (caret < node.rawRange.start) return node.rawRange.start - caret
  return caret - node.rawRange.end
}

const layoutPrefixMaxEndCache = new WeakMap<
  readonly MarkdownStableSyntaxNode[],
  Uint32Array
>()

const getLayoutPrefixMaxEnd = (
  nodes: readonly MarkdownStableSyntaxNode[],
): Uint32Array => {
  let cached = layoutPrefixMaxEndCache.get(nodes)
  if (!cached) {
    cached = new Uint32Array(nodes.length)
    let maxEnd = 0
    for (let i = 0; i < nodes.length; i += 1) {
      const e = nodes[i]!.rawRange.end
      if (e > maxEnd) maxEnd = e
      cached[i] = maxEnd
    }
    layoutPrefixMaxEndCache.set(nodes, cached)
  }
  return cached
}

// O(log N + K log K) exact top-K closest nodes to caret via binary search + outward two-pointer sweep
const findTopKClosestNodes = (
  nodes: readonly MarkdownStableSyntaxNode[],
  caret: number,
  k: number,
): MarkdownStableSyntaxNode[] => {
  const count = nodes.length
  if (count === 0 || k <= 0) return []
  const prefixMaxEnd = getLayoutPrefixMaxEnd(nodes)

  // Binary search first node with rawRange.start >= caret
  let lo = 0
  let hi = count
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (nodes[mid]!.rawRange.start < caret) lo = mid + 1
    else hi = mid
  }

  let left = lo - 1
  let right = lo
  // Maintain a max-heap of the K smallest distances seen so far to compute exact cutoffDist.
  const heap: number[] = []
  const pushDist = (d: number) => {
    if (heap.length < k) {
      heap.push(d)
      let idx = heap.length - 1
      while (idx > 0) {
        const parent = (idx - 1) >>> 1
        if (heap[parent]! >= heap[idx]!) break
        const tmp = heap[parent]!
        heap[parent] = heap[idx]!
        heap[idx] = tmp
        idx = parent
      }
    } else if (d < heap[0]!) {
      heap[0] = d
      let idx = 0
      const len = heap.length
      while (true) {
        const l = (idx << 1) + 1
        const r = l + 1
        let largest = idx
        if (l < len && heap[l]! > heap[largest]!) largest = l
        if (r < len && heap[r]! > heap[largest]!) largest = r
        if (largest === idx) break
        const tmp = heap[idx]!
        heap[idx] = heap[largest]!
        heap[largest] = tmp
        idx = largest
      }
    }
  }

  const collected: { node: MarkdownStableSyntaxNode; dist: number }[] = []
  const cutoff = () => (heap.length < k ? Number.POSITIVE_INFINITY : heap[0]!)

  while (left >= 0 || right < count) {
    const rightLb =
      right < count ? nodes[right]!.rawRange.start - caret : Number.POSITIVE_INFINITY
    const leftLb =
      left >= 0 ? Math.max(0, caret - prefixMaxEnd[left]!) : Number.POSITIVE_INFINITY
    const limit = cutoff()
    if (rightLb > limit && leftLb > limit) break

    if (leftLb <= rightLb && left >= 0) {
      const node = nodes[left]!
      const dist = distanceToCaret(node, caret)
      if (dist <= limit) {
        collected.push({ node, dist })
        pushDist(dist)
      }
      left -= 1
    } else if (right < count) {
      const node = nodes[right]!
      const dist = distanceToCaret(node, caret)
      if (dist <= limit) {
        collected.push({ node, dist })
        pushDist(dist)
      }
      right += 1
    }
  }

  collected.sort(
    (a, b) => a.dist - b.dist || a.node.id.localeCompare(b.node.id),
  )
  const limit = Math.min(k, collected.length)
  const result = new Array<MarkdownStableSyntaxNode>(limit)
  for (let i = 0; i < limit; i += 1) {
    result[i] = collected[i]!.node
  }
  return result
}

export const resolveMarkdownLiveVirtualWindow = (input: {
  readonly change?: { readonly from: number; readonly insert: string; readonly to: number }
  readonly documentIdentity: MarkdownDocumentIdentity
  readonly invalidatedNodeIds?: readonly string[]
  readonly origin: MarkdownLiveLayoutOrigin
  readonly previousMountedNodeIds?: readonly string[]
  readonly previousProjection?: MarkdownStableProjection
  readonly previousSource?: string
  readonly projection?: MarkdownStableProjection
  readonly revision?: number
  readonly selection: MarkdownEditorSelection
  readonly source: string
}): MarkdownLiveVirtualWindow => {
  const projection = resolveMarkdownEditorProjection(
    input.source,
    input.documentIdentity,
    input.projection,
  )
  const caret = clampOffset(input.source, caretOf(input.selection))
  const invalidated = new Set(input.invalidatedNodeIds ?? [])
  if (
    input.change &&
    input.previousSource !== undefined &&
    input.previousProjection &&
    input.revision !== undefined
  ) {
    const plan = planMarkdownProjectionInvalidation({
      change: input.change,
      identity: input.documentIdentity,
      previous: input.previousProjection,
      previousSource: input.previousSource,
      revision: input.revision,
    })
    for (const id of plan.invalidatedNodeIds) invalidated.add(id)
  }

  const nodeCount = projection.nodes.length
  const previous = new Set(input.previousMountedNodeIds ?? [])
  const remounted: string[] = []
  let retained: string[] = []
  let mounted: string[] = []

  const resolveLiveNode = (id: string) => {
    const res = projection.resolve(id)
    return res.status === 'current' && res.node ? res.node : null
  }

  if (input.origin === 'input') {
    const neighborhoodLimit = Math.min(8, nodeCount)
    const neighborhoodNodes = findTopKClosestNodes(
      projection.nodes,
      caret,
      neighborhoodLimit,
    )
    const neighborhood: string[] = new Array(neighborhoodNodes.length)
    for (let i = 0; i < neighborhoodNodes.length; i += 1) {
      neighborhood[i] = neighborhoodNodes[i]!.id
    }

    const remountSet = new Set<string>()
    for (const id of invalidated) {
      if (remountSet.has(id) || !resolveLiveNode(id)) continue
      remountSet.add(id)
      remounted.push(id)
      if (remounted.length >= MARKDOWN_LIVE_LAYOUT_BUDGET.maxRemountOnInput) break
    }
    if (remounted.length < MARKDOWN_LIVE_LAYOUT_BUDGET.maxRemountOnInput) {
      for (let i = 0; i < neighborhood.length; i += 1) {
        const id = neighborhood[i]!
        if (remountSet.has(id)) continue
        remountSet.add(id)
        remounted.push(id)
        if (remounted.length >= MARKDOWN_LIVE_LAYOUT_BUDGET.maxRemountOnInput)
          break
      }
    }
    for (const id of previous) {
      if (!remountSet.has(id) && resolveLiveNode(id)) retained.push(id)
    }
    mounted = retained.concat(remounted)
    if (mounted.length > MARKDOWN_LIVE_LAYOUT_BUDGET.maxMountedNodes) {
      // Only rank the candidate subset (keep ∪ previous), never all projection.nodes!
      const candidateSet = new Set<string>(neighborhood)
      for (const id of remounted) candidateSet.add(id)
      for (const id of previous) candidateSet.add(id)
      const rankedCandidates: { id: string; dist: number }[] = []
      for (const id of candidateSet) {
        const node = resolveLiveNode(id)
        if (!node) continue
        rankedCandidates.push({ id, dist: distanceToCaret(node, caret) })
      }
      rankedCandidates.sort((a, b) => a.dist - b.dist || a.id.localeCompare(b.id))
      mounted = []
      retained = []
      const cap = Math.min(
        MARKDOWN_LIVE_LAYOUT_BUDGET.maxMountedNodes,
        rankedCandidates.length,
      )
      for (let i = 0; i < cap; i += 1) {
        const id = rankedCandidates[i]!.id
        mounted.push(id)
        if (previous.has(id) && !remountSet.has(id)) retained.push(id)
      }
    }
  } else {
    const mountLimit = Math.min(
      MARKDOWN_LIVE_LAYOUT_BUDGET.maxMountedNodes,
      nodeCount,
    )
    const topNodes = findTopKClosestNodes(projection.nodes, caret, mountLimit)
    for (let i = 0; i < topNodes.length; i += 1) {
      const id = topNodes[i]!.id
      mounted.push(id)
      if (previous.has(id)) retained.push(id)
      else remounted.push(id)
    }
  }

  const fullRemount =
    input.origin === 'input' &&
    projection.nodes.length > MARKDOWN_LIVE_LAYOUT_BUDGET.maxRemountOnInput &&
    remounted.length >= projection.nodes.length

  return Object.freeze({
    budget: Object.freeze({
      maxMountedNodes: MARKDOWN_LIVE_LAYOUT_BUDGET.maxMountedNodes,
      maxRemountOnInput: MARKDOWN_LIVE_LAYOUT_BUDGET.maxRemountOnInput,
      mounted: mounted.length,
      remounted: remounted.length,
    }),
    fullRemount,
    mountedNodeIds: Object.freeze(mounted),
    remountedNodeIds: Object.freeze(remounted),
    retainedNodeIds: Object.freeze(retained),
  })
}

export const evaluateMarkdownLiveLayoutMutations = () => {
  const identity = Object.freeze({ epoch: 1, id: 'layout-doc' })
  const source = Array.from(
    { length: 40 },
    (_, index) => `# H${index}\n\nparagraph ${index} 中文\n`,
  ).join('\n')
  const selection = { direction: 'none' as const, end: 2, start: 2 }
  const authority = resolveMarkdownLiveLayoutStability({
    documentIdentity: identity,
    revision: 1,
    selection,
    source,
    trigger: 'block-height-change',
  })
  const gesture = resolveMarkdownLiveLayoutStability({
    documentIdentity: identity,
    gesture: 'wheel',
    previousAnchor: authority.anchor,
    revision: 1,
    selection,
    source,
    trigger: 'visual-viewport',
  })
  const stale = commitMarkdownLiveFeatureResult({
    expected: { documentIdentity: identity, nodeId: 'syn:keep', revision: 1 },
    incoming: { documentIdentity: identity, nodeId: 'syn:keep', revision: 2 },
  })
  const previous = resolveMarkdownLiveVirtualWindow({
    documentIdentity: identity,
    origin: 'initial',
    selection,
    source,
  })
  const afterInput = resolveMarkdownLiveVirtualWindow({
    change: { from: 2, insert: '!', to: 2 },
    documentIdentity: identity,
    origin: 'input',
    previousMountedNodeIds: previous.mountedNodeIds,
    previousSource: source,
    revision: 1,
    selection: { direction: 'none', end: 3, start: 3 },
    source: `${source.slice(0, 2)}!${source.slice(2)}`,
  })
  const htmlOffset = source.indexOf('paragraph')
  return Object.freeze({
    authority,
    gesture,
    mutations: Object.freeze([
      Object.freeze({
        accepted:
          authority.anchor?.visual.anchorId.startsWith('dom:') ||
          htmlOffset < 0 ||
          typeof (authority.anchor as { percent?: number } | null)?.percent ===
            'number',
        detail: 'scroll anchor must use #325 source range/affinity',
        kind: 'dom-anchor' as const,
      }),
      Object.freeze({
        accepted: authority.scrollIntoView,
        detail: 'height restore must not call unconditional scrollIntoView',
        kind: 'scroll-into-view' as const,
      }),
      Object.freeze({
        accepted: stale.accepted,
        detail: 'stale feature/projection result must not commit',
        kind: 'stale-commit' as const,
      }),
      Object.freeze({
        accepted: afterInput.fullRemount || gesture.action !== 'yield',
        detail: 'ordinary input must not remount the full visual tree',
        kind: 'full-mount-input' as const,
      }),
    ]),
  })
}
