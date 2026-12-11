export type MarkdownEditorTypewriterAnchor = 'center' | 'upper-third'

export interface MarkdownEditorWritingAidsOptions {
  readonly focus?: boolean
  readonly typewriter?: boolean
  readonly typewriterAnchor?: MarkdownEditorTypewriterAnchor
}

export interface MarkdownEditorResolvedWritingAids {
  readonly focus: boolean
  readonly typewriter: boolean
  readonly typewriterAnchor: MarkdownEditorTypewriterAnchor
}

export type MarkdownEditorWritingAidsState =
  | 'idle'
  | 'input-driven'
  | 'explicit-navigation'
  | 'user-scroll-suspended'
  | 'selection-drag-suspended'
  | 'composition-suspended'
  | 'restoring'

export type MarkdownEditorWritingAidsSuspendReason =
  | 'user-scroll'
  | 'selection-drag'
  | 'composition'

const defaults: MarkdownEditorResolvedWritingAids = Object.freeze({
  focus: false,
  typewriter: false,
  typewriterAnchor: 'upper-third',
})

/** Resolves public writing-aid options without reading or retaining editor DOM. */
export const resolveWritingAids = (
  options?:
    | MarkdownEditorWritingAidsOptions
    | (MarkdownEditorWritingAidsOptions & Readonly<Record<string, unknown>>),
): MarkdownEditorResolvedWritingAids => {
  const nested = (options as Readonly<Record<string, unknown>> | undefined)
    ?.writingAids as MarkdownEditorWritingAidsOptions | undefined
  return Object.freeze({
    focus: nested?.focus === true || options?.focus === true,
    typewriter: nested?.typewriter === true || options?.typewriter === true,
    typewriterAnchor:
      nested?.typewriterAnchor ??
      options?.typewriterAnchor ??
      defaults.typewriterAnchor,
  })
}

export interface MarkdownEditorFocusExemptions {
  readonly searchMatches?: readonly (
    | number
    | readonly [number, number]
    | string
  )[]
  readonly diagnostics?: readonly string[]
  readonly propertyEditorNodeId?: string | null
  readonly pendingAttachmentIds?: readonly string[]
  readonly screenReaderBrowseTargetId?: string | null
  readonly atomicNodeIds?: readonly string[]
}

export interface MarkdownEditorFocusBlock {
  readonly id: string
  readonly kind: string
  readonly sourceRange: readonly [number, number]
  readonly active: boolean
  readonly dimmed: boolean
  readonly exempt: boolean
}

export interface MarkdownEditorFocusRange {
  readonly start: number
  readonly end: number
}

export interface MarkdownEditorFocusState {
  readonly enabled: boolean
  readonly activeBlockId: string | null
  readonly activeBlockIds: readonly string[]
  readonly activeRange: MarkdownEditorFocusRange | null
  readonly exemptNodeIds: readonly string[]
  readonly blocks: readonly MarkdownEditorFocusBlock[]
  readonly presentation: {
    readonly dimmedOpacity: number
    readonly blur: false
    readonly hidden: false
    readonly mask: false
  }
}

export interface MarkdownEditorFocusInput {
  readonly writingAids?: MarkdownEditorWritingAidsOptions
  readonly focus?: boolean
  readonly editorProfile?: 'markdown' | 'prose' | string
  readonly mode?: 'source' | 'live' | 'split' | 'preview' | string
  readonly readonly?: boolean
  readonly disabled?: boolean
  readonly source: string
  readonly projection?: {
    readonly nodes?: readonly {
      readonly id: string
      readonly kind: string
      readonly rawRange: { readonly start: number; readonly end: number }
      readonly parentRawRange?: {
        readonly start: number
        readonly end: number
      } | null
    }[]
  } | null
  readonly selection?: {
    readonly start: number
    readonly end: number
    readonly direction?: 'forward' | 'backward' | 'none'
  } | null
  readonly caret?: number
  readonly exemptions?: MarkdownEditorFocusExemptions
  readonly previousDocumentId?: string
  readonly currentDocumentId?: string
  readonly previousEpoch?: number
  readonly currentEpoch?: number
}

type FocusProjectionNode = NonNullable<
  NonNullable<MarkdownEditorFocusInput['projection']>['nodes']
>[number]

const focusRootNodesCache = new WeakMap<
  readonly FocusProjectionNode[],
  { readonly nodes: readonly FocusProjectionNode[]; readonly sorted: boolean }
>()

const getFocusRootNodes = (
  rawList: readonly FocusProjectionNode[],
): { readonly nodes: readonly FocusProjectionNode[]; readonly sorted: boolean } => {
  const cached = focusRootNodesCache.get(rawList)
  if (cached) return cached
  const out: FocusProjectionNode[] = []
  let sorted = true
  let prevStart = -1
  for (let i = 0; i < rawList.length; i += 1) {
    const node = rawList[i]!
    if (node.parentRawRange == null) {
      if (node.rawRange.start < prevStart) sorted = false
      prevStart = node.rawRange.start
      out.push(node)
    }
  }
  const entry = { nodes: out, sorted }
  focusRootNodesCache.set(rawList, entry)
  return entry
}

const DISABLED_FOCUS_STATE: MarkdownEditorFocusState = Object.freeze({
  enabled: false,
  activeBlockId: null,
  activeBlockIds: Object.freeze([]),
  activeRange: null,
  exemptNodeIds: Object.freeze([]),
  blocks: Object.freeze([]),
  presentation: Object.freeze({
    dimmedOpacity: 1.0,
    blur: false as const,
    hidden: false as const,
    mask: false as const,
  }),
})

export const resolveFocusState = (
  input: MarkdownEditorFocusInput,
): MarkdownEditorFocusState => {
  const isFocusOption =
    input.writingAids?.focus === true || input.focus === true
  const isProse = input.editorProfile === 'prose'
  const isEditable = !input.readonly && !input.disabled
  const isEditableMode = input.mode !== 'preview'
  const isSameDoc =
    (!input.previousDocumentId ||
      !input.currentDocumentId ||
      input.previousDocumentId === input.currentDocumentId) &&
    (!input.previousEpoch ||
      !input.currentEpoch ||
      input.previousEpoch === input.currentEpoch)

  if (
    !isFocusOption ||
    !isProse ||
    !isEditable ||
    !isEditableMode ||
    !isSameDoc
  ) {
    return DISABLED_FOCUS_STATE
  }

  const rawList = input.projection?.nodes
  const cachedRoots = rawList ? getFocusRootNodes(rawList) : null
  const nodes: readonly FocusProjectionNode[] =
    cachedRoots && cachedRoots.nodes.length > 0
      ? cachedRoots.nodes
      : [
          {
            id: 'block:0',
            kind: 'paragraph',
            rawRange: { start: 0, end: input.source.length },
          },
        ]
  const nodesSorted = cachedRoots ? cachedRoots.sorted : true

  const sel = input.selection ?? {
    start: input.caret ?? 0,
    end: input.caret ?? 0,
  }
  const selStart = Math.min(sel.start, sel.end)
  const selEnd = Math.max(sel.start, sel.end)
  const isCollapsed = selStart === selEnd

  const activeBlockIds: string[] = []
  let activeRange: MarkdownEditorFocusRange | null = null

  const upperBoundStart = (target: number) => {
    let lo = 0
    let hi = nodes.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (nodes[mid]!.rawRange.start <= target) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  if (isCollapsed) {
    let found: FocusProjectionNode | undefined
    if (nodesSorted && nodes.length > 0) {
      const idx = upperBoundStart(selStart) - 1
      if (idx >= 0) {
        const candidate = nodes[idx]!
        if (candidate.rawRange.start <= selStart && selStart <= candidate.rawRange.end) {
          found = candidate
        }
      }
      if (!found) {
        if (selStart >= nodes[nodes.length - 1]!.rawRange.end) {
          found = nodes[nodes.length - 1]
        } else {
          found = idx >= 0 ? nodes[idx] : nodes[0]
        }
      }
    } else {
      found = nodes.find(
        (n) => n.rawRange.start <= selStart && selStart <= n.rawRange.end,
      )
      if (!found && nodes.length > 0) {
        if (selStart >= nodes[nodes.length - 1]!.rawRange.end) {
          found = nodes[nodes.length - 1]
        } else {
          found = nodes.reduce((prev, curr) =>
            curr.rawRange.start <= selStart ? curr : prev,
          )
        }
      }
    }
    if (found) {
      activeBlockIds.push(found.id)
      activeRange = Object.freeze({
        start: found.rawRange.start,
        end: found.rawRange.end,
      })
    }
  } else {
    let minStart = Infinity
    let maxEnd = -Infinity
    if (nodesSorted && nodes.length > 0) {
      const upper = upperBoundStart(selEnd)
      let firstHit = upper
      for (let i = upper - 1; i >= 0; i -= 1) {
        const n = nodes[i]!
        if (n.rawRange.end <= selStart) break
        if (n.rawRange.start < selEnd) firstHit = i
      }
      for (let i = firstHit; i < upper; i += 1) {
        const n = nodes[i]!
        if (n.rawRange.end > selStart && n.rawRange.start < selEnd) {
          activeBlockIds.push(n.id)
          if (n.rawRange.start < minStart) minStart = n.rawRange.start
          if (n.rawRange.end > maxEnd) maxEnd = n.rawRange.end
        }
      }
    } else {
      for (let i = 0; i < nodes.length; i += 1) {
        const n = nodes[i]!
        if (n.rawRange.end > selStart && n.rawRange.start < selEnd) {
          activeBlockIds.push(n.id)
          if (n.rawRange.start < minStart) minStart = n.rawRange.start
          if (n.rawRange.end > maxEnd) maxEnd = n.rawRange.end
        }
      }
    }
    if (activeBlockIds.length > 0) {
      activeRange = Object.freeze({
        start: minStart,
        end: maxEnd,
      })
    }
  }

  const exemptNodeIds: string[] = []
  const exemptNodeSet = new Set<string>()
  const addExempt = (id: string) => {
    if (!exemptNodeSet.has(id)) {
      exemptNodeSet.add(id)
      exemptNodeIds.push(id)
    }
  }
  const ex = input.exemptions
  if (ex) {
    if (ex.propertyEditorNodeId) addExempt(ex.propertyEditorNodeId)
    if (ex.screenReaderBrowseTargetId) addExempt(ex.screenReaderBrowseTargetId)
    if (ex.diagnostics) {
      for (const d of ex.diagnostics) addExempt(d)
    }
    if (ex.pendingAttachmentIds) {
      for (const a of ex.pendingAttachmentIds) addExempt(a)
    }
    if (ex.atomicNodeIds) {
      for (const a of ex.atomicNodeIds) addExempt(a)
    }
    if (ex.searchMatches) {
      const nLen = nodes.length
      // Binary-search upper bound: first node with rawRange.start > target
      const upperBoundNodeStart = (target: number) => {
        let lo = 0
        let hi = nLen
        while (lo < hi) {
          const mid = (lo + hi) >>> 1
          if (nodes[mid]!.rawRange.start <= target) lo = mid + 1
          else hi = mid
        }
        return lo
      }
      for (let m = 0; m < ex.searchMatches.length; m += 1) {
        const sm = ex.searchMatches[m]!
        if (typeof sm === 'string') {
          addExempt(sm)
        } else if (typeof sm === 'number') {
          const idx = upperBoundNodeStart(sm) - 1
          if (idx >= 0) {
            const n = nodes[idx]!
            if (n.rawRange.start <= sm && sm <= n.rawRange.end) {
              addExempt(n.id)
            }
          }
        } else if (Array.isArray(sm)) {
          const rStart = sm[0]
          const rEnd = sm[1]
          const upper = upperBoundNodeStart(rEnd)
          for (let i = upper - 1; i >= 0; i -= 1) {
            const n = nodes[i]!
            if (rStart === rEnd ? n.rawRange.end < rStart : n.rawRange.end <= rStart) {
              break
            }
            const hit =
              rStart === rEnd
                ? n.rawRange.start <= rStart && rStart <= n.rawRange.end
                : n.rawRange.end > rStart && n.rawRange.start < rEnd
            if (hit) addExempt(n.id)
          }
        }
      }
    }
  }

  const base = getFocusBase(nodes)
  const stateKey =
    exemptNodeIds.length === 0
      ? activeBlockIds.length === 1
        ? activeBlockIds[0]!
        : activeBlockIds.join('\u001f')
      : `${activeBlockIds.join('\u001f')}\u001e${exemptNodeIds.join('\u001f')}`
  if (base.lastState !== null && base.lastKey === stateKey) {
    return base.lastState
  }

  const activeBlockSet = new Set(activeBlockIds)
  const blocks: MarkdownEditorFocusBlock[] = base.dimmedBlocks.slice()
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!
    const active = activeBlockSet.has(node.id)
    const exempt = exemptNodeSet.size > 0 && exemptNodeSet.has(node.id)
    if (!active && !exempt) continue
    blocks[i] = Object.freeze({
      id: node.id,
      kind: node.kind,
      sourceRange: base.dimmedBlocks[i]!.sourceRange,
      active,
      dimmed: false,
      exempt,
    })
  }

  const state: MarkdownEditorFocusState = Object.freeze({
    enabled: true,
    activeBlockId: activeBlockIds[0] ?? null,
    activeBlockIds: Object.freeze(activeBlockIds),
    activeRange,
    exemptNodeIds: Object.freeze(exemptNodeIds),
    blocks: Object.freeze(blocks),
    presentation: FOCUS_PRESENTATION,
  })
  base.lastKey = stateKey
  base.lastState = state
  return state
}

interface CachedFocusBase {
  readonly dimmedBlocks: readonly MarkdownEditorFocusBlock[]
  lastKey: string
  lastState: MarkdownEditorFocusState | null
}

const focusBaseCache = /*#__PURE__*/ new WeakMap<
  readonly FocusProjectionNode[],
  CachedFocusBase
>()

const getFocusBase = (
  nodes: readonly FocusProjectionNode[],
): CachedFocusBase => {
  let cached = focusBaseCache.get(nodes)
  if (cached) return cached
  const len = nodes.length
  const dimmedBlocks = new Array<MarkdownEditorFocusBlock>(len)
  for (let i = 0; i < len; i += 1) {
    const node = nodes[i]!
    dimmedBlocks[i] = Object.freeze({
      id: node.id,
      kind: node.kind,
      sourceRange: Object.freeze([
        node.rawRange.start,
        node.rawRange.end,
      ] as const),
      active: false,
      dimmed: true,
      exempt: false,
    })
  }
  cached = {
    dimmedBlocks: Object.freeze(dimmedBlocks),
    lastKey: '',
    lastState: null,
  }
  focusBaseCache.set(nodes, cached)
  return cached
}

const FOCUS_PRESENTATION = /*#__PURE__*/ Object.freeze({
  dimmedOpacity: 0.72,
  blur: false as const,
  hidden: false as const,
  mask: false as const,
})

// 2-slot cache for createMarkdownFocusSegments base dimmed+gap segments
interface FocusSegBaseCache {
  source: string
  orderedBlocks: readonly MarkdownEditorFocusBlock[]
  baseSegments: readonly MarkdownEditorFocusSegment[]
  blockToSegIdx: Int32Array
  blockRangeSig: number
}
const focusSegCache: FocusSegBaseCache[] = []
let focusSegCacheSlot = 0

interface TypewriterLineCache {
  source: string
  inlineSize: number
  lineStarts: number[]
  prefixVisualLines: number[]
  lineCount: number
}

const typewriterLineCacheMap = /*#__PURE__*/ new WeakMap<
  MarkdownEditorSourceAnchorPrefix,
  TypewriterLineCache
>()

export interface MarkdownEditorFocusSegment {
  readonly key: string
  readonly nodeId?: string
  readonly text: string
  readonly dimmed: boolean
  readonly exempt: boolean
}

/**
 * Projects Focus presentation over the source without changing the editor's
 * reading order, selection owner, or underlying value.
 */
export const createMarkdownFocusSegments = (
  source: string,
  state: MarkdownEditorFocusState,
): readonly MarkdownEditorFocusSegment[] => {
  if (!state.enabled || state.blocks.length === 0) {
    return Object.freeze([
      Object.freeze({
        key: 'document',
        text: source,
        dimmed: false,
        exempt: false,
      }),
    ])
  }

  let blocksSorted = true
  const blocksLen = state.blocks.length
  let rangeSig = blocksLen | 0
  for (let i = 0; i < blocksLen; i += 1) {
    const b = state.blocks[i]!
    const s = b.sourceRange[0]
    const e = b.sourceRange[1]
    if (i > 0 && s < state.blocks[i - 1]!.sourceRange[0]) {
      blocksSorted = false
    }
    rangeSig = Math.imul(rangeSig ^ s, 16777619) ^ e
  }
  const ordered = blocksSorted
    ? state.blocks
    : [...state.blocks].sort(
        (left, right) => left.sourceRange[0] - right.sourceRange[0],
      )

  // Fast incremental patch path: reuse cached dimmed+gap segments for unchanged source & block layout
  let cachedSeg: FocusSegBaseCache | undefined
  for (let c = 0; c < focusSegCache.length; c += 1) {
    const entry = focusSegCache[c]!
    if (
      entry.source === source &&
      entry.blockRangeSig === rangeSig &&
      entry.orderedBlocks.length === ordered.length
    ) {
      let sameLayout = true
      for (let i = 0; i < ordered.length; i += 1) {
        const a = entry.orderedBlocks[i]!
        const b = ordered[i]!
        if (
          a.id !== b.id ||
          a.sourceRange[0] !== b.sourceRange[0] ||
          a.sourceRange[1] !== b.sourceRange[1]
        ) {
          sameLayout = false
          break
        }
      }
      if (sameLayout) {
        cachedSeg = entry
        break
      }
    }
  }

  if (!cachedSeg) {
    const baseSegments: MarkdownEditorFocusSegment[] = []
    const blockToSegIdx = new Int32Array(ordered.length).fill(-1)
    let offset = 0
    for (let i = 0; i < ordered.length; i += 1) {
      const block = ordered[i]!
      const start = Math.max(
        offset,
        Math.min(source.length, block.sourceRange[0]),
      )
      const end = Math.max(start, Math.min(source.length, block.sourceRange[1]))
      if (start > offset) {
        baseSegments.push(
          Object.freeze({
            key: `gap:${offset}:${start}`,
            text: source.slice(offset, start),
            dimmed: false,
            exempt: true,
          }),
        )
      }
      if (end > start) {
        blockToSegIdx[i] = baseSegments.length
        baseSegments.push(
          Object.freeze({
            key: block.id,
            nodeId: block.id,
            text: source.slice(start, end),
            dimmed: true,
            exempt: false,
          }),
        )
      }
      offset = Math.max(offset, end)
    }
    if (offset < source.length) {
      baseSegments.push(
        Object.freeze({
          key: `gap:${offset}:${source.length}`,
          text: source.slice(offset),
          dimmed: false,
          exempt: true,
        }),
      )
    }
    cachedSeg = {
      source,
      orderedBlocks: ordered,
      baseSegments,
      blockToSegIdx,
      blockRangeSig: rangeSig,
    }
    if (focusSegCache.length < 2) {
      focusSegCache.push(cachedSeg)
    } else {
      focusSegCache[focusSegCacheSlot] = cachedSeg
    }
    focusSegCacheSlot ^= 1
  }

  const out = cachedSeg.baseSegments.slice()
  const blockToSegIdx = cachedSeg.blockToSegIdx
  for (let i = 0; i < ordered.length; i += 1) {
    const block = ordered[i]!
    if (block.dimmed && !block.exempt) continue
    const segIdx = blockToSegIdx[i]!
    if (segIdx < 0) continue
    const baseSeg = out[segIdx]!
    out[segIdx] = Object.freeze({
      key: baseSeg.key,
      nodeId: baseSeg.nodeId,
      text: baseSeg.text,
      dimmed: block.dimmed,
      exempt: block.exempt,
    })
  }
  return Object.freeze(out)
}

export type MarkdownFocusMutationKind =
  | 'blur-hide'
  | 'dom-current-block'
  | 'selection-partial-dim'
  | 'ordinary-profile-observer'

export const evaluateMarkdownFocusMutations = (
  input: MarkdownEditorFocusInput,
) => {
  const authority = resolveFocusState(input)
  const same = (left: unknown, right: unknown) =>
    JSON.stringify(left) === JSON.stringify(right)
  const blurHideMutation = Object.freeze({
    ...authority,
    presentation: Object.freeze({
      dimmedOpacity: 0,
      blur: true,
      hidden: true,
      mask: true,
    }),
  })
  const firstBlock = authority.blocks[0]
  const domCurrentBlockMutation = Object.freeze({
    ...authority,
    activeBlockId: firstBlock?.id ?? null,
    activeBlockIds: Object.freeze(firstBlock ? [firstBlock.id] : []),
    blocks: Object.freeze(
      authority.blocks.map((block) =>
        Object.freeze({
          ...block,
          active: block.id === firstBlock?.id,
          dimmed: block.id !== firstBlock?.id && !block.exempt,
        }),
      ),
    ),
  })
  const selectionAnchor =
    input.selection?.direction === 'backward'
      ? input.selection.end
      : input.selection?.start
  const selectionPartialDimMutation =
    selectionAnchor === undefined
      ? authority
      : resolveFocusState({
          ...input,
          selection: {
            start: selectionAnchor,
            end: selectionAnchor,
            direction: 'none',
          },
        })
  const ordinaryProfileAuthority = resolveFocusState({
    ...input,
    editorProfile: 'markdown',
  })
  const ordinaryProfileObserverMutation = Object.freeze({
    ...ordinaryProfileAuthority,
    enabled: true,
    observerAttached: true,
  })
  const results = [
    ['blur-hide', same(authority, blurHideMutation)],
    ['dom-current-block', same(authority, domCurrentBlockMutation)],
    ['selection-partial-dim', same(authority, selectionPartialDimMutation)],
    [
      'ordinary-profile-observer',
      same(ordinaryProfileAuthority, ordinaryProfileObserverMutation),
    ],
  ] as const

  return Object.freeze({
    authority,
    mutations: Object.freeze([
      ...results.map(([kind, equivalent]) =>
        Object.freeze({ kind, equivalent, accepted: equivalent }),
      ),
    ]),
  })
}

export interface MarkdownEditorTypewriterScrollInput {
  readonly anchor?: MarkdownEditorTypewriterAnchor
  readonly caretSourceOffset: number
  readonly source: string
  readonly viewportHeight: number
  readonly lineHeight: number
  readonly stickyToolbarHeight?: number
  readonly safeAreaInsetTop?: number
  readonly safeAreaInsetBottom?: number
  readonly visualViewportHeight?: number
  readonly visualViewportOffsetTop?: number
  readonly sourceAnchorY?: number
  readonly reducedMotion?: boolean
}

export interface MarkdownEditorSourceAnchorLayoutInput {
  readonly caretSourceOffset: number
  readonly inlineSize: number
  readonly lineHeight: number
  readonly measureTextWidth: (text: string) => number
  readonly paddingBlockStart?: number
  readonly source: string
}

export interface MarkdownEditorSourceAnchorPrefix {
  source: string
  inlineSize: number
  visualLine: number
}

const writingAidsWordSegmenter = /*#__PURE__*/ (() =>
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'word' })
    : null)()
const writingAidsGraphemeSegmenter = /*#__PURE__*/ (() =>
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null)()
const WHITESPACE_ONLY_RE = /^\s+$/u

const isAsciiLine = (line: string): boolean => {
  for (let i = 0; i < line.length; i += 1) {
    if (line.charCodeAt(i) > 0x7f) return false
  }
  return true
}

const isAsciiSpace = (c: number) => c === 32 || c === 9 || c === 13 || c === 10
const isAsciiWordChar = (c: number) =>
  (c >= 48 && c <= 57) ||
  (c >= 65 && c <= 90) ||
  (c >= 97 && c <= 122) ||
  c === 95

const wrappedSourceLineCount = (
  line: string,
  inlineSize: number,
  measureTextWidth: (text: string) => number,
) => {
  if (!line) return 1
  // Fast path: if the entire line fits on one row, skip word & grapheme segmentation completely!
  if (measureTextWidth(line) <= inlineSize) return 1
  let lines = 1
  let occupied = 0
  const appendMeasured = (text: string, width: number, isWs: boolean) => {
    if (occupied > 0 && occupied + width > inlineSize) {
      lines += 1
      occupied = isWs ? 0 : width
      return
    }
    occupied += width
  }
  // ASCII fast path: mirrors Intl.Segmenter word boundaries without iterator/object allocations
  if (isAsciiLine(line)) {
    const len = line.length
    let i = 0
    while (i < len) {
      const c0 = line.charCodeAt(i)
      let end = i + 1
      let isWs = false
      if (isAsciiSpace(c0)) {
        isWs = true
        while (end < len && isAsciiSpace(line.charCodeAt(end))) end += 1
      } else if (isAsciiWordChar(c0)) {
        while (end < len && isAsciiWordChar(line.charCodeAt(end))) end += 1
      }
      const word = line.slice(i, end)
      const wordWidth = measureTextWidth(word)
      if (wordWidth <= inlineSize) {
        appendMeasured(word, wordWidth, isWs)
      } else {
        for (let k = i; k < end; k += 1) {
          const ch = line.charAt(k)
          appendMeasured(ch, measureTextWidth(ch), isWs)
        }
      }
      i = end
    }
    return lines
  }
  const words = writingAidsWordSegmenter
    ? writingAidsWordSegmenter.segment(line)
    : null
  if (words) {
    for (const part of words) {
      const word = part.segment
      const wordWidth = measureTextWidth(word)
      if (wordWidth <= inlineSize) {
        appendMeasured(word, wordWidth, WHITESPACE_ONLY_RE.test(word))
        continue
      }
      for (const g of writingAidsGraphemeSegmenter!.segment(word)) {
        appendMeasured(
          g.segment,
          measureTextWidth(g.segment),
          WHITESPACE_ONLY_RE.test(g.segment),
        )
      }
    }
  } else {
    for (const ch of line) {
      appendMeasured(ch, measureTextWidth(ch), WHITESPACE_ONLY_RE.test(ch))
    }
  }
  return lines
}

// 2-slot stateless fallback cache when callers omit `prefix`
interface StatelessTypewriterCache extends TypewriterLineCache {
  measureFn: (text: string) => number
}
const statelessTypewriterCache: StatelessTypewriterCache[] = []
let statelessTypewriterSlot = 0

export const calculateMarkdownSourceAnchorY = (
  input: MarkdownEditorSourceAnchorLayoutInput,
  prefix?: MarkdownEditorSourceAnchorPrefix,
) => {
  const inlineSize = Math.max(1, input.inlineSize)
  const source = input.source
  const caretEnd = Math.max(0, Math.min(input.caretSourceOffset, source.length))

  if (prefix) {
    let cache = typewriterLineCacheMap.get(prefix)
    if (
      !cache ||
      cache.inlineSize !== inlineSize ||
      prefix.inlineSize !== inlineSize
    ) {
      cache = {
        source,
        inlineSize,
        lineStarts: [0],
        prefixVisualLines: [0],
        lineCount: 1,
      }
      typewriterLineCacheMap.set(prefix, cache)
    } else if (cache.source !== source) {
      // Find first differing character offset to retain all unmodified complete lines before it
      const prev = cache.source
      const minLen = prev.length < source.length ? prev.length : source.length
      let diffPos = 0
      while (diffPos < minLen && prev.charCodeAt(diffPos) === source.charCodeAt(diffPos)) {
        diffPos += 1
      }
      let lo = 0
      let hi = cache.lineCount - 1
      while (lo < hi) {
        const mid = (lo + hi + 1) >>> 1
        if (cache.lineStarts[mid]! <= diffPos) lo = mid
        else hi = mid - 1
      }
      cache.lineStarts.length = lo + 1
      cache.prefixVisualLines.length = lo + 1
      cache.lineCount = lo + 1
      cache.source = source
    }

    const lineStarts = cache.lineStarts
    const prefixVisualLines = cache.prefixVisualLines
    const lastCachedLineStart = lineStarts[cache.lineCount - 1]!

    if (caretEnd <= lastCachedLineStart) {
      // O(log L) upward/random caret move fast path: zero re-measurement of preceding lines!
      let lo = 0
      let hi = cache.lineCount - 1
      while (lo < hi) {
        const mid = (lo + hi + 1) >>> 1
        if (lineStarts[mid]! <= caretEnd) lo = mid
        else hi = mid - 1
      }
      const lineStart = lineStarts[lo]!
      const baseVisualLine = prefixVisualLines[lo]!
      const partialWrapped = wrappedSourceLineCount(
        source.slice(lineStart, caretEnd),
        inlineSize,
        input.measureTextWidth,
      )
      prefix.source = lineStart === 0 ? '' : source.slice(0, lineStart)
      prefix.inlineSize = inlineSize
      prefix.visualLine = baseVisualLine
      return (
        (input.paddingBlockStart ?? 0) +
        (baseVisualLine + partialWrapped - 1) * input.lineHeight
      )
    }

    // Extend cache forward from lastCachedLineStart up to caretEnd
    let visualLine = prefixVisualLines[cache.lineCount - 1]!
    let lineStart = lastCachedLineStart
    while (lineStart <= caretEnd) {
      const nl = source.indexOf('\n', lineStart)
      const isLast = nl === -1 || nl >= caretEnd
      const lineEnd = isLast ? caretEnd : nl
      const wrapped = wrappedSourceLineCount(
        source.slice(lineStart, lineEnd),
        inlineSize,
        input.measureTextWidth,
      )
      if (isLast) {
        prefix.source = lineStart === 0 ? '' : source.slice(0, lineStart)
        prefix.inlineSize = inlineSize
        prefix.visualLine = visualLine
        visualLine += wrapped - 1
        break
      }
      visualLine += wrapped
      lineStart = nl + 1
      lineStarts.push(lineStart)
      prefixVisualLines.push(visualLine)
      cache.lineCount += 1
    }
    return (input.paddingBlockStart ?? 0) + visualLine * input.lineHeight
  }

  // Stateless fallback: reuse 2-slot cache keyed by exact (source, inlineSize, measureTextWidth)
  let sCache: StatelessTypewriterCache | undefined
  for (let i = 0; i < statelessTypewriterCache.length; i += 1) {
    const entry = statelessTypewriterCache[i]!
    if (
      entry.source === source &&
      entry.inlineSize === inlineSize &&
      entry.measureFn === input.measureTextWidth
    ) {
      sCache = entry
      break
    }
  }
  if (!sCache) {
    sCache = {
      source,
      inlineSize,
      measureFn: input.measureTextWidth,
      lineStarts: [0],
      prefixVisualLines: [0],
      lineCount: 1,
    }
    if (statelessTypewriterCache.length < 2) {
      statelessTypewriterCache.push(sCache)
    } else {
      statelessTypewriterCache[statelessTypewriterSlot] = sCache
    }
    statelessTypewriterSlot ^= 1
  }

  const lineStarts = sCache.lineStarts
  const prefixVisualLines = sCache.prefixVisualLines
  const lastCachedLineStart = lineStarts[sCache.lineCount - 1]!

  if (caretEnd <= lastCachedLineStart) {
    let lo = 0
    let hi = sCache.lineCount - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1
      if (lineStarts[mid]! <= caretEnd) lo = mid
      else hi = mid - 1
    }
    const lineStart = lineStarts[lo]!
    const baseVisualLine = prefixVisualLines[lo]!
    const partialWrapped = wrappedSourceLineCount(
      source.slice(lineStart, caretEnd),
      inlineSize,
      input.measureTextWidth,
    )
    return (
      (input.paddingBlockStart ?? 0) +
      (baseVisualLine + partialWrapped - 1) * input.lineHeight
    )
  }

  let visualLine = prefixVisualLines[sCache.lineCount - 1]!
  let lineStart = lastCachedLineStart
  while (lineStart <= caretEnd) {
    const nl = source.indexOf('\n', lineStart)
    const isLast = nl === -1 || nl >= caretEnd
    const lineEnd = isLast ? caretEnd : nl
    const wrapped = wrappedSourceLineCount(
      source.slice(lineStart, lineEnd),
      inlineSize,
      input.measureTextWidth,
    )
    if (isLast) {
      visualLine += wrapped - 1
      break
    }
    visualLine += wrapped
    lineStart = nl + 1
    lineStarts.push(lineStart)
    prefixVisualLines.push(visualLine)
    sCache.lineCount += 1
  }
  return (input.paddingBlockStart ?? 0) + visualLine * input.lineHeight
}

export interface MarkdownEditorTypewriterScrollResult {
  readonly scrollTop: number
  readonly anchorRatio: number
  readonly caretLine: number
  readonly targetOffsetInViewport: number
  readonly smooth: boolean
}

export const calculateTypewriterScrollTarget = (
  input: MarkdownEditorTypewriterScrollInput,
): MarkdownEditorTypewriterScrollResult => {
  const limit = Math.max(0, Math.min(input.caretSourceOffset, input.source.length))
  let caretLine = 0
  let pos = input.source.indexOf('\n')
  while (pos !== -1 && pos < limit) {
    caretLine += 1
    pos = input.source.indexOf('\n', pos + 1)
  }
  const caretY = input.sourceAnchorY ?? caretLine * input.lineHeight

  const effectiveViewportHeight =
    input.visualViewportHeight &&
    input.visualViewportHeight < input.viewportHeight
      ? input.visualViewportHeight
      : input.viewportHeight

  const toolbar = input.stickyToolbarHeight ?? 0
  const viewportOffset = input.visualViewportOffsetTop ?? 0
  const safeTop = input.safeAreaInsetTop ?? 0
  const safeBottom = input.safeAreaInsetBottom ?? 0
  const usableHeight = Math.max(
    100,
    effectiveViewportHeight - toolbar - safeTop - safeBottom,
  )

  const anchorRatio = input.anchor === 'center' ? 0.5 : 1 / 3
  const targetOffsetInViewport =
    viewportOffset + toolbar + safeTop + usableHeight * anchorRatio

  const scrollTop = Math.max(0, Math.round(caretY - targetOffsetInViewport))
  const smooth = input.reducedMotion !== true

  return Object.freeze({
    scrollTop,
    anchorRatio,
    caretLine,
    targetOffsetInViewport: Math.round(targetOffsetInViewport),
    smooth,
  })
}

export type MarkdownTypewriterMutationKind =
  | 'center-default'
  | 'selection-change-recenter'
  | 'dom-anchor'
  | 'scroll-stealing'
  | 'reduced-smooth-motion'

export const evaluateMarkdownTypewriterMutations = (
  options?: MarkdownEditorWritingAidsOptions,
) => {
  const resolved = resolveWritingAids(options)
  const controller = createWritingAidsController(options)

  const defaultResolved = resolveWritingAids()
  const centerDefaultEquivalent = defaultResolved.typewriterAnchor === 'center'

  const selResult = controller.handleSelectionChange()
  const selectionChangeRecenterEquivalent =
    (selResult as { scroll?: boolean }).scroll === true

  const sourceAnchor = calculateTypewriterScrollTarget({
    anchor: resolved.typewriterAnchor,
    caretSourceOffset: 12,
    lineHeight: 20,
    source: 'first\nsecond\nthird',
    viewportHeight: 600,
  })
  const domAnchorMutation = calculateTypewriterScrollTarget({
    anchor: resolved.typewriterAnchor,
    caretSourceOffset: 12,
    lineHeight: 20,
    source: 'first\nsecond\nthird',
    sourceAnchorY: 480,
    viewportHeight: 600,
  })
  const domAnchorEquivalent =
    JSON.stringify(sourceAnchor) === JSON.stringify(domAnchorMutation)

  controller.handleUserScroll()
  const suspendedState = controller.state
  const scrollStealingEquivalent = suspendedState !== 'user-scroll-suspended'

  const reducedController = createWritingAidsController({
    ...options,
    reducedMotion: true,
  } as MarkdownEditorWritingAidsOptions & Readonly<Record<string, unknown>>)
  const reducedResult = reducedController.handleInput()
  const reducedSmoothMotionEquivalent =
    (reducedResult as { smooth?: boolean }).smooth === true

  return Object.freeze({
    resolved,
    mutations: Object.freeze([
      Object.freeze({
        kind: 'center-default' as const,
        equivalent: centerDefaultEquivalent,
        accepted: centerDefaultEquivalent,
      }),
      Object.freeze({
        kind: 'selection-change-recenter' as const,
        equivalent: selectionChangeRecenterEquivalent,
        accepted: selectionChangeRecenterEquivalent,
      }),
      Object.freeze({
        kind: 'dom-anchor' as const,
        equivalent: domAnchorEquivalent,
        accepted: domAnchorEquivalent,
      }),
      Object.freeze({
        kind: 'scroll-stealing' as const,
        equivalent: scrollStealingEquivalent,
        accepted: scrollStealingEquivalent,
      }),
      Object.freeze({
        kind: 'reduced-smooth-motion' as const,
        equivalent: reducedSmoothMotionEquivalent,
        accepted: reducedSmoothMotionEquivalent,
      }),
    ]),
  })
}

export type MarkdownWritingAidsAcceptanceMutationKind =
  | 'center-default'
  | 'blur-focus'
  | 'scroll-loop'
  | 'stale-epoch-task'
  | 'screen-reader-caret-stealing'

/**
 * Combined #441 acceptance fixture: kills the cross-mode mutants that the
 * per-mode evaluators (#439 Focus, #440 Typewriter) do not cover alone.
 */
export const evaluateMarkdownWritingAidsAcceptanceMutations = (
  focusInput: MarkdownEditorFocusInput,
  options?: MarkdownEditorWritingAidsOptions,
) => {
  const resolved = resolveWritingAids(options)
  const focusAuthority = resolveFocusState(focusInput)
  const same = (left: unknown, right: unknown) =>
    JSON.stringify(left) === JSON.stringify(right)

  const centerDefaultEquivalent =
    resolveWritingAids().typewriterAnchor === 'center'

  const blurFocusMutation = Object.freeze({
    ...focusAuthority,
    presentation: Object.freeze({
      dimmedOpacity: 0,
      blur: true,
      hidden: true,
      mask: true,
    }),
  })
  const blurFocusEquivalent = same(focusAuthority, blurFocusMutation)

  const loopController = createWritingAidsController({
    ...options,
    typewriter: true,
    typewriterAnchor: resolved.typewriterAnchor,
  })
  loopController.handleInput()
  const loopSuspend = loopController.handleUserScroll() as {
    scroll?: boolean
  }
  const loopEcho = loopController.handleAsyncLayoutChange() as {
    scroll?: boolean
  }
  const scrollLoopEquivalent =
    loopSuspend.scroll === true ||
    loopEcho.scroll === true ||
    loopController.state !== 'user-scroll-suspended'

  const epochController = createWritingAidsController({
    ...options,
    typewriter: true,
    documentIdentity: 'document-a',
    documentEpoch: 1,
    revision: 3,
    projection: {
      currentBlock: { id: 'block-a', sourceRange: [0, 4] },
      caretAnchor: { blockId: 'block-a', sourceOffset: 1 },
    },
  })
  epochController.handleInput()
  epochController.updateDocument({
    documentIdentity: 'document-b',
    documentEpoch: 2,
    revision: 3,
  })
  const staleTask = epochController.handleAsyncLayoutChange() as {
    scroll?: boolean
  }
  const staleEpochTaskEquivalent =
    staleTask.scroll === true ||
    epochController.state !== 'idle' ||
    epochController.currentBlock !== null

  const screenReaderTargetId =
    focusInput.exemptions?.screenReaderBrowseTargetId ?? null
  const screenReaderController = createWritingAidsController({
    ...options,
    typewriter: true,
  })
  const screenReaderSelection = screenReaderController.handleSelectionChange() as {
    scroll?: boolean
  }
  const screenReaderBlock = screenReaderTargetId
    ? focusAuthority.blocks.find((block) => block.id === screenReaderTargetId)
    : undefined
  const screenReaderCaretStealingEquivalent =
    screenReaderSelection.scroll === true ||
    (screenReaderTargetId !== null &&
      (!screenReaderBlock || screenReaderBlock.dimmed))

  return Object.freeze({
    resolved,
    focusAuthority,
    mutations: Object.freeze(
      (
        [
          ['center-default', centerDefaultEquivalent],
          ['blur-focus', blurFocusEquivalent],
          ['scroll-loop', scrollLoopEquivalent],
          ['stale-epoch-task', staleEpochTaskEquivalent],
          [
            'screen-reader-caret-stealing',
            screenReaderCaretStealingEquivalent,
          ],
        ] as [MarkdownWritingAidsAcceptanceMutationKind, boolean][]
      ).map(([kind, equivalent]) =>
        Object.freeze({ kind, equivalent, accepted: equivalent }),
      ),
    ),
  })
}

export interface MarkdownEditorWritingAidsController {
  readonly options: MarkdownEditorResolvedWritingAids
  readonly state: MarkdownEditorWritingAidsState
  readonly suspendReason?: MarkdownEditorWritingAidsSuspendReason
  input(): MarkdownEditorWritingAidsState
  navigate(): MarkdownEditorWritingAidsState
  resume(): MarkdownEditorWritingAidsState
  suspend(
    reason: MarkdownEditorWritingAidsSuspendReason,
  ): MarkdownEditorWritingAidsState
  readonly currentBlock?: Readonly<Record<string, unknown>> | null
  readonly caretAnchor?: Readonly<Record<string, unknown>> | null
  readonly focusState?: MarkdownEditorFocusState
  calculateScroll(
    input: MarkdownEditorTypewriterScrollInput,
  ): MarkdownEditorTypewriterScrollResult
  handleUserScroll(): Readonly<Record<string, unknown>>
  handleSelectionChange(): Readonly<Record<string, unknown>>
  handleInput(): Readonly<Record<string, unknown>>
  handleExplicitNavigation(): Readonly<Record<string, unknown>>
  handleNavigation(): Readonly<Record<string, unknown>>
  handleCompositionStart(): Readonly<Record<string, unknown>>
  handleCompositionEnd(): Readonly<Record<string, unknown>>
  handleSelectionDragStart(): Readonly<Record<string, unknown>>
  handleSelectionDragEnd(): Readonly<Record<string, unknown>>
  handleProjectionChange(): Readonly<Record<string, unknown>>
  handleAsyncLayoutChange(): Readonly<Record<string, unknown>>
  updateDocument(document?: Readonly<Record<string, unknown>>): void
}

const sameDocumentValue = (left: unknown, right: unknown) => {
  if (left === right) return true
  if (left && right && typeof left === 'object' && typeof right === 'object') {
    const a = left as Readonly<Record<string, unknown>>
    const b = right as Readonly<Record<string, unknown>>
    return a.id === b.id && a.epoch === b.epoch
  }
  return false
}

export const createWritingAidsController = (
  options?:
    | MarkdownEditorWritingAidsOptions
    | (MarkdownEditorWritingAidsOptions & Readonly<Record<string, unknown>>),
): MarkdownEditorWritingAidsController => {
  let resolved = resolveWritingAids(options)
  let state: MarkdownEditorWritingAidsState = 'idle'
  let suspendReason: MarkdownEditorWritingAidsSuspendReason | undefined
  let documentState: Readonly<Record<string, unknown>> =
    (options as Readonly<Record<string, unknown>> | undefined) ??
    Object.freeze({})
  const readProjection = () =>
    documentState.projection as Readonly<Record<string, unknown>> | undefined
  const readCurrentBlock = () => {
    const projection = readProjection()
    return (documentState.currentBlock ??
      projection?.currentBlock ??
      projection?.block) as Readonly<Record<string, unknown>> | undefined
  }
  const readCaretAnchor = () => {
    const projection = readProjection()
    return (documentState.caretAnchor ??
      projection?.caretAnchor ??
      projection?.viewportAnchor) as
      | Readonly<Record<string, unknown>>
      | undefined
  }
  let currentBlock: Readonly<Record<string, unknown>> | null | undefined =
    readCurrentBlock()
  let caretAnchor: Readonly<Record<string, unknown>> | null | undefined =
    readCaretAnchor() ??
    (typeof currentBlock?.id === 'string'
      ? Object.freeze({ blockId: currentBlock.id })
      : undefined)
  const reducedMotion = () => documentState.reducedMotion === true
  const response = (scroll: boolean) =>
    Object.freeze({
      scroll,
      smooth: scroll && !reducedMotion(),
      state,
      suspendReason,
    })

  const controller: MarkdownEditorWritingAidsController = {
    get options() {
      return resolved
    },
    get state() {
      return state
    },
    get suspendReason() {
      return suspendReason
    },
    get currentBlock() {
      return currentBlock
    },
    get caretAnchor() {
      return caretAnchor
    },
    get focusState() {
      const projection = readProjection()
      return resolveFocusState({
        writingAids: resolved,
        source:
          typeof documentState.source === 'string' ? documentState.source : '',
        projection: projection as MarkdownEditorFocusInput['projection'],
        selection:
          documentState.selection as MarkdownEditorFocusInput['selection'],
        editorProfile:
          typeof documentState.editorProfile === 'string'
            ? documentState.editorProfile
            : 'markdown',
        readonly: documentState.readonly === true,
        disabled: documentState.disabled === true,
        mode:
          typeof documentState.mode === 'string'
            ? documentState.mode
            : undefined,
        exemptions: documentState.focusExemptions as
          | MarkdownEditorFocusExemptions
          | undefined,
      })
    },
    calculateScroll(scrollInput) {
      return calculateTypewriterScrollTarget({
        ...scrollInput,
        anchor: resolved.typewriterAnchor,
        reducedMotion: scrollInput.reducedMotion ?? reducedMotion(),
      })
    },
    input() {
      state = suspendReason ? 'restoring' : 'input-driven'
      suspendReason = undefined
      return state
    },
    navigate() {
      state = 'explicit-navigation'
      suspendReason = undefined
      return state
    },
    resume() {
      state = 'restoring'
      suspendReason = undefined
      return state
    },
    suspend(reason) {
      suspendReason = reason
      state = `${reason}-suspended` as MarkdownEditorWritingAidsState
      return state
    },
    handleUserScroll() {
      this.suspend('user-scroll')
      return response(false)
    },
    handleSelectionChange() {
      return response(false)
    },
    handleInput() {
      if (suspendReason) {
        state = 'restoring'
        suspendReason = undefined
        return response(false)
      }
      state = 'input-driven'
      return response(true)
    },
    handleExplicitNavigation() {
      state = 'explicit-navigation'
      suspendReason = undefined
      return response(true)
    },
    handleNavigation() {
      state = 'explicit-navigation'
      suspendReason = undefined
      return response(true)
    },
    handleCompositionStart() {
      this.suspend('composition')
      return response(false)
    },
    handleCompositionEnd() {
      if (suspendReason === 'composition') {
        state = 'idle'
        suspendReason = undefined
      }
      return response(false)
    },
    handleSelectionDragStart() {
      this.suspend('selection-drag')
      return response(false)
    },
    handleSelectionDragEnd() {
      if (suspendReason === 'selection-drag') {
        state = 'idle'
        suspendReason = undefined
      }
      return response(false)
    },
    handleProjectionChange() {
      return response(false)
    },
    handleAsyncLayoutChange() {
      const mayRestore =
        resolved.typewriter &&
        !suspendReason &&
        (state === 'input-driven' ||
          state === 'explicit-navigation')
      return response(mayRestore)
    },
    updateDocument(document = Object.freeze({})) {
      const previousIdentity = documentState.documentIdentity
      const previousEpoch = documentState.documentEpoch
      documentState = Object.freeze({ ...documentState, ...document })
      if (Object.hasOwn(document, 'writingAids')) {
        resolved = resolveWritingAids({
          writingAids: document.writingAids,
        } as MarkdownEditorWritingAidsOptions &
          Readonly<Record<string, unknown>>)
      }
      const identityChanged =
        (document.documentIdentity !== undefined &&
          !sameDocumentValue(document.documentIdentity, previousIdentity)) ||
        (document.documentEpoch !== undefined &&
          document.documentEpoch !== previousEpoch)
      if (identityChanged) {
        state = 'idle'
        suspendReason = undefined
      }
      currentBlock = readCurrentBlock() ?? null
      caretAnchor =
        readCaretAnchor() ??
        (typeof currentBlock?.id === 'string'
          ? Object.freeze({ blockId: currentBlock.id })
          : null)
      if (identityChanged && !document.projection && !document.currentBlock) {
        currentBlock = null
        caretAnchor = null
      }
    },
  }

  return controller
}
