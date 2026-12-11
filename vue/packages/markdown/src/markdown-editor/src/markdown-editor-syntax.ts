import {
  createMarkdownEditorProjection,
  stabilizeMarkdownEditorProjection,
  type MarkdownDocumentIdentity,
  type MarkdownStableProjection,
  type MarkdownStableSyntaxNode,
} from '@fsusui/wasm/markdown-runtime'

interface CachedStableProjectionEntry {
  readonly source: string
  readonly id: string
  readonly epoch: number
  readonly projection: MarkdownStableProjection
}

const stableProjectionRingCache: CachedStableProjectionEntry[] = []
let stableProjectionRingNext = 0

export const resolveMarkdownEditorProjection = (
  source: string,
  identity: MarkdownDocumentIdentity,
  projection?: MarkdownStableProjection,
): MarkdownStableProjection => {
  if (projection) return projection
  const id = identity.id
  const epoch = identity.epoch
  for (let i = 0; i < stableProjectionRingCache.length; i += 1) {
    const entry = stableProjectionRingCache[i]!
    if (entry.source === source && entry.id === id && entry.epoch === epoch) {
      return entry.projection
    }
  }
  const built = stabilizeMarkdownEditorProjection(
    createMarkdownEditorProjection(source),
    identity,
  )
  const record: CachedStableProjectionEntry = {
    source,
    id,
    epoch,
    projection: built,
  }
  if (stableProjectionRingCache.length < 4) {
    stableProjectionRingCache.push(record)
  } else {
    stableProjectionRingCache[stableProjectionRingNext] = record
  }
  stableProjectionRingNext = (stableProjectionRingNext + 1) & 3
  return built
}

// Cached prefixMaxEnd for O(log N + K) offset queries on sorted node arrays.
// Value is null if a caller passes an unsorted synthetic node array (linear fallback).
const prefixMaxEndCache = new WeakMap<
  readonly MarkdownStableSyntaxNode[],
  Int32Array | null
>()

export const getMarkdownSyntaxPrefixMaxEnd = (
  nodes: readonly MarkdownStableSyntaxNode[],
): Int32Array | null => {
  let cached = prefixMaxEndCache.get(nodes)
  if (cached === undefined) {
    const len = nodes.length
    let sorted = true
    const arr = new Int32Array(len)
    let maxEnd = -1
    let prevStart = -1
    for (let i = 0; i < len; i += 1) {
      const range = nodes[i]!.rawRange
      if (range.start < prevStart) {
        sorted = false
        break
      }
      prevStart = range.start
      if (range.end > maxEnd) maxEnd = range.end
      arr[i] = maxEnd
    }
    cached = sorted ? arr : null
    prefixMaxEndCache.set(nodes, cached)
  }
  return cached
}

/**
 * Visits every syntax node whose rawRange covers `offset` (`start <= offset <= end`).
 * Return `true` from `visitor` to stop early. Runs in O(log N + K) on sorted node arrays.
 */
export const forEachMarkdownSyntaxNodeCoveringOffset = (
  nodes: readonly MarkdownStableSyntaxNode[],
  offset: number,
  visitor: (node: MarkdownStableSyntaxNode) => boolean | void,
): boolean => {
  const len = nodes.length
  if (len === 0) return false
  const prefixMaxEnd = getMarkdownSyntaxPrefixMaxEnd(nodes)
  if (prefixMaxEnd === null) {
    for (let i = 0; i < len; i += 1) {
      const node = nodes[i]!
      if (node.rawRange.start <= offset && offset <= node.rawRange.end) {
        if (visitor(node) === true) return true
      }
    }
    return false
  }

  // Upper bound: first index with rawRange.start > offset
  let lo = 0
  let hi = len
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (nodes[mid]!.rawRange.start <= offset) lo = mid + 1
    else hi = mid
  }

  for (let i = lo - 1; i >= 0; i -= 1) {
    if (prefixMaxEnd[i]! < offset) break
    const node = nodes[i]!
    if (offset <= node.rawRange.end) {
      if (visitor(node) === true) return true
    }
  }
  return false
}

export const findNarrowestMarkdownSyntaxNodeAtOffset = (
  nodes: readonly MarkdownStableSyntaxNode[],
  offset: number,
  matches?: (node: MarkdownStableSyntaxNode) => boolean,
): MarkdownStableSyntaxNode | null => {
  let best: MarkdownStableSyntaxNode | null = null
  let bestSpan = Infinity
  forEachMarkdownSyntaxNodeCoveringOffset(nodes, offset, (node) => {
    if (matches && !matches(node)) return
    const span = node.rawRange.end - node.rawRange.start
    if (
      best === null ||
      span < bestSpan ||
      (span === bestSpan && node.id.localeCompare(best.id) < 0)
    ) {
      best = node
      bestSpan = span
    }
  })
  return best
}

export const findNarrowestMarkdownSyntaxNode = (
  nodes: readonly MarkdownStableSyntaxNode[],
  matches: (node: MarkdownStableSyntaxNode) => boolean,
): MarkdownStableSyntaxNode | null => {
  let best: MarkdownStableSyntaxNode | null = null
  let bestSpan = Infinity
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index]!
    if (!matches(node)) continue
    const span = node.rawRange.end - node.rawRange.start
    if (
      best === null ||
      span < bestSpan ||
      (span === bestSpan && node.id.localeCompare(best.id) < 0)
    ) {
      best = node
      bestSpan = span
    }
  }
  return best
}
