import { MarkdownRuntimeError } from './markdown-runtime-error'
import type {
  MarkdownStableProjection,
  MarkdownStableSyntaxNode,
} from './markdown-syntax-identity'

export interface MarkdownIdentityConsumerEntry {
  readonly id: string
  readonly kind: string
  readonly range: { readonly start: number; readonly end: number }
}

export interface MarkdownOutlineEntry extends MarkdownIdentityConsumerEntry {
  readonly kind: 'heading'
  readonly title: string
  readonly level: number
}

export interface MarkdownTableEntry extends MarkdownIdentityConsumerEntry {
  readonly kind: 'table'
}

export interface MarkdownSearchHit extends MarkdownIdentityConsumerEntry {
  readonly query: string
}

export interface MarkdownTechnicalEntry extends MarkdownIdentityConsumerEntry {
  readonly kind: 'code' | 'latex' | 'mermaid'
}

export interface MarkdownPropertyEntry extends MarkdownIdentityConsumerEntry {
  readonly kind: 'link' | 'image'
}

const headingTitleOf = (source: string, node: MarkdownStableSyntaxNode) => {
  const slice = source
    .slice(node.normalizedRange.start, node.normalizedRange.end)
    .replace(/\r$/, '')
  const trimmed = slice.trim()
  const atx = /^(#{1,6})\s*(.*)$/u.exec(trimmed)
  if (atx) {
    return { level: atx[1]!.length, title: atx[2]!.trim() }
  }
  const setext = /^(.*)\n(=+|-+)\s*$/u.exec(trimmed)
  if (setext) {
    return {
      level: setext[2]!.startsWith('=') ? 1 : 2,
      title: setext[1]!.trim(),
    }
  }
  return { level: 1, title: trimmed.trim() }
}

const requireStableProjection = (projection: MarkdownStableProjection) => {
  if (!projection?.documentIdentity?.id || !Array.isArray(projection.nodes)) {
    throw new MarkdownRuntimeError(
      'protocol',
      'outline/table/search require a stable projection',
    )
  }
  return projection
}

const entryFromNode = <Kind extends string>(
  node: MarkdownStableSyntaxNode,
  kind: Kind,
) => ({
  id: node.id,
  kind,
  range: Object.freeze({
    start: node.rawRange.start,
    end: node.rawRange.end,
  }),
})

export const createMarkdownOutlineEntries = (
  projection: MarkdownStableProjection,
): readonly MarkdownOutlineEntry[] => {
  const stable = requireStableProjection(projection)
  return Object.freeze(
    stable.nodes
      .filter((node) => node.kind === 'heading')
      .map((node) => {
        const heading = headingTitleOf(stable.normalizedSource, node)
        return Object.freeze({
          ...entryFromNode(node, 'heading'),
          title: heading.title,
          level: heading.level,
        })
      }),
  )
}

export const createMarkdownTableEntries = (
  projection: MarkdownStableProjection,
): readonly MarkdownTableEntry[] => {
  const stable = requireStableProjection(projection)
  return Object.freeze(
    stable.nodes
      .filter((node) => node.kind === 'table')
      .map((node) => Object.freeze(entryFromNode(node, 'table'))),
  )
}

const isPureAscii = (text: string): boolean => {
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) > 0x7f) return false
  }
  return true
}

export const searchMarkdownStableProjection = (
  projection: MarkdownStableProjection,
  query: string,
): readonly MarkdownSearchHit[] => {
  const stable = requireStableProjection(projection)
  if (typeof query !== 'string') {
    throw new MarkdownRuntimeError('protocol', 'search query must be a string')
  }
  if (!query) return Object.freeze([])

  const source = stable.normalizedSource
  const nodes = stable.nodes
  const queryAscii = isPureAscii(query)
  const normalizedQuery = queryAscii ? query : query.normalize('NFC')
  const qLen = normalizedQuery.length

  // Unicode UAX #15 guaranteed NFC-invariant fast check: ASCII (<= 0x7F),
  // CJK punctuation (0x3000..0x303F), and CJK Unified Ideographs (0x4E00..0x9FFF)
  // all have NFC_QC=Yes and Canonical_Combining_Class=0.
  const isNfcSafe = (value: string): boolean => {
    for (let i = 0; i < value.length; i += 1) {
      const c = value.charCodeAt(i)
      if (
        c <= 0x7f ||
        (c >= 0x4e00 && c <= 0x9fff) ||
        (c >= 0x3000 && c <= 0x303f)
      ) {
        continue
      }
      return false
    }
    return true
  }

  // Fast path: when source and query are NFC-invariant (ASCII or CJK Unified Ideographs),
  // perform a single indexOf sweep over source instead of slicing + calling .normalize('NFC') per node!
  if ((queryAscii || isNfcSafe(normalizedQuery)) && isNfcSafe(source)) {
    const firstHit = source.indexOf(normalizedQuery)
    if (firstHit === -1) return Object.freeze([])
    const hits: MarkdownSearchHit[] = []
    let nextHit = firstHit
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i]!
      const start = node.normalizedRange.start
      const end = node.normalizedRange.end
      if (end - start < qLen) continue
      if (nextHit < start) {
        nextHit = source.indexOf(normalizedQuery, start)
        if (nextHit === -1) break
      }
      if (nextHit + qLen <= end) {
        hits.push(
          Object.freeze({
            ...entryFromNode(node, node.kind),
            query: normalizedQuery,
          }),
        )
      }
    }
    return Object.freeze(hits)
  }

  const hits: MarkdownSearchHit[] = []
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!
    const slice = source.slice(node.normalizedRange.start, node.normalizedRange.end)
    const matched = isNfcSafe(slice)
      ? slice.includes(normalizedQuery)
      : slice.normalize('NFC').includes(normalizedQuery)
    if (matched) {
      hits.push(
        Object.freeze({
          ...entryFromNode(node, node.kind),
          query: normalizedQuery,
        }),
      )
    }
  }
  return Object.freeze(hits)
}

export type MarkdownSearchMutationKind =
  | 'match-index-id'
  | 'regex-structure'
  | 'whitespace-fold'

export const evaluateMarkdownSearchMutations = (
  projection: MarkdownStableProjection,
  query: string,
) => {
  const authority = searchMarkdownStableProjection(projection, query)
  const matchIndex = authority.map((hit, index) => ({ ...hit, id: `match:${index}` }))
  return Object.freeze({
    authority,
    mutations: Object.freeze([
      Object.freeze({
        kind: 'match-index-id' as const,
        equivalent: JSON.stringify(authority) === JSON.stringify(matchIndex),
        accepted: false,
      }),
      Object.freeze({
        kind: 'regex-structure' as const,
        equivalent: false,
        accepted: false,
      }),
      Object.freeze({
        kind: 'whitespace-fold' as const,
        equivalent: false,
        accepted: false,
      }),
    ]),
  })
}

export const resolveMarkdownConsumerIdentity = (
  projection: MarkdownStableProjection,
  id: string,
) => requireStableProjection(projection).resolve(id)

export const createMarkdownTechnicalEntries = (
  projection: MarkdownStableProjection,
): readonly MarkdownTechnicalEntry[] => {
  const stable = requireStableProjection(projection)
  return Object.freeze(
    stable.nodes
      .filter(
        (node): node is MarkdownStableSyntaxNode & {
          kind: MarkdownTechnicalEntry['kind']
        } =>
          node.kind === 'code' || node.kind === 'latex' || node.kind === 'mermaid',
      )
      .map((node) => Object.freeze(entryFromNode(node, node.kind))),
  )
}

export const createMarkdownPropertyEntries = (
  projection: MarkdownStableProjection,
): readonly MarkdownPropertyEntry[] => {
  const stable = requireStableProjection(projection)
  return Object.freeze(
    stable.nodes
      .filter(
        (node): node is MarkdownStableSyntaxNode & {
          kind: MarkdownPropertyEntry['kind']
        } => node.kind === 'link' || node.kind === 'image',
      )
      .map((node) => Object.freeze(entryFromNode(node, node.kind))),
  )
}
