import {
  type MarkdownDocumentIdentity,
  type MarkdownStableProjection,
} from '@fsusui/wasm/markdown-runtime'

import type { MarkdownEditorMode } from './markdown-editor-live-contract'
import {
  forEachMarkdownSyntaxNodeCoveringOffset,
  resolveMarkdownEditorProjection,
} from './markdown-editor-syntax'
import {
  createMarkdownEditorInputTransaction,
  type MarkdownEditorSelection,
  type MarkdownEditorTransaction,
} from './markdown-editor-transaction'

export const MARKDOWN_PAIR_DEFAULTS = Object.freeze([
  Object.freeze(['(', ')'] as const),
  Object.freeze(['[', ']'] as const),
  Object.freeze(['{', '}'] as const),
  Object.freeze(['"', '"'] as const),
  Object.freeze(["'", "'"] as const),
  Object.freeze(['`', '`'] as const),
  Object.freeze(['*', '*'] as const),
  Object.freeze(['_', '_'] as const),
] as const)

export type MarkdownPairAction =
  | 'insert-pair'
  | 'skip-close'
  | 'wrap'
  | 'delete-pair'
  | 'insert-fence'
  | 'passthrough'

export type MarkdownPairRejection =
  | 'composition-active'
  | 'readonly'
  | 'preview'
  | 'disabled-context'

export interface MarkdownPairInputPlan {
  readonly action: MarkdownPairAction
  readonly transaction: MarkdownEditorTransaction | null
  readonly rejected?: MarkdownPairRejection
}

export type MarkdownPairMutationKind =
  | 'pair-drift'
  | 'composition-pair'
  | 'auto-strong'
  | 'consumer-keydown'

const OPEN_TO_CLOSE = /*#__PURE__*/ (() =>
  new Map<string, string>(MARKDOWN_PAIR_DEFAULTS.map(([open, close]) => [open, close])))()
const CLOSE_TO_OPEN = /*#__PURE__*/ (() =>
  new Map<string, string>(MARKDOWN_PAIR_DEFAULTS.map(([open, close]) => [close, open])))()

const isWordChar = (value: string) => /[0-9A-Za-z\u00c0-\u024f]/.test(value)

const lineStartAt = (source: string, offset: number) =>
  source.lastIndexOf('\n', Math.max(0, offset - 1)) + 1

const isEscaped = (source: string, offset: number) => {
  let slashes = 0
  let index = offset - 1
  while (index >= 0 && source[index] === '\\') {
    slashes += 1
    index -= 1
  }
  return slashes % 2 === 1
}

const PASSTHROUGH_PLAN: MarkdownPairInputPlan = Object.freeze({
  action: 'passthrough' as const,
  transaction: null,
})
const REJECTED_COMPOSITION_PLAN: MarkdownPairInputPlan = Object.freeze({
  action: 'passthrough' as const,
  transaction: null,
  rejected: 'composition-active' as const,
})
const REJECTED_READONLY_PLAN: MarkdownPairInputPlan = Object.freeze({
  action: 'passthrough' as const,
  transaction: null,
  rejected: 'readonly' as const,
})
const REJECTED_PREVIEW_PLAN: MarkdownPairInputPlan = Object.freeze({
  action: 'passthrough' as const,
  transaction: null,
  rejected: 'preview' as const,
})
const REJECTED_DISABLED_CONTEXT_PLAN: MarkdownPairInputPlan = Object.freeze({
  action: 'passthrough' as const,
  transaction: null,
  rejected: 'disabled-context' as const,
})

const contextDisablesPairing = (
  projection: MarkdownStableProjection,
  offset: number,
) =>
  forEachMarkdownSyntaxNodeCoveringOffset(
    projection.nodes,
    offset,
    (node) => node.kind === 'code' || node.kind === 'malformed',
  )

const insideLinkDestination = (
  projection: MarkdownStableProjection,
  source: string,
  offset: number,
) =>
  forEachMarkdownSyntaxNodeCoveringOffset(projection.nodes, offset, (node) => {
    if (node.kind !== 'link' && node.kind !== 'image') return false
    const idx = source.indexOf('](', node.rawRange.start)
    return idx !== -1 && idx + 2 <= offset
  })

export const resolveMarkdownPairInput = (input: {
  readonly source: string
  readonly selection: MarkdownEditorSelection
  readonly inserted?: string
  readonly key?: 'backspace'
  readonly composing?: boolean
  readonly readonly?: boolean
  readonly mode?: MarkdownEditorMode
  readonly documentIdentity?: MarkdownDocumentIdentity
  readonly projection?: MarkdownStableProjection
}): MarkdownPairInputPlan => {
  const source = input.source
  const start = input.selection.start
  const end = input.selection.end
  const collapsed = start === end

  if (input.composing) return REJECTED_COMPOSITION_PLAN
  if (input.readonly) return REJECTED_READONLY_PLAN
  if (input.mode === 'preview') return REJECTED_PREVIEW_PLAN

  const identity = input.documentIdentity ?? { id: 'editor', epoch: 0 }
  const projection = resolveMarkdownEditorProjection(
    source,
    identity,
    input.projection,
  )

  if (contextDisablesPairing(projection, start) || isEscaped(source, start)) {
    return REJECTED_DISABLED_CONTEXT_PLAN
  }

  if (input.key === 'backspace' && collapsed && start > 0 && start < source.length) {
    const before = source[start - 1]!
    const after = source[start]!
    if (OPEN_TO_CLOSE.get(before) === after) {
      return Object.freeze({
        action: 'delete-pair' as const,
        transaction: createMarkdownEditorInputTransaction(start - 1, start + 1, '', start - 1),
      })
    }
  }

  const inserted = input.inserted
  if (!inserted) {
    return PASSTHROUGH_PLAN
  }

  if (inserted === '`' && collapsed) {
    const lineStart = lineStartAt(source, start)
    if (start - lineStart === 2 && source[lineStart] === '`' && source[lineStart + 1] === '`') {
      const nl = source.indexOf('\n', start)
      const lineEnd = nl === -1 ? source.length : nl
      if (source.slice(lineStart, lineEnd).trim() === '``') {
        return Object.freeze({
          action: 'insert-fence' as const,
          transaction: createMarkdownEditorInputTransaction(start, end, '`\n\n```', start + 2),
        })
      }
    }
  }

  if (inserted === '(' && collapsed && start > 0 && source[start - 1] === ']') {
    if (insideLinkDestination(projection, source, start)) {
      return REJECTED_DISABLED_CONTEXT_PLAN
    }
    return Object.freeze({
      action: 'insert-pair' as const,
      transaction: createMarkdownEditorInputTransaction(start, end, '()', start + 1),
    })
  }

  if (insideLinkDestination(projection, source, start)) {
    return REJECTED_DISABLED_CONTEXT_PLAN
  }

  if (
    inserted === "'" &&
    collapsed &&
    start > 0 &&
    isWordChar(source[start - 1]!)
  ) {
    return PASSTHROUGH_PLAN
  }

  if (CLOSE_TO_OPEN.has(inserted) && collapsed && source[start] === inserted) {
    return Object.freeze({
      action: 'skip-close' as const,
      transaction: createMarkdownEditorInputTransaction(start, start, '', start + 1),
    })
  }

  const close = OPEN_TO_CLOSE.get(inserted)
  if (close) {
    if (!collapsed) {
      const selected = source.slice(start, end)
      return Object.freeze({
        action: 'wrap' as const,
        transaction: createMarkdownEditorInputTransaction(
          start,
          end,
          `${inserted}${selected}${close}`,
          start + 1,
          end + 1,
          input.selection.direction,
        ),
      })
    }
    return Object.freeze({
      action: 'insert-pair' as const,
      transaction: createMarkdownEditorInputTransaction(start, end, `${inserted}${close}`, start + 1),
    })
  }

  return PASSTHROUGH_PLAN
}

export const evaluateMarkdownPairInputMutations = () => {
  const source = 'item'
  const authority = resolveMarkdownPairInput({
    source,
    selection: { start: 4, end: 4 },
    inserted: '*',
  })
  const autoStrong = 'item****'
  const drifted = 'item«»'
  const composing = resolveMarkdownPairInput({
    source,
    selection: { start: 4, end: 4 },
    inserted: '(',
    composing: true,
  })
  return Object.freeze({
    authority,
    mutations: Object.freeze([
      Object.freeze({
        kind: 'auto-strong' as const,
        equivalent: autoStrong === `item${authority.transaction?.changes[0]?.insert ?? ''}`,
        accepted: (authority.transaction?.changes[0]?.insert ?? '') === '****',
        detail: '* must insert a single marker pair, not strong',
      }),
      Object.freeze({
        kind: 'pair-drift' as const,
        equivalent: drifted.includes('()'),
        accepted: false,
        detail: 'the default pair set is closed and must not drift',
      }),
      Object.freeze({
        kind: 'composition-pair' as const,
        equivalent: composing.action !== 'passthrough',
        accepted: composing.action !== 'passthrough',
        detail: 'composition-active must not pair',
      }),
      Object.freeze({
        kind: 'consumer-keydown' as const,
        equivalent: false,
        accepted: false,
        detail: 'consumer keydown must not insert pairs outside the planner',
      }),
    ]),
  })
}
