import {
  collectMarkdownAnchorNodes,
  type MarkdownAnchorNode,
} from './markdown-anchor-grammar'
import {
  collectMarkdownCaptionNodes,
  type MarkdownCaptionNode,
} from './markdown-caption-directive'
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
  // Checkpointed O(N/256) memory converter instead of dense 4*(len+1) Uint32Array (saves 8MB on 2M-char CJK docs)
  const checkpoints = new Uint32Array((len >>> 8) + 2)
  let utf8 = 0
  let i = 0
  while (i < len) {
    if ((i & 255) === 0) {
      checkpoints[i >>> 8] = utf8
    }
    const code = source.charCodeAt(i)
    if (code <= 0x7f) {
      utf8 += 1
      i += 1
    } else if (code <= 0x7ff) {
      utf8 += 2
      i += 1
    } else if (code >= 0xd800 && code <= 0xdbff) {
      utf8 += 4
      i += 2
      if ((i & 255) === 1 && i - 1 < len) {
        // Surrogate straddled checkpoint boundary: store utf8 before low surrogate (= start of pair)
        checkpoints[(i - 1) >>> 8] = utf8 - 4
      }
    } else {
      utf8 += 3
      i += 1
    }
  }
  const totalUtf8 = utf8
  return (utf16: number) => {
    const target = utf16 < len ? utf16 : len
    if (target === len) return totalUtf8
    let cursor = target & ~255
    let bytes = checkpoints[cursor >>> 8]!
    // If cursor landed on a low surrogate that straddled the boundary, step back 1
    if (cursor > 0) {
      const c = source.charCodeAt(cursor)
      if (c >= 0xdc00 && c <= 0xdfff) {
        cursor -= 1
      }
    }
    while (cursor < target) {
      const code = source.charCodeAt(cursor)
      if (code <= 0x7f) {
        bytes += 1
        cursor += 1
      } else if (code <= 0x7ff) {
        bytes += 2
        cursor += 1
      } else if (code >= 0xd800 && code <= 0xdbff) {
        if (cursor + 1 === target) {
          return bytes
        }
        bytes += 4
        cursor += 2
      } else {
        bytes += 3
        cursor += 1
      }
    }
    return bytes
  }
}

export interface PrecollectedMarkdownDirectives {
  readonly embeds: readonly MarkdownEmbedNode[]
  readonly captions: readonly MarkdownCaptionNode[]
  readonly anchors: readonly MarkdownAnchorNode[]
}

/**
 * Fold unique directive grammar into the sole projection parser node list.
 * Offsets stay on the normalized UTF-8 coordinate space used by the C++ collector.
 */
export const mergeMarkdownDirectiveSyntax = (
  normalizedSource: string,
  parserNodes: readonly MarkdownParserSyntaxNode[],
  precollected?: PrecollectedMarkdownDirectives,
): MarkdownDirectiveCollectResult => {
  const embeds = precollected ? precollected.embeds : collectMarkdownEmbedNodes(normalizedSource)
  const captions = precollected ? precollected.captions : collectMarkdownCaptionNodes(normalizedSource)
  const anchors = precollected ? precollected.anchors : collectMarkdownAnchorNodes(normalizedSource)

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

  // Merge extra intervals into disjoint sorted spans for strict O(log D) overlap check
  // even when directives span wide ranges.
  const extraSorted =
    extra.length > 1
      ? [...extra].sort((left, right) => left.start - right.start)
      : extra
  const mergedStarts: number[] = []
  const mergedEnds: number[] = []
  for (let i = 0; i < extraSorted.length; i += 1) {
    const s = extraSorted[i]!.start
    const e = extraSorted[i]!.end
    const lastIdx = mergedStarts.length - 1
    if (lastIdx < 0 || s > mergedEnds[lastIdx]!) {
      mergedStarts.push(s)
      mergedEnds.push(e)
    } else if (e > mergedEnds[lastIdx]!) {
      mergedEnds[lastIdx] = e
    }
  }

  const hasOverlappingExtra = (start: number, end: number) => {
    // Disjoint sorted intervals [mergedStarts[k], mergedEnds[k]):
    // overlaps [start, end) iff there exists k with mergedStarts[k] < end && mergedEnds[k] > start.
    // Find first k with mergedEnds[k] > start; then check mergedStarts[k] < end!
    let lo = 0
    let hi = mergedEnds.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (mergedEnds[mid]! <= start) lo = mid + 1
      else hi = mid
    }
    return lo < mergedStarts.length && mergedStarts[lo]! < end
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
