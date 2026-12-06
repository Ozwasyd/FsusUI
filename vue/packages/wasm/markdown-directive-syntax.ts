import { collectMarkdownAnchorNodes } from './markdown-anchor-grammar'
import { collectMarkdownCaptionNodes } from './markdown-caption-directive'
import {
  collectMarkdownEmbedNodes,
  type MarkdownEmbedNode,
} from './markdown-embed-directive'
import type { MarkdownParserSyntaxNode } from './markdown-syntax-collect'

export interface MarkdownDirectiveDiagnostic {
  readonly code: string
  readonly message: string
  readonly normalizedRange: MarkdownParserSyntaxNode['contentRanges'][number]
}

export interface MarkdownDirectiveCollectResult {
  readonly nodes: MarkdownParserSyntaxNode[]
  readonly diagnostics: readonly MarkdownDirectiveDiagnostic[]
  readonly embeds: readonly MarkdownEmbedNode[]
}

const EMPTY_DIAGNOSTICS: readonly MarkdownDirectiveDiagnostic[] = Object.freeze([])

const createUtf16ToUtf8Converter = (source: string) => {
  const len = source.length
  let isAscii = true
  for (let i = 0; i < len; i += 1) {
    if (source.charCodeAt(i) > 0x7f) {
      isAscii = false
      break
    }
  }
  if (isAscii) {
    return (utf16: number) => (utf16 < len ? utf16 : len)
  }
  const table = new Uint32Array(len + 1)
  let utf8 = 0
  let i = 0
  while (i < len) {
    table[i] = utf8
    const code = source.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      table[i + 1] = utf8
      utf8 += 4
      i += 2
    } else if (code <= 0x7f) {
      utf8 += 1
      i += 1
    } else if (code <= 0x7ff) {
      utf8 += 2
      i += 1
    } else {
      utf8 += 3
      i += 1
    }
  }
  table[len] = utf8
  return (utf16: number) => table[utf16 < len ? utf16 : len]!
}

/**
 * Fold unique directive grammar into the sole projection parser node list.
 * Offsets stay on the normalized UTF-8 coordinate space used by the C++ collector.
 */
export const mergeMarkdownDirectiveSyntax = (
  normalizedSource: string,
  parserNodes: readonly MarkdownParserSyntaxNode[],
): MarkdownDirectiveCollectResult => {
  const embeds = collectMarkdownEmbedNodes(normalizedSource)
  const captions = collectMarkdownCaptionNodes(normalizedSource)
  const anchors = collectMarkdownAnchorNodes(normalizedSource)

  // Fast path: 99%+ of documents have zero custom directives -> zero scanning/filtering
  if (embeds.length === 0 && captions.length === 0 && anchors.length === 0) {
    return Object.freeze({
      nodes: parserNodes as MarkdownParserSyntaxNode[],
      diagnostics: EMPTY_DIAGNOSTICS,
      embeds,
    })
  }

  const utf16ToUtf8 = createUtf16ToUtf8Converter(normalizedSource)
  const diagnostics: MarkdownDirectiveDiagnostic[] = []
  const extra: MarkdownParserSyntaxNode[] = []

  const pushDirective = (
    kind: string,
    lineStart: number,
    lineEnd: number,
    contentRanges: readonly { readonly start: number; readonly end: number }[],
    markerRanges: readonly { readonly start: number; readonly end: number }[],
    diagnostic?: { readonly code: string; readonly message: string },
  ) => {
    const start = utf16ToUtf8(lineStart)
    const atLineStart =
      lineStart === 0 || normalizedSource[lineStart - 1] === '\n'
    const end =
      utf16ToUtf8(lineEnd) +
      (atLineStart && normalizedSource[lineEnd] === '\n' ? 1 : 0)
    const mapRanges = (
      ranges: readonly { readonly start: number; readonly end: number }[],
    ) =>
      Object.freeze(
        ranges.map((range) =>
          Object.freeze({
            start: utf16ToUtf8(range.start),
            end: utf16ToUtf8(range.end),
          }),
        ),
      )
    extra.push({
      kind,
      start,
      end,
      status: diagnostic ? 'malformed' : 'valid',
      diagnosticCode: diagnostic?.code ?? null,
      contentRanges: mapRanges(contentRanges),
      markerRanges: mapRanges(markerRanges),
    })
    if (diagnostic) {
      diagnostics.push(
        Object.freeze({
          ...diagnostic,
          normalizedRange: Object.freeze({ start, end }),
        }),
      )
    }
  }

  for (const group of [embeds, captions, anchors]) {
    for (let i = 0; i < group.length; i += 1) {
      const directive = group[i]!
      if (directive.ok === false) {
        pushDirective(
          'malformed',
          directive.range.start,
          directive.range.end,
          [directive.range],
          [],
          { code: directive.code, message: directive.message },
        )
        continue
      }
      const { kind, ranges } = directive
      const contentRanges =
        kind === 'embed'
          ? [ranges.target, ranges.mode]
          : [kind === 'caption' ? ranges.text : ranges.id]
      pushDirective(
        kind,
        ranges.full.start,
        ranges.full.end,
        contentRanges,
        [ranges.marker],
      )
    }
  }

  // Sort extra directives by start for O(log D) overlap rejection instead of O(P * D)
  const extraSorted =
    extra.length > 1
      ? [...extra].sort((left, right) => left.start - right.start)
      : extra
  const extraPrefixMaxEnd = new Uint32Array(extraSorted.length)
  let maxEnd = 0
  for (let i = 0; i < extraSorted.length; i += 1) {
    const e = extraSorted[i]!.end
    if (e > maxEnd) maxEnd = e
    extraPrefixMaxEnd[i] = maxEnd
  }

  const hasOverlappingExtra = (start: number, end: number) => {
    let lo = 0
    let hi = extraSorted.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (extraSorted[mid]!.start < end) lo = mid + 1
      else hi = mid
    }
    for (let i = lo - 1; i >= 0; i -= 1) {
      if (extraPrefixMaxEnd[i]! <= start) break
      if (extraSorted[i]!.end > start) return true
    }
    return false
  }

  const kept: MarkdownParserSyntaxNode[] = []
  for (let i = 0; i < parserNodes.length; i += 1) {
    const node = parserNodes[i]!
    if (
      node.kind !== 'paragraph' &&
      node.kind !== 'malformed' &&
      node.kind !== 'embed' &&
      node.kind !== 'caption' &&
      node.kind !== 'anchor'
    ) {
      kept.push(node)
      continue
    }
    if (!hasOverlappingExtra(node.start, node.end)) {
      kept.push(node)
    }
  }
  for (let i = 0; i < extra.length; i += 1) {
    kept.push(extra[i]!)
  }

  return Object.freeze({
    nodes: kept,
    diagnostics: Object.freeze(diagnostics),
    embeds,
  })
}
