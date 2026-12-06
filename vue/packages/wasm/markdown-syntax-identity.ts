import type {
  MarkdownEditorProjectionResult,
  MarkdownEditorSyntaxNode,
} from './markdown-editor-projection'

export interface MarkdownDocumentIdentity {
  readonly id: string
  readonly epoch: number
}

export interface MarkdownSyntaxIdentityChange {
  readonly from: number
  readonly to: number
  readonly insert: string
}

const isSplitSurrogateBoundary = (value: string, offset: number) => {
  if (offset <= 0 || offset >= value.length) return false
  const previous = value.charCodeAt(offset - 1)
  const next = value.charCodeAt(offset)
  return (
    previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff
  )
}

export const deriveMarkdownEditorChange = (
  previous: string,
  next: string,
): MarkdownSyntaxIdentityChange | undefined => {
  if (previous === next) return undefined

  let prefix = 0
  const prefixLimit = Math.min(previous.length, next.length)
  // Fast block-stride scan lets the JS engine use vectorized memcmp on long common prefixes.
  const BLOCK = 4096
  while (
    prefix + BLOCK <= prefixLimit &&
    previous.slice(prefix, prefix + BLOCK) === next.slice(prefix, prefix + BLOCK)
  ) {
    prefix += BLOCK
  }
  while (
    prefix < prefixLimit &&
    previous.charCodeAt(prefix) === next.charCodeAt(prefix)
  ) {
    prefix += 1
  }
  if (
    isSplitSurrogateBoundary(previous, prefix) ||
    isSplitSurrogateBoundary(next, prefix)
  ) {
    prefix -= 1
  }

  let previousSuffix = previous.length
  let nextSuffix = next.length
  while (
    previousSuffix - BLOCK >= prefix &&
    nextSuffix - BLOCK >= prefix &&
    previous.slice(previousSuffix - BLOCK, previousSuffix) ===
      next.slice(nextSuffix - BLOCK, nextSuffix)
  ) {
    previousSuffix -= BLOCK
    nextSuffix -= BLOCK
  }
  while (
    previousSuffix > prefix &&
    nextSuffix > prefix &&
    previous.charCodeAt(previousSuffix - 1) ===
      next.charCodeAt(nextSuffix - 1)
  ) {
    previousSuffix -= 1
    nextSuffix -= 1
  }
  if (
    isSplitSurrogateBoundary(previous, previousSuffix) ||
    isSplitSurrogateBoundary(next, nextSuffix)
  ) {
    previousSuffix += 1
    nextSuffix += 1
  }

  return Object.freeze({
    from: prefix,
    insert: next.slice(prefix, nextSuffix),
    to: previousSuffix,
  })
}

export interface MarkdownSyntaxIdentityState {
  readonly nextOrdinalByKind: Readonly<Record<string, number>>
}

export type MarkdownSyntaxIdentityStatus = 'current' | 'deleted' | 'invalid'

export interface MarkdownStableSyntaxNode extends MarkdownEditorSyntaxNode {
  readonly id: string
}

export interface MarkdownStableProjection {
  readonly documentIdentity: MarkdownDocumentIdentity
  readonly identityState: MarkdownSyntaxIdentityState
  readonly normalizedSource: string
  readonly nodes: readonly MarkdownStableSyntaxNode[]
  resolve(id: string): {
    readonly status: MarkdownSyntaxIdentityStatus
    readonly node?: MarkdownStableSyntaxNode
  }
}

export const createMarkdownSyntaxIdentityResolver = (
  documentIdentity: MarkdownDocumentIdentity,
  nodes: readonly MarkdownStableSyntaxNode[],
): MarkdownStableProjection['resolve'] => {
  const byId = new Map<string, MarkdownStableSyntaxNode>()
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!
    byId.set(node.id, node)
  }
  const expectedPrefix = `syn:${documentIdentity.id}:`
  const expectedPrefixLen = expectedPrefix.length
  return (id: string) => {
    const hit = byId.get(id)
    if (hit !== undefined) {
      return { status: 'current' as const, node: hit }
    }
    if (!id.startsWith(expectedPrefix)) {
      return { status: 'invalid' as const }
    }
    const lastColon = id.lastIndexOf(':')
    if (lastColon <= expectedPrefixLen) return { status: 'invalid' as const }
    const secondLastColon = id.lastIndexOf(':', lastColon - 1)
    if (secondLastColon <= expectedPrefixLen) return { status: 'invalid' as const }
    // Verify opaque documentId match: id.slice(4, thirdLastColon) === documentIdentity.id
    // Since id starts with `syn:${documentIdentity.id}:`, the third-last colon must sit at expectedPrefixLen - 1.
    const thirdLastColon = id.lastIndexOf(':', secondLastColon - 1)
    if (thirdLastColon !== expectedPrefixLen - 1) {
      return { status: 'invalid' as const }
    }
    const epochStr = id.slice(expectedPrefixLen, secondLastColon)
    if (Number(epochStr) !== documentIdentity.epoch) {
      return { status: 'deleted' as const }
    }
    return { status: 'deleted' as const }
  }
}

const identityFor = (
  documentIdentity: MarkdownDocumentIdentity,
  kind: string,
  ordinal: number,
) => `syn:${documentIdentity.id}:${documentIdentity.epoch}:${kind}:${ordinal}`

const sameDocument = (
  left: MarkdownDocumentIdentity,
  right: MarkdownDocumentIdentity,
) => left.id === right.id && left.epoch === right.epoch

const TRUSTED_STABLE_PROJECTIONS = new WeakSet<MarkdownStableProjection>()

const identityStateFrom = (
  previous: MarkdownStableProjection | undefined,
): Map<string, number> => {
  const nextOrdinalByKind = new Map<string, number>()
  const existing = previous?.identityState?.nextOrdinalByKind
  if (existing) {
    for (const [kind, ordinal] of Object.entries(existing)) {
      if (Number.isInteger(ordinal) && ordinal >= 0) {
        nextOrdinalByKind.set(kind, ordinal)
      }
    }
    if (previous && TRUSTED_STABLE_PROJECTIONS.has(previous)) {
      return nextOrdinalByKind
    }
  }
  const prevNodes = previous?.nodes
  if (prevNodes) {
    for (let i = 0; i < prevNodes.length; i += 1) {
      const id = prevNodes[i]!.id
      const lastColon = id.lastIndexOf(':')
      if (lastColon <= 0) continue
      const secondLastColon = id.lastIndexOf(':', lastColon - 1)
      if (secondLastColon < 0) continue
      const kind = id.slice(secondLastColon + 1, lastColon)
      const ordinal = Number(id.slice(lastColon + 1))
      if (!kind || !Number.isInteger(ordinal) || ordinal < 0) continue
      const cur = nextOrdinalByKind.get(kind) ?? 0
      if (ordinal + 1 > cur) nextOrdinalByKind.set(kind, ordinal + 1)
    }
  }
  return nextOrdinalByKind
}

const freezeIdentityState = (
  nextOrdinalByKind: ReadonlyMap<string, number>,
): MarkdownSyntaxIdentityState =>
  Object.freeze({
    nextOrdinalByKind: Object.freeze(Object.fromEntries(nextOrdinalByKind)),
  })

const sliceOf = (source: string, node: MarkdownEditorSyntaxNode) =>
  source.slice(node.normalizedRange.start, node.normalizedRange.end)

const alignEqualSequences = (
  previous: readonly string[],
  next: readonly string[],
): Array<number | undefined> => {
  const previousCount = previous.length
  const nextCount = next.length
  const nextToPrevious: Array<number | undefined> = new Array(nextCount).fill(
    undefined,
  )
  if (previousCount === 0 || nextCount === 0) return nextToPrevious

  // Trim identical prefix & suffix in O(N)
  let prefix = 0
  const minLen = Math.min(previousCount, nextCount)
  while (prefix < minLen && previous[prefix] === next[prefix]) {
    nextToPrevious[prefix] = prefix
    prefix += 1
  }
  let prevEnd = previousCount
  let nextEnd = nextCount
  while (
    prevEnd > prefix &&
    nextEnd > prefix &&
    previous[prevEnd - 1] === next[nextEnd - 1]
  ) {
    prevEnd -= 1
    nextEnd -= 1
    nextToPrevious[nextEnd] = prevEnd
  }

  const m = prevEnd - prefix
  const n = nextEnd - prefix
  if (m === 0 || n === 0) return nextToPrevious

  // Fast interning to dense Int32Array IDs makes all Myers/DP comparisons single integer ops
  const strToId = new Map<string, number>()
  let nextStrId = 1
  const prevIds = new Int32Array(m)
  for (let i = 0; i < m; i += 1) {
    const s = previous[prefix + i]!
    let id = strToId.get(s)
    if (id === undefined) {
      id = nextStrId++
      strToId.set(s, id)
    }
    prevIds[i] = id
  }
  const nextIds = new Int32Array(n)
  for (let j = 0; j < n; j += 1) {
    const s = next[prefix + j]!
    let id = strToId.get(s)
    if (id === undefined) {
      id = nextStrId++
      strToId.set(s, id)
    }
    nextIds[j] = id
  }

  // Try Myers O((M+N)D) FIRST for small edit distances so small edits finish in O(M+N)!
  const smallDpAllowed = m * n <= 65_536
  const myersBudget = Math.min(m + n, smallDpAllowed ? 32 : 512)
  const offset = myersBudget
  const v = new Int32Array(myersBudget * 2 + 1)
  const trace: Int32Array[] = []
  let foundD = -1

  outer: for (let d = 0; d <= myersBudget; d += 1) {
    const snap = new Int32Array(d * 2 + 1)
    for (let k = -d; k <= d; k += 2) {
      let x: number
      if (k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)) {
        x = v[offset + k + 1]!
      } else {
        x = v[offset + k - 1]! + 1
      }
      let y = x - k
      while (x < m && y < n && prevIds[x] === nextIds[y]) {
        x += 1
        y += 1
      }
      v[offset + k] = x
      snap[k + d] = x
      if (x >= m && y >= n) {
        trace.push(snap)
        foundD = d
        break outer
      }
    }
    trace.push(snap)
  }

  if (foundD !== -1) {
    let x = m
    let y = n
    for (let d = foundD; d > 0; d -= 1) {
      const k = x - y
      const prevSnap = trace[d - 1]!
      const prevD = d - 1
      const prevK =
        k === -d ||
        (k !== d && prevSnap[k - 1 + prevD]! < prevSnap[k + 1 + prevD]!)
          ? k + 1
          : k - 1
      const prevX = prevSnap[prevK + prevD]!
      const prevY = prevX - prevK
      const midX = prevK === k + 1 ? prevX : prevX + 1
      const midY = prevK === k + 1 ? prevY + 1 : prevY
      while (x > midX && y > midY) {
        x -= 1
        y -= 1
        nextToPrevious[prefix + y] = prefix + x
      }
      x = prevX
      y = prevY
    }
    while (x > 0 && y > 0) {
      x -= 1
      y -= 1
      nextToPrevious[prefix + y] = prefix + x
    }
    return nextToPrevious
  }

  // Small middle slice fallback: flat Int32Array exact DP on interned IDs
  if (smallDpAllowed) {
    const stride = n + 1
    const table = new Int32Array((m + 1) * stride)
    for (let i = m - 1; i >= 0; i -= 1) {
      const pVal = prevIds[i]!
      const row = i * stride
      const nextRow = row + stride
      for (let j = n - 1; j >= 0; j -= 1) {
        if (pVal === nextIds[j]) {
          table[row + j] = table[nextRow + j + 1]! + 1
        } else {
          const down = table[nextRow + j]!
          const right = table[row + j + 1]!
          table[row + j] = down >= right ? down : right
        }
      }
    }
    let i = 0
    let j = 0
    while (i < m && j < n) {
      const row = i * stride
      const nextRow = row + stride
      if (
        prevIds[i] === nextIds[j] &&
        table[row + j] === table[nextRow + j + 1]! + 1
      ) {
        nextToPrevious[prefix + j] = prefix + i
        i += 1
        j += 1
      } else if (table[nextRow + j]! >= table[row + j + 1]!) {
        i += 1
      } else {
        j += 1
      }
    }
    return nextToPrevious
  }

  // Fallback for very large diffs (D > 512): Hunt-Szymanski LCS
  const nextPositions = new Map<string, number[]>()
  for (let j = n - 1; j >= 0; j -= 1) {
    const val = next[prefix + j]!
    let list = nextPositions.get(val)
    if (!list) {
      list = []
      nextPositions.set(val, list)
    }
    list.push(j)
  }

  const tails: number[] = []
  const tailNode: number[] = []
  const nodePrevIdx: number[] = []
  const nodeNextIdx: number[] = []
  const nodeParent: number[] = []

  for (let i = 0; i < m; i += 1) {
    const positions = nextPositions.get(previous[prefix + i]!)
    if (!positions) continue
    for (let p = 0; p < positions.length; p += 1) {
      const j = positions[p]!
      let lo = 0
      let hi = tails.length
      while (lo < hi) {
        const mid = (lo + hi) >>> 1
        if (tails[mid]! < j) lo = mid + 1
        else hi = mid
      }
      const id = nodePrevIdx.length
      nodePrevIdx.push(i)
      nodeNextIdx.push(j)
      nodeParent.push(lo > 0 ? tailNode[lo - 1]! : -1)
      tails[lo] = j
      tailNode[lo] = id
    }
  }

  let cur = tails.length > 0 ? tailNode[tails.length - 1]! : -1
  while (cur >= 0) {
    nextToPrevious[prefix + nodeNextIdx[cur]!] = prefix + nodePrevIdx[cur]!
    cur = nodeParent[cur]!
  }
  return nextToPrevious
}

const unwrapOnce = (text: string) => {
  const trimmedEnd = text.replace(/\n+$/g, '')
  const lines = trimmedEnd.split('\n')
  if (
    lines.length > 0 &&
    lines.every((line) => line === '' || /^> ?/.test(line)) &&
    lines.some((line) => line.startsWith('>'))
  ) {
    return lines.map((line) => line.replace(/^> ?/, '')).join('\n')
  }

  const fence = /^```[^\n]*\n([\s\S]*?)\n```$/.exec(trimmedEnd)
  if (fence) return fence[1] ?? ''
  const fenceLoose = /^```[^\n]*\n([\s\S]*?)```$/.exec(trimmedEnd)
  if (fenceLoose) return (fenceLoose[1] ?? '').replace(/\n$/, '')

  if (
    lines.length > 0 &&
    lines.every((line) => line === '' || /^\|/.test(line)) &&
    lines.some((line) => /^\|/.test(line))
  ) {
    const cells = lines
      .filter((line) => /^\|/.test(line) && !/^\|[\s:|-]+\|$/.test(line.trim()))
      .flatMap((line) =>
        line
          .split('|')
          .slice(1, -1)
          .map((cell) => cell.trim()),
      )
      .filter((cell) => cell.length > 0)
    const joined = cells.join('\n')
    if (joined && joined !== trimmedEnd) return joined
  }

  const onlyLine = lines.length === 1 ? lines[0]! : undefined
  if (onlyLine) {
    const withoutTask = onlyLine.replace(/^(?:[-*+]|\d+[.)]) \[[ xX]\] /, '')
    if (withoutTask !== onlyLine) return withoutTask
    const withoutList = onlyLine.replace(/^(?:[-*+]|\d+[.)]) /, '')
    if (withoutList !== onlyLine) return withoutList
    const withoutHeading = onlyLine.replace(/^#{1,6} /, '')
    if (withoutHeading !== onlyLine) return withoutHeading
    const withoutFootnote = onlyLine.replace(/^\[\^[^\]]+\]:\s?/, '')
    if (withoutFootnote !== onlyLine) return withoutFootnote
  }

  if (
    trimmedEnd.startsWith('::p\n') &&
    (trimmedEnd.endsWith('\n::') || trimmedEnd === '::p\n::')
  ) {
    return trimmedEnd.slice(4, trimmedEnd.endsWith('\n::') ? -3 : undefined)
  }

  return trimmedEnd
}

const payloadOf = (text: string) => {
  let current = text.replace(/\n+$/g, '')
  for (let step = 0; step < 8; step += 1) {
    const next = unwrapOnce(current)
    if (next === current) return current
    current = next
  }
  return current
}

const assignIdentities = (
  projection: MarkdownEditorProjectionResult,
  documentIdentity: MarkdownDocumentIdentity,
  previous: MarkdownStableProjection | undefined,
  change: MarkdownSyntaxIdentityChange | undefined,
) => {
  const nextOrdinalByKind = sameDocument(
    previous?.documentIdentity ?? documentIdentity,
    documentIdentity,
  )
    ? identityStateFrom(previous)
    : new Map<string, number>()
  const allocate = (kind: string) => {
    const ordinal = nextOrdinalByKind.get(kind) ?? 0
    nextOrdinalByKind.set(kind, ordinal + 1)
    return identityFor(documentIdentity, kind, ordinal)
  }

  const nextNodes = projection.nodes
  const nextLen = nextNodes.length
  if (!previous || !sameDocument(previous.documentIdentity, documentIdentity)) {
    const identities: string[] = new Array(nextLen)
    for (let i = 0; i < nextLen; i += 1) {
      identities[i] = allocate(nextNodes[i]!.kind)
    }
    return {
      identities,
      identityState: freezeIdentityState(nextOrdinalByKind),
    }
  }

  const prevNodes = previous.nodes
  const prevLen = prevNodes.length
  const nextSource = projection.identity.normalizedSource
  const previousSource = previous.normalizedSource
  const assigned: Array<string | undefined> = new Array(nextLen).fill(undefined)
  const usedPrevious = new Uint8Array(prevLen)
  let usedPreviousCount = 0
  let assignedCount = 0

  const claim = (nextIndex: number, previousIndex: number) => {
    const previousNode = prevNodes[previousIndex]
    if (!previousNode || usedPrevious[previousIndex] === 1) return
    if (assigned[nextIndex] !== undefined) return
    assigned[nextIndex] = previousNode.id
    usedPrevious[previousIndex] = 1
    usedPreviousCount += 1
    assignedCount += 1
  }

  // O(N) unchanged range remapping: monotone two-pointer pass (zero Map/bucket allocations)
  if (change && prevLen > 0 && nextLen > 0) {
    const changeFrom = change.from
    const changeTo = change.to
    const changeDelta = change.insert.length - (changeTo - changeFrom)
    let nextSorted = true
    for (let i = 1; i < nextLen; i += 1) {
      if (nextNodes[i]!.rawRange.start < nextNodes[i - 1]!.rawRange.start) {
        nextSorted = false
        break
      }
    }
    let prevSorted = nextSorted
    if (prevSorted) {
      for (let i = 1; i < prevLen; i += 1) {
        if (prevNodes[i]!.rawRange.start < prevNodes[i - 1]!.rawRange.start) {
          prevSorted = false
          break
        }
      }
    }
    if (prevSorted) {
      let nCursor = 0
      for (let prevIdx = 0; prevIdx < prevLen; prevIdx += 1) {
        const prevNode = prevNodes[prevIdx]!
        const pStart = prevNode.rawRange.start
        const pEnd = prevNode.rawRange.end
        let mappedStart: number
        let mappedEnd: number
        if (pEnd <= changeFrom) {
          mappedStart = pStart
          mappedEnd = pEnd
        } else if (pStart >= changeTo) {
          mappedStart = pStart + changeDelta
          mappedEnd = pEnd + changeDelta
        } else {
          continue
        }
        while (nCursor < nextLen && nextNodes[nCursor]!.rawRange.start < mappedStart) {
          nCursor += 1
        }
        const pKind = prevNode.kind
        for (let k = nCursor; k < nextLen && nextNodes[k]!.rawRange.start === mappedStart; k += 1) {
          if (assigned[k] !== undefined) continue
          const nextNode = nextNodes[k]!
          if (nextNode.kind === pKind && nextNode.rawRange.end === mappedEnd) {
            claim(k, prevIdx)
            break
          }
        }
      }
    } else {
      const nextByStart = new Map<number, number[]>()
      for (let i = 0; i < nextLen; i += 1) {
        const start = nextNodes[i]!.rawRange.start
        let bucket = nextByStart.get(start)
        if (!bucket) {
          bucket = [i]
          nextByStart.set(start, bucket)
        } else {
          bucket.push(i)
        }
      }
      for (let prevIdx = 0; prevIdx < prevLen; prevIdx += 1) {
        const prevNode = prevNodes[prevIdx]!
        const pStart = prevNode.rawRange.start
        const pEnd = prevNode.rawRange.end
        let mappedStart: number
        let mappedEnd: number
        if (pEnd <= changeFrom) {
          mappedStart = pStart
          mappedEnd = pEnd
        } else if (pStart >= changeTo) {
          mappedStart = pStart + changeDelta
          mappedEnd = pEnd + changeDelta
        } else {
          continue
        }
        const bucket = nextByStart.get(mappedStart)
        if (!bucket) continue
        const pKind = prevNode.kind
        for (let b = 0; b < bucket.length; b += 1) {
          const nextIdx = bucket[b]!
          if (assigned[nextIdx] !== undefined) continue
          const nextNode = nextNodes[nextIdx]!
          if (nextNode.kind === pKind && nextNode.rawRange.end === mappedEnd) {
            claim(nextIdx, prevIdx)
            break
          }
        }
      }
    }
  }

  // Fast path: if all previous or all next nodes are already claimed, skip wrap/unwrap & LCS
  if (usedPreviousCount < prevLen && assignedCount < nextLen) {
    const leftoverPrev: number[] = []
    for (let i = 0; i < prevLen; i += 1) {
      if (usedPrevious[i] === 0) leftoverPrev.push(i)
    }
    const leftoverNext: number[] = []
    for (let i = 0; i < nextLen; i += 1) {
      if (assigned[i] === undefined) leftoverNext.push(i)
    }

    // Wrap/unwrap matching across kinds: only needed if unclaimed nodes span > 1 kind.
    // Every node claimed by `if (change)` had identical (kind, text) in previous & next,
    // so surplus counts over unclaimed nodes equal exact global surplus counts!
    let hasCrossKind = false
    if (leftoverPrev.length > 0 && leftoverNext.length > 0) {
      const firstPrevKind = prevNodes[leftoverPrev[0]!]!.kind
      for (let i = 0; i < leftoverNext.length; i += 1) {
        if (nextNodes[leftoverNext[i]!]!.kind !== firstPrevKind) {
          hasCrossKind = true
          break
        }
      }
      if (!hasCrossKind) {
        for (let i = 1; i < leftoverPrev.length; i += 1) {
          if (prevNodes[leftoverPrev[i]!]!.kind !== firstPrevKind) {
            hasCrossKind = true
            break
          }
        }
      }
    }

    if (hasCrossKind) {
      const kindTextKey = (kind: string, text: string) => `${kind}\0${text}`
      const previousKindTextCount = new Map<string, number>()
      const nextKindTextCount = new Map<string, number>()
      const prevLeftoverKey = new Array<string>(leftoverPrev.length)
      const prevLeftoverText = new Array<string>(leftoverPrev.length)

      for (let i = 0; i < leftoverPrev.length; i += 1) {
        const node = prevNodes[leftoverPrev[i]!]!
        const text = sliceOf(previousSource, node)
        const key = kindTextKey(node.kind, text)
        prevLeftoverText[i] = text
        prevLeftoverKey[i] = key
        previousKindTextCount.set(key, (previousKindTextCount.get(key) ?? 0) + 1)
      }
      for (let i = 0; i < leftoverNext.length; i += 1) {
        const node = nextNodes[leftoverNext[i]!]!
        const key = kindTextKey(node.kind, sliceOf(nextSource, node))
        nextKindTextCount.set(key, (nextKindTextCount.get(key) ?? 0) + 1)
      }

      const surplusKindText = new Map<string, number>()
      for (const [key, count] of previousKindTextCount) {
        const extra = count - (nextKindTextCount.get(key) ?? 0)
        if (extra > 0) surplusKindText.set(key, extra)
      }

      if (surplusKindText.size > 0) {
        // Index eligible leftover previous nodes by payload for O(1) lookup
        const prevByPayload = new Map<string, number[]>()
        for (let i = 0; i < leftoverPrev.length; i += 1) {
          if ((surplusKindText.get(prevLeftoverKey[i]!) ?? 0) <= 0) continue
          const payload = payloadOf(prevLeftoverText[i]!)
          if (!payload) continue
          let list = prevByPayload.get(payload)
          if (!list) {
            list = [i]
            prevByPayload.set(payload, list)
          } else {
            list.push(i)
          }
        }

        if (prevByPayload.size > 0) {
          for (let j = 0; j < leftoverNext.length; j += 1) {
            const nextIndex = leftoverNext[j]!
            if (assigned[nextIndex] !== undefined) continue
            const nextNode = nextNodes[nextIndex]!
            const nextPayload = payloadOf(sliceOf(nextSource, nextNode))
            if (!nextPayload) continue
            const candidates = prevByPayload.get(nextPayload)
            if (!candidates) continue

            let bestPrevIdx: number | undefined
            let bestKey = ''
            let bestDistance = Number.POSITIVE_INFINITY
            for (let c = 0; c < candidates.length; c += 1) {
              const localPrev = candidates[c]!
              const previousIndex = leftoverPrev[localPrev]!
              if (usedPrevious[previousIndex] === 1) continue
              const previousNode = prevNodes[previousIndex]!
              if (previousNode.kind === nextNode.kind) continue
              const key = prevLeftoverKey[localPrev]!
              if ((surplusKindText.get(key) ?? 0) <= 0) continue
              const distance = Math.abs(
                previousNode.normalizedRange.start -
                  nextNode.normalizedRange.start,
              )
              if (distance < bestDistance) {
                bestDistance = distance
                bestPrevIdx = previousIndex
                bestKey = key
              }
            }
            if (bestPrevIdx !== undefined) {
              const remaining = surplusKindText.get(bestKey) ?? 0
              if (remaining > 0) surplusKindText.set(bestKey, remaining - 1)
              claim(nextIndex, bestPrevIdx)
            }
          }
        }
      }
    }

    // Group remaining unclaimed nodes by kind (only process kinds present in BOTH)
    if (usedPreviousCount < prevLen && assignedCount < nextLen) {
      const prevByKind = new Map<string, number[]>()
      for (let i = 0; i < leftoverPrev.length; i += 1) {
        const idx = leftoverPrev[i]!
        if (usedPrevious[idx] === 1) continue
        const kind = prevNodes[idx]!.kind
        let list = prevByKind.get(kind)
        if (!list) {
          list = [idx]
          prevByKind.set(kind, list)
        } else {
          list.push(idx)
        }
      }

      const nextByKind = new Map<string, number[]>()
      for (let i = 0; i < leftoverNext.length; i += 1) {
        const idx = leftoverNext[i]!
        if (assigned[idx] !== undefined) continue
        const kind = nextNodes[idx]!.kind
        if (!prevByKind.has(kind)) continue
        let list = nextByKind.get(kind)
        if (!list) {
          list = [idx]
          nextByKind.set(kind, list)
        } else {
          list.push(idx)
        }
      }

      for (const [kind, nextIndexes] of nextByKind) {
        const previousIndexes = prevByKind.get(kind)!
        const previousTexts = new Array<string>(previousIndexes.length)
        for (let i = 0; i < previousIndexes.length; i += 1) {
          previousTexts[i] = sliceOf(
            previousSource,
            prevNodes[previousIndexes[i]!]!,
          )
        }
        const nextTexts = new Array<string>(nextIndexes.length)
        for (let i = 0; i < nextIndexes.length; i += 1) {
          nextTexts[i] = sliceOf(nextSource, nextNodes[nextIndexes[i]!]!)
        }

        const aligned = alignEqualSequences(previousTexts, nextTexts)
        for (let nextLocal = 0; nextLocal < aligned.length; nextLocal += 1) {
          const previousLocal = aligned[nextLocal]
          if (previousLocal === undefined) continue
          claim(nextIndexes[nextLocal]!, previousIndexes[previousLocal]!)
        }

        const remPrev: number[] = []
        const remPrevText: string[] = []
        for (let i = 0; i < previousIndexes.length; i += 1) {
          const idx = previousIndexes[i]!
          if (usedPrevious[idx] === 0) {
            remPrev.push(idx)
            remPrevText.push(previousTexts[i]!)
          }
        }
        const remNext: number[] = []
        const remNextText: string[] = []
        for (let i = 0; i < nextIndexes.length; i += 1) {
          const idx = nextIndexes[i]!
          if (assigned[idx] === undefined) {
            remNext.push(idx)
            remNextText.push(nextTexts[i]!)
          }
        }

        if (remPrev.length === 0 || remNext.length === 0) continue

        // 1. Edited in place (same rawRange) — indexed by rawRange.start
        const prevByStart = new Map<number, number[]>()
        for (let i = 0; i < remPrev.length; i += 1) {
          const prevIdx = remPrev[i]!
          const s = prevNodes[prevIdx]!.rawRange.start
          let list = prevByStart.get(s)
          if (!list) {
            list = [prevIdx]
            prevByStart.set(s, list)
          } else {
            list.push(prevIdx)
          }
        }
        for (let j = 0; j < remNext.length; j += 1) {
          const nextIndex = remNext[j]!
          if (assigned[nextIndex] !== undefined) continue
          const nextNode = nextNodes[nextIndex]!
          const candidates = prevByStart.get(nextNode.rawRange.start)
          if (!candidates) continue
          for (let c = 0; c < candidates.length; c += 1) {
            const prevIdx = candidates[c]!
            if (usedPrevious[prevIdx] === 1) continue
            if (prevNodes[prevIdx]!.rawRange.end === nextNode.rawRange.end) {
              claim(nextIndex, prevIdx)
              break
            }
          }
        }

        // 2. Moved (exact text match) — indexed by text with monotone bucket cursors
        const prevByText = new Map<string, number[]>()
        const prevByTextCursor = new Map<string, number>()
        for (let i = 0; i < remPrev.length; i += 1) {
          const prevIdx = remPrev[i]!
          if (usedPrevious[prevIdx] === 1) continue
          const t = remPrevText[i]!
          let list = prevByText.get(t)
          if (!list) {
            list = [prevIdx]
            prevByText.set(t, list)
          } else {
            list.push(prevIdx)
          }
        }
        for (let j = 0; j < remNext.length; j += 1) {
          const nextIndex = remNext[j]!
          if (assigned[nextIndex] !== undefined) continue
          const textKey = remNextText[j]!
          const candidates = prevByText.get(textKey)
          if (!candidates) continue
          let c = prevByTextCursor.get(textKey) ?? 0
          while (c < candidates.length && usedPrevious[candidates[c]!] === 1) {
            c += 1
          }
          if (c < candidates.length) {
            claim(nextIndex, candidates[c]!)
            c += 1
          }
          prevByTextCursor.set(textKey, c)
        }

        // 3. Split (prefix match) — deduplicated unique-text FIFO queues bucketed by first char
        interface PrefixGroup {
          readonly text: string
          readonly trimmed: string
          readonly indices: number[]
          cursor: number
        }
        const uniqueGroups: PrefixGroup[] = []
        const groupByText = new Map<string, PrefixGroup>()
        const groupsByFirstChar = new Map<number, PrefixGroup[]>()
        let hasEmptyActivePrev = false
        for (let i = 0; i < remPrev.length; i += 1) {
          const prevIdx = remPrev[i]!
          if (usedPrevious[prevIdx] === 1) continue
          const pt = remPrevText[i]!
          let group = groupByText.get(pt)
          if (!group) {
            group = {
              text: pt,
              trimmed: pt.endsWith('\n') ? pt.slice(0, -1) : pt,
              indices: [prevIdx],
              cursor: 0,
            }
            groupByText.set(pt, group)
            uniqueGroups.push(group)
            if (pt.length === 0 || pt === '\n') {
              hasEmptyActivePrev = true
            } else {
              const fc = pt.charCodeAt(0)
              let bucket = groupsByFirstChar.get(fc)
              if (!bucket) {
                bucket = [group]
                groupsByFirstChar.set(fc, bucket)
              } else {
                bucket.push(group)
              }
            }
          } else {
            group.indices.push(prevIdx)
          }
        }
        if (uniqueGroups.length > 0) {
          for (let j = 0; j < remNext.length; j += 1) {
            const nextIndex = remNext[j]!
            if (assigned[nextIndex] !== undefined) continue
            const nextText = remNextText[j]!
            const nextTrimmed = nextText.endsWith('\n')
              ? nextText.slice(0, -1)
              : nextText
            const candidates =
              hasEmptyActivePrev || nextTrimmed.length === 0
                ? uniqueGroups
                : groupsByFirstChar.get(nextTrimmed.charCodeAt(0))
            if (!candidates) continue
            for (let k = 0; k < candidates.length; k += 1) {
              const group = candidates[k]!
              while (
                group.cursor < group.indices.length &&
                usedPrevious[group.indices[group.cursor]!] === 1
              ) {
                group.cursor += 1
              }
              if (group.cursor >= group.indices.length) continue
              const prevText = group.text
              const prevTrimmed = group.trimmed
              if (
                prevText.startsWith(nextText) ||
                nextText.startsWith(prevText) ||
                prevText.startsWith(nextTrimmed) ||
                nextText.startsWith(prevTrimmed)
              ) {
                claim(nextIndex, group.indices[group.cursor]!)
                group.cursor += 1
                break
              }
            }
          }
        }

        // 4. Merged (adjacent leftover pair) — O(N) hash index over all 4 merge forms
        if (remPrev.length >= 2) {
          const mergeByText = new Map<string, number[]>()
          const addMergeForm = (form: string, pairIndex: number) => {
            let list = mergeByText.get(form)
            if (!list) {
              list = [pairIndex]
              mergeByText.set(form, list)
            } else if (list[list.length - 1] !== pairIndex) {
              list.push(pairIndex)
            }
          }
          for (let i = 0; i < remPrev.length - 1; i += 1) {
            const left = remPrev[i]!
            const right = remPrev[i + 1]!
            if (usedPrevious[left] === 1 || usedPrevious[right] === 1) continue
            const leftText = remPrevText[i]!
            const rightText = remPrevText[i + 1]!
            const leftNoNl = leftText.endsWith('\n')
              ? leftText.slice(0, -1)
              : leftText
            addMergeForm(`${leftText}${rightText}`, i)
            if (leftNoNl !== leftText) {
              addMergeForm(`${leftNoNl}${rightText}`, i)
            }
            addMergeForm(`${leftNoNl} ${rightText}`, i)
            addMergeForm(`${leftText}\n${rightText}`, i)
          }
          if (mergeByText.size > 0) {
            const mergeCursor = new Map<string, number>()
            for (let j = 0; j < remNext.length; j += 1) {
              const nextIndex = remNext[j]!
              if (assigned[nextIndex] !== undefined) continue
              const nextText = remNextText[j]!
              const candidates = mergeByText.get(nextText)
              if (!candidates) continue
              let c = mergeCursor.get(nextText) ?? 0
              while (c < candidates.length) {
                const pairIdx = candidates[c]!
                const left = remPrev[pairIdx]!
                const right = remPrev[pairIdx + 1]!
                if (usedPrevious[left] === 0 && usedPrevious[right] === 0) {
                  usedPrevious[right] = 1
                  usedPreviousCount += 1
                  claim(nextIndex, left)
                  c += 1
                  break
                }
                c += 1
              }
              mergeCursor.set(nextText, c)
            }
          }
        }
      }
    }
  }

  const identities: string[] = new Array(nextLen)
  for (let index = 0; index < nextLen; index += 1) {
    identities[index] = assigned[index] ?? allocate(nextNodes[index]!.kind)
  }
  return {
    identities,
    identityState: freezeIdentityState(nextOrdinalByKind),
  }
}

export const stabilizeMarkdownEditorProjection = (
  projection: MarkdownEditorProjectionResult,
  documentIdentity: MarkdownDocumentIdentity,
  previous?: MarkdownStableProjection,
  change?: MarkdownSyntaxIdentityChange,
): MarkdownStableProjection => {
  if (!documentIdentity.id) {
    throw new Error('stable syntax identity requires a document id')
  }
  if (!Number.isInteger(documentIdentity.epoch)) {
    throw new Error('stable syntax identity requires a document epoch')
  }

  const { identities, identityState } = assignIdentities(
    projection,
    documentIdentity,
    previous,
    change,
  )
  const rawNodes = projection.nodes
  const nodes: MarkdownStableSyntaxNode[] = new Array(rawNodes.length)
  for (let index = 0; index < rawNodes.length; index += 1) {
    const node = rawNodes[index]!
    const id = identities[index] as string
    nodes[index] = node.table
      ? Object.freeze({
          blockIdentity: node.blockIdentity,
          kind: node.kind,
          status: node.status,
          diagnosticCode: node.diagnosticCode,
          presentation: node.presentation,
          normalizedRange: node.normalizedRange,
          rawRange: node.rawRange,
          normalizedContentRanges: node.normalizedContentRanges,
          rawContentRanges: node.rawContentRanges,
          normalizedMarkerRanges: node.normalizedMarkerRanges,
          rawMarkerRanges: node.rawMarkerRanges,
          parentNormalizedRange: node.parentNormalizedRange,
          parentRawRange: node.parentRawRange,
          childNormalizedRanges: node.childNormalizedRanges,
          childRawRanges: node.childRawRanges,
          table: node.table,
          id,
        })
      : Object.freeze({
          blockIdentity: node.blockIdentity,
          kind: node.kind,
          status: node.status,
          diagnosticCode: node.diagnosticCode,
          presentation: node.presentation,
          normalizedRange: node.normalizedRange,
          rawRange: node.rawRange,
          normalizedContentRanges: node.normalizedContentRanges,
          rawContentRanges: node.rawContentRanges,
          normalizedMarkerRanges: node.normalizedMarkerRanges,
          rawMarkerRanges: node.rawMarkerRanges,
          parentNormalizedRange: node.parentNormalizedRange,
          parentRawRange: node.parentRawRange,
          childNormalizedRanges: node.childNormalizedRanges,
          childRawRanges: node.childRawRanges,
          id,
        })
  }

  const result: MarkdownStableProjection = Object.freeze({
    documentIdentity: Object.freeze({
      id: documentIdentity.id,
      epoch: documentIdentity.epoch,
    }),
    identityState,
    normalizedSource: projection.identity.normalizedSource,
    nodes: Object.freeze(nodes),
    resolve: createMarkdownSyntaxIdentityResolver(documentIdentity, nodes),
  })
  TRUSTED_STABLE_PROJECTIONS.add(result)
  return result
}
