import {
  type MarkdownAnchorMap,
  type MarkdownStableProjection,
  type MarkdownStableSyntaxNode,
} from '@fsusui/wasm/markdown-runtime'
import type { MarkdownEditorMode } from './markdown-editor-live-contract'
import {
  findNarrowestMarkdownSyntaxNodeAtOffset,
  getMarkdownSyntaxPrefixMaxEnd,
} from './markdown-editor-syntax'
import type {
  MarkdownEditorDocumentIdentity,
  MarkdownEditorSelection,
  MarkdownEditorTransaction,
} from './markdown-editor-transaction'

export type MarkdownSpellcheckMode = 'auto' | 'enabled' | 'disabled'

export type MarkdownNativeWritingToolsMode = 'auto' | 'disabled'

export type MarkdownLanguageToolStatus =
  | 'supported'
  | 'degraded'
  | 'unavailable'

export type MarkdownLanguageToolReason =
  | 'unsupported-platform'
  | 'disabled'
  | 'readonly'
  | 'preview'
  | 'composition-active'
  | 'code-block'
  | 'url'
  | 'atomic-node'
  | 'hidden-marker'
  | 'nested-syntax'
  | 'stale-document'
  | 'stale-projection'
  | 'stale-revision'
  | 'stale-selection'
  | 'stale-session'
  | 'invalid-range'
  | 'projection-unavailable'
  | 'session-required'
  | 'session-kind-conflict'
  | 'dom-authority-rejected'
  | 'full-source-rejected'

export interface MarkdownLanguageToolConfig {
  readonly autocorrect?: boolean
  readonly dictation?: boolean
  readonly lang?: string
  readonly nativeWritingTools?: MarkdownNativeWritingToolsMode
  readonly spellcheck?: MarkdownSpellcheckMode | boolean
}

export interface MarkdownLanguageToolCapability {
  readonly autocorrect: boolean
  readonly dictation: boolean
  readonly lang?: string
  readonly nativeWritingTools: MarkdownNativeWritingToolsMode
  readonly reason?: MarkdownLanguageToolReason
  readonly spellcheck: boolean
  readonly spellcheckMode: MarkdownSpellcheckMode
  readonly status: MarkdownLanguageToolStatus
}

export type MarkdownLanguageToolSessionKind =
  | 'spellcheck'
  | 'autocorrect'
  | 'dictation'
  | 'writing-tools'
  | 'context-menu'

export interface MarkdownLanguageToolSession {
  readonly active: boolean
  readonly documentIdentity: MarkdownEditorDocumentIdentity
  readonly id: string
  readonly kind: MarkdownLanguageToolSessionKind
  readonly revision: number
  readonly selection: MarkdownEditorSelection
  readonly timestamp: number
}

export interface MarkdownLanguageToolCommitInput {
  readonly anchorMap: MarkdownAnchorMap
  readonly currentDocumentIdentity: MarkdownEditorDocumentIdentity
  readonly currentRevision: number
  readonly currentSelection: MarkdownEditorSelection
  readonly documentIdentity: MarkdownEditorDocumentIdentity
  readonly from: number
  readonly insert: string
  readonly isComposing?: boolean
  readonly kind: MarkdownLanguageToolSessionKind
  readonly projection: MarkdownStableProjection
  readonly projectionRevision: number
  readonly rawHtml?: string
  readonly revision: number
  readonly session: MarkdownLanguageToolSession
  readonly source: string
  readonly to: number
}

export interface MarkdownLanguageToolCommitResult {
  readonly accepted: boolean
  readonly reason?: MarkdownLanguageToolReason
  readonly session?: MarkdownLanguageToolSession
  readonly transaction?: MarkdownEditorTransaction
}

const ATOMIC_KINDS = new Set([
  'latex',
  'mermaid',
  'image',
  'embed',
  'caption',
  'anchor',
])

interface MarkdownLanguageProjectionRange {
  readonly end: number
  readonly start: number
}

type MarkdownLanguageProjectionNode = MarkdownStableSyntaxNode & {
  readonly rawContentRanges?: readonly MarkdownLanguageProjectionRange[]
  readonly rawMarkerRanges?: readonly MarkdownLanguageProjectionRange[]
}

const containsOffset = (
  range: MarkdownLanguageProjectionRange,
  offset: number,
  sourceLength: number,
) =>
  range.start <= offset &&
  (offset < range.end || (offset === range.end && offset === sourceLength))

const overlapsRange = (
  range: MarkdownLanguageProjectionRange,
  from: number,
  to: number,
) =>
  from === to
    ? range.start <= from && from < range.end
    : range.start < to && from < range.end

const markerRangesOf = (node: MarkdownStableSyntaxNode) =>
  (node as MarkdownLanguageProjectionNode).rawMarkerRanges

const contentRangesOf = (node: MarkdownStableSyntaxNode) =>
  (node as MarkdownLanguageProjectionNode).rawContentRanges

const collectOverlappingNodes = (
  nodes: readonly MarkdownStableSyntaxNode[],
  from: number,
  to: number,
): MarkdownStableSyntaxNode[] => {
  const len = nodes.length
  if (len === 0) return []
  const prefixMaxEnd = getMarkdownSyntaxPrefixMaxEnd(nodes)
  if (prefixMaxEnd === null) {
    const out: MarkdownStableSyntaxNode[] = []
    for (let i = 0; i < len; i += 1) {
      const node = nodes[i]!
      if (overlapsRange(node.rawRange, from, to)) out.push(node)
    }
    return out
  }
  const collapsed = from === to
  // Upper bound: first node with rawRange.start > to (collapsed) or >= to (range)
  let lo = 0
  let hi = len
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    const start = nodes[mid]!.rawRange.start
    if (collapsed ? start <= from : start < to) lo = mid + 1
    else hi = mid
  }
  const out: MarkdownStableSyntaxNode[] = []
  for (let i = lo - 1; i >= 0; i -= 1) {
    if (prefixMaxEnd[i]! <= from) break
    const node = nodes[i]!
    if (overlapsRange(node.rawRange, from, to)) out.push(node)
  }
  return out
}

const protectedReasonForRange = (
  projection: MarkdownStableProjection,
  from: number,
  to: number,
): MarkdownLanguageToolReason | undefined => {
  const overlapping = collectOverlappingNodes(projection.nodes, from, to)
  for (let i = 0; i < overlapping.length; i += 1) {
    const node = overlapping[i]!
    if (node.presentation === 'live-atomic' || ATOMIC_KINDS.has(node.kind)) {
      return 'atomic-node'
    }
  }
  for (let i = 0; i < overlapping.length; i += 1) {
    const markers = markerRangesOf(overlapping[i]!)
    if (markers) {
      for (let j = 0; j < markers.length; j += 1) {
        if (overlapsRange(markers[j]!, from, to)) return 'hidden-marker'
      }
    }
  }
  for (let i = 0; i < overlapping.length; i += 1) {
    const node = overlapping[i]!
    if (node.kind === 'code') return 'code-block'
    if (node.kind === 'link' || node.kind === 'image') {
      const target = contentRangesOf(node)?.[1]
      if (!target || overlapsRange(target, from, to)) return 'url'
    }
  }
  if (from !== to && overlapping.length > 1) {
    let coveredBySingle = false
    for (let i = 0; i < overlapping.length; i += 1) {
      const range = overlapping[i]!.rawRange
      if (range.start <= from && to <= range.end) {
        coveredBySingle = true
        break
      }
    }
    if (!coveredBySingle) return 'nested-syntax'
  }
  return undefined
}

export interface MarkdownLanguageToolInput {
  readonly autocorrect?: boolean
  readonly dictation?: boolean
  readonly lang?: string
  readonly nativeWritingTools?: MarkdownNativeWritingToolsMode
  readonly reason?: MarkdownLanguageToolReason
  readonly spellcheck?: MarkdownSpellcheckMode | boolean
  readonly spellcheckMode?: MarkdownSpellcheckMode
  readonly status?: MarkdownLanguageToolStatus
}

export const resolveMarkdownLanguageToolCapability = (
  input: MarkdownLanguageToolInput = {},
): MarkdownLanguageToolCapability => {
  const rawSpellcheck = input.spellcheck ?? 'auto'
  const spellcheckMode: MarkdownSpellcheckMode =
    typeof rawSpellcheck === 'boolean'
      ? rawSpellcheck
        ? 'enabled'
        : 'disabled'
      : rawSpellcheck
  const spellcheck = spellcheckMode !== 'disabled'
  const nativeWritingTools: MarkdownNativeWritingToolsMode =
    input.nativeWritingTools ?? 'auto'
  const status: MarkdownLanguageToolStatus =
    input.status ?? (spellcheck ? 'supported' : 'unavailable')
  const reason = input.reason ?? (spellcheck ? undefined : 'disabled')

  return Object.freeze({
    autocorrect: input.autocorrect ?? spellcheck,
    dictation: input.dictation ?? spellcheck,
    lang: input.lang,
    nativeWritingTools,
    reason,
    spellcheck,
    spellcheckMode,
    status,
  })
}

let sessionCounter = 0

export const createMarkdownLanguageToolSession = (input: {
  readonly documentIdentity: MarkdownEditorDocumentIdentity
  readonly kind?: MarkdownLanguageToolSessionKind
  readonly revision: number
  readonly selection: MarkdownEditorSelection
  readonly timestamp?: number
}): MarkdownLanguageToolSession => {
  sessionCounter += 1
  const kind = input.kind ?? 'spellcheck'
  const id = `lang-session:${input.documentIdentity.id}:${input.documentIdentity.epoch}:${input.revision}:${kind}:${sessionCounter}`
  return Object.freeze({
    active: true,
    documentIdentity: Object.freeze({
      epoch: input.documentIdentity.epoch,
      id: input.documentIdentity.id,
    }),
    id,
    kind,
    revision: input.revision,
    selection: Object.freeze({
      direction: input.selection.direction ?? 'none',
      end: input.selection.end,
      start: input.selection.start,
    }),
    timestamp: input.timestamp ?? Date.now(),
  })
}

const planMarkdownLanguageToolReplacement = (
  from: number,
  to: number,
  insert: string,
  options?: {
    readonly documentIdentity?: MarkdownEditorDocumentIdentity
    readonly kind?: MarkdownLanguageToolSessionKind
    readonly revision?: number
    readonly session?: MarkdownLanguageToolSession
  },
): MarkdownEditorTransaction =>
  Object.freeze({
    changes: Object.freeze([{ from, insert, to }]),
    expectedRevision: options?.revision ?? options?.session?.revision,
    history: 'separate' as const,
    metadata: Object.freeze({
      kind: options?.kind ?? options?.session?.kind ?? 'spellcheck',
      languageTool: true,
      sessionId: options?.session?.id,
      sessionKind: options?.session?.kind,
    }),
    origin: 'input' as const,
    selection: Object.freeze({
      direction: 'none' as const,
      end: from + insert.length,
      start: from + insert.length,
    }),
  })

export const resolveMarkdownLanguageToolContextCapability = (input: {
  readonly config?: MarkdownLanguageToolConfig
  readonly disabled?: boolean
  readonly documentIdentity?: MarkdownEditorDocumentIdentity
  readonly isComposing?: boolean
  readonly mode?: MarkdownEditorMode
  readonly offset?: number
  readonly projection?: MarkdownStableProjection
  readonly readonly?: boolean
  readonly revision?: number
  readonly selection?: MarkdownEditorSelection
  readonly source: string
}): MarkdownLanguageToolCapability => {
  const base = resolveMarkdownLanguageToolCapability(input.config)
  if (input.disabled) {
    return Object.freeze({
      ...base,
      reason: 'disabled',
      spellcheck: false,
      status: 'unavailable',
    })
  }
  if (input.readonly) {
    return Object.freeze({
      ...base,
      reason: 'readonly',
      spellcheck: false,
      status: 'unavailable',
    })
  }
  if (input.mode === 'preview') {
    return Object.freeze({
      ...base,
      reason: 'preview',
      spellcheck: false,
      status: 'unavailable',
    })
  }
  if (input.isComposing) {
    return Object.freeze({
      ...base,
      reason: 'composition-active',
      spellcheck: false,
      status: 'degraded',
    })
  }
  if (base.spellcheckMode === 'disabled') {
    return Object.freeze({
      ...base,
      reason: 'disabled',
      spellcheck: false,
      status: 'unavailable',
    })
  }

  const offset = input.selection?.start ?? input.offset ?? 0
  const projection = input.projection
  if (!projection) {
    return Object.freeze({
      ...base,
      reason: 'projection-unavailable',
      spellcheck: false,
      status: 'degraded',
    })
  }
  if (
    input.documentIdentity &&
    (projection.documentIdentity.id !== input.documentIdentity.id ||
      projection.documentIdentity.epoch !== input.documentIdentity.epoch)
  ) {
    return Object.freeze({
      ...base,
      reason: 'stale-document',
      spellcheck: false,
      status: 'unavailable',
    })
  }

  const node = findNarrowestMarkdownSyntaxNodeAtOffset(
    projection.nodes,
    offset,
    (candidate) => containsOffset(candidate.rawRange, offset, input.source.length),
  )
  if (node) {
    const protectedReason = protectedReasonForRange(projection, offset, offset)
    if (protectedReason === 'hidden-marker') {
      return Object.freeze({
        ...base,
        reason: protectedReason,
        spellcheck: false,
        status: 'degraded',
      })
    }
    if (node.kind === 'code') {
      return Object.freeze({
        ...base,
        reason: 'code-block',
        spellcheck: false,
        status: 'degraded',
      })
    }
    if (ATOMIC_KINDS.has(node.kind)) {
      return Object.freeze({
        ...base,
        reason: 'atomic-node',
        spellcheck: false,
        status: 'degraded',
      })
    }
    if (protectedReason) {
      return Object.freeze({
        ...base,
        reason: protectedReason,
        spellcheck: false,
        status: 'degraded',
      })
    }
  }

  return Object.freeze({
    ...base,
    reason: undefined,
    spellcheck: true,
    status: 'supported',
  })
}

const sameDocumentIdentity = (
  left: MarkdownEditorDocumentIdentity,
  right: MarkdownEditorDocumentIdentity,
) => left.id === right.id && left.epoch === right.epoch

const sameSelection = (
  left: MarkdownEditorSelection,
  right: MarkdownEditorSelection,
) =>
  left.start === right.start &&
  left.end === right.end &&
  (left.direction ?? 'none') === (right.direction ?? 'none')

const isSplitSurrogateBoundary = (source: string, offset: number) => {
  if (offset <= 0 || offset >= source.length) return false
  const previous = source.charCodeAt(offset - 1)
  const next = source.charCodeAt(offset)
  return (
    previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff
  )
}

export const commitMarkdownLanguageToolMutation = (
  input: MarkdownLanguageToolCommitInput,
): MarkdownLanguageToolCommitResult => {
  if (input.isComposing) {
    return Object.freeze({
      accepted: false,
      reason: 'composition-active',
    })
  }

  if (input.rawHtml !== undefined) {
    return Object.freeze({
      accepted: false,
      reason: 'dom-authority-rejected',
    })
  }

  if (
    !Number.isInteger(input.from) ||
    !Number.isInteger(input.to) ||
    input.from < 0 ||
    input.to < input.from ||
    input.to > input.source.length ||
    isSplitSurrogateBoundary(input.source, input.from) ||
    isSplitSurrogateBoundary(input.source, input.to)
  ) {
    return Object.freeze({
      accepted: false,
      reason: 'invalid-range',
    })
  }

  if (
    input.from === 0 &&
    input.to === input.source.length &&
    input.source.length > 0 &&
    (input.kind === 'spellcheck' ||
      input.kind === 'autocorrect' ||
      input.kind === 'context-menu')
  ) {
    return Object.freeze({
      accepted: false,
      reason: 'full-source-rejected',
    })
  }

  if (
    !sameDocumentIdentity(
      input.currentDocumentIdentity,
      input.documentIdentity,
    ) ||
    !sameDocumentIdentity(
      input.session.documentIdentity,
      input.documentIdentity,
    ) ||
    !sameDocumentIdentity(
      input.projection.documentIdentity,
      input.documentIdentity,
    ) ||
    !sameDocumentIdentity(
      input.anchorMap.documentIdentity,
      input.documentIdentity,
    )
  ) {
    return Object.freeze({
      accepted: false,
      reason: 'stale-document',
    })
  }

  if (input.currentRevision !== input.revision) {
    return Object.freeze({
      accepted: false,
      reason: 'stale-revision',
    })
  }

  if (input.projectionRevision !== input.currentRevision) {
    return Object.freeze({
      accepted: false,
      reason: 'stale-projection',
    })
  }

  if (input.anchorMap.source !== input.source) {
    return Object.freeze({
      accepted: false,
      reason: 'stale-projection',
    })
  }

  if (!input.session.active || input.session.revision !== input.revision) {
    return Object.freeze({
      accepted: false,
      reason: 'stale-session',
    })
  }

  if (input.session.kind !== input.kind) {
    return Object.freeze({
      accepted: false,
      reason: 'session-kind-conflict',
    })
  }

  if (!sameSelection(input.currentSelection, input.session.selection)) {
    return Object.freeze({
      accepted: false,
      reason: 'stale-selection',
    })
  }

  try {
    const visual = input.anchorMap.sourceSelectionToVisual({
      anchor: input.from,
      focus: input.to,
    })
    const roundTrip = input.anchorMap.visualAnchorToSourceSelection(visual)
    if (roundTrip.anchor !== input.from || roundTrip.focus !== input.to) {
      return Object.freeze({
        accepted: false,
        reason: 'invalid-range',
      })
    }
  } catch {
    return Object.freeze({
      accepted: false,
      reason: 'invalid-range',
    })
  }

  const protectedReason = protectedReasonForRange(
    input.projection,
    input.from,
    input.to,
  )
  if (protectedReason) {
    return Object.freeze({
      accepted: false,
      reason: protectedReason,
    })
  }

  const transaction = planMarkdownLanguageToolReplacement(
    input.from,
    input.to,
    input.insert,
    {
      documentIdentity: input.documentIdentity,
      kind: input.kind,
      revision: input.revision,
      session: input.session,
    },
  )

  return Object.freeze({
    accepted: true,
    session: input.session,
    transaction,
  })
}
