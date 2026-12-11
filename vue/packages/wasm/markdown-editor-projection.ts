import {
  MARKDOWN_RENDER_PARSER,
  MARKDOWN_RENDERER_VERSION,
  resolveMarkdownSourceIdentityFromNormalized,
} from './markdown'
import { mergeMarkdownDirectiveSyntax } from './markdown-directive-syntax'
import {
  collectMarkdownSyntaxNodesFromParser,
  collectMarkdownSyntaxTapeFromParser,
  readMarkdownParserSyntaxKinds,
} from './markdown-syntax-collect'
import { collectMarkdownAnchorNodes } from './markdown-anchor-grammar'
import { collectMarkdownCaptionNodes } from './markdown-caption-directive'
import { collectMarkdownEmbedNodes } from './markdown-embed-directive'
import { createMarkdownSourceCoordinateMap } from './markdown-source-coordinate-map'

export const MARKDOWN_EDITOR_PROJECTION_PARSER = MARKDOWN_RENDER_PARSER

export type MarkdownEditorPresentation =
  | 'live-decorated'
  | 'live-atomic'
  | 'source-only-with-reason'
  | 'unsupported-error'

export type MarkdownEditorSyntaxStatus = 'valid' | 'malformed'

export const MARKDOWN_EDITOR_REQUIRED_SYNTAX_KINDS = Object.freeze([
  'heading',
  'paragraph',
  'list',
  'task',
  'quote',
  'table',
  'link',
  'image',
  'code',
  'latex',
  'mermaid',
  'footnote',
  'explicit-paragraph',
  'embed',
  'caption',
  'anchor',
  'malformed',
] as const)

export type MarkdownEditorRequiredSyntaxKind =
  (typeof MARKDOWN_EDITOR_REQUIRED_SYNTAX_KINDS)[number]

const MARKDOWN_EDITOR_KIND_PRESENTATION = Object.freeze({
  heading: 'live-decorated',
  paragraph: 'live-decorated',
  list: 'live-decorated',
  task: 'live-decorated',
  quote: 'live-decorated',
  table: 'live-atomic',
  link: 'live-decorated',
  image: 'live-atomic',
  code: 'source-only-with-reason',
  latex: 'live-atomic',
  mermaid: 'live-atomic',
  footnote: 'live-decorated',
  'explicit-paragraph': 'live-decorated',
  embed: 'live-atomic',
  caption: 'live-decorated',
  anchor: 'live-decorated',
  malformed: 'unsupported-error',
} as const satisfies Record<MarkdownEditorRequiredSyntaxKind, MarkdownEditorPresentation>)

export interface MarkdownEditorProjectionIdentity {
  readonly parser: typeof MARKDOWN_EDITOR_PROJECTION_PARSER
  readonly rawSource: string
  readonly normalizedSource: string
  readonly version: string
  readonly sourceIdentity: string
}

export interface MarkdownEditorSourceRange {
  readonly start: number
  readonly end: number
}

export type MarkdownEditorTableAlignment =
  | 'none'
  | 'left'
  | 'center'
  | 'right'

export interface MarkdownEditorTableSyntaxRow {
  readonly rawRange: MarkdownEditorSourceRange
  readonly normalizedRange: MarkdownEditorSourceRange
  readonly rawCellRanges: readonly MarkdownEditorSourceRange[]
  readonly normalizedCellRanges: readonly MarkdownEditorSourceRange[]
}

export interface MarkdownEditorTableSyntaxProjection {
  readonly rows: readonly MarkdownEditorTableSyntaxRow[]
  readonly separatorRow: number
  readonly alignments: readonly MarkdownEditorTableAlignment[]
}

export interface MarkdownEditorSyntaxNode {
  readonly blockIdentity: string
  readonly kind: string
  readonly status: MarkdownEditorSyntaxStatus
  readonly diagnosticCode: string | null
  readonly presentation: MarkdownEditorPresentation
  readonly rawRange: MarkdownEditorSourceRange
  readonly normalizedRange: MarkdownEditorSourceRange
  readonly rawContentRanges: readonly MarkdownEditorSourceRange[]
  readonly normalizedContentRanges: readonly MarkdownEditorSourceRange[]
  readonly rawMarkerRanges: readonly MarkdownEditorSourceRange[]
  readonly normalizedMarkerRanges: readonly MarkdownEditorSourceRange[]
  readonly parentRawRange: MarkdownEditorSourceRange | null
  readonly parentNormalizedRange: MarkdownEditorSourceRange | null
  readonly childRawRanges: readonly MarkdownEditorSourceRange[]
  readonly childNormalizedRanges: readonly MarkdownEditorSourceRange[]
  readonly table?: MarkdownEditorTableSyntaxProjection
}

export interface MarkdownEditorProjectionDiagnostic {
  readonly code: string
  readonly message: string
  readonly blockIdentity: string
  readonly rawRange: MarkdownEditorSourceRange
  readonly normalizedRange: MarkdownEditorSourceRange
}

export interface MarkdownEditorSyntaxCoverage {
  readonly parser: typeof MARKDOWN_EDITOR_PROJECTION_PARSER
  readonly version: string
  readonly kinds: readonly MarkdownEditorRequiredSyntaxKind[]
  readonly presentation: Readonly<
    Record<MarkdownEditorRequiredSyntaxKind, MarkdownEditorPresentation>
  >
}

export interface MarkdownEditorProjectionResult {
  readonly identity: MarkdownEditorProjectionIdentity
  readonly nodes: readonly MarkdownEditorSyntaxNode[]
  readonly diagnostics: readonly MarkdownEditorProjectionDiagnostic[]
  readonly syntaxCoverage: MarkdownEditorSyntaxCoverage
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Object(value) === value

export const readMarkdownRenderIdentity = (
  value: unknown,
): MarkdownEditorProjectionIdentity => {
  if (!isRecord(value)) {
    throw new Error('markdown render identity requires an object')
  }

  if (isRecord(value.identity)) {
    return readMarkdownRenderIdentity(value.identity)
  }

  const parser =
    typeof value.parser === 'string'
      ? value.parser
      : MARKDOWN_EDITOR_PROJECTION_PARSER
  const rawSource =
    typeof value.rawSource === 'string' ? value.rawSource : undefined
  const normalizedSource =
    typeof value.normalizedSource === 'string'
      ? value.normalizedSource
      : undefined
  const sourceIdentity =
    typeof value.sourceIdentity === 'string' ? value.sourceIdentity : undefined
  const version =
    typeof value.version === 'string'
      ? value.version
      : typeof value.rendererVersion === 'string'
        ? value.rendererVersion
        : undefined

  if (
    !rawSource ||
    normalizedSource === undefined ||
    !sourceIdentity ||
    !version
  ) {
    throw new Error('markdown render identity is missing parser/source/version')
  }

  return Object.freeze({
    parser: parser as typeof MARKDOWN_EDITOR_PROJECTION_PARSER,
    rawSource,
    normalizedSource,
    version,
    sourceIdentity,
  })
}

export const markdownRenderIdentitiesEqual = (
  left: unknown,
  right: unknown,
): boolean => {
  const first = readMarkdownRenderIdentity(left)
  const second = readMarkdownRenderIdentity(right)
  return (
    first.parser === second.parser &&
    first.rawSource === second.rawSource &&
    first.normalizedSource === second.normalizedSource &&
    first.version === second.version &&
    first.sourceIdentity === second.sourceIdentity
  )
}

export const presentationForSyntaxKind = (
  kind: string,
): MarkdownEditorPresentation => {
  if (kind in MARKDOWN_EDITOR_KIND_PRESENTATION) {
    return MARKDOWN_EDITOR_KIND_PRESENTATION[
      kind as MarkdownEditorRequiredSyntaxKind
    ]
  }
  throw new Error(`unregistered markdown editor projection kind: ${kind}`)
}

const DEFAULT_REQUIRED_SYNTAX_SET = new Set<string>(
  MARKDOWN_EDITOR_REQUIRED_SYNTAX_KINDS,
)
let cachedDefaultParserKinds: readonly string[] | null = null

export const validateMarkdownEditorSyntaxCoverage = (
  parserKinds: readonly string[] = readMarkdownParserSyntaxKinds(),
): true => {
  if (
    cachedDefaultParserKinds !== null &&
    parserKinds === cachedDefaultParserKinds
  ) {
    return true
  }
  const supported = new Set<string>()
  const duplicate: string[] = []
  const unregistered: string[] = []
  for (let i = 0; i < parserKinds.length; i += 1) {
    const kind = parserKinds[i]!
    if (supported.has(kind)) {
      duplicate.push(kind)
    } else {
      supported.add(kind)
    }
    if (!DEFAULT_REQUIRED_SYNTAX_SET.has(kind)) {
      unregistered.push(kind)
    }
  }
  const missing: string[] = []
  for (let i = 0; i < MARKDOWN_EDITOR_REQUIRED_SYNTAX_KINDS.length; i += 1) {
    const kind = MARKDOWN_EDITOR_REQUIRED_SYNTAX_KINDS[i]!
    if (!supported.has(kind)) missing.push(kind)
  }
  if (missing.length > 0 || unregistered.length > 0 || duplicate.length > 0) {
    throw new Error(
      `markdown projection syntax coverage drift: missing=${missing.join(',')}; unregistered=${unregistered.join(',')}; duplicate=${duplicate.join(',')}`,
    )
  }
  if (parserKinds === readMarkdownParserSyntaxKinds()) {
    cachedDefaultParserKinds = parserKinds
  }
  return true
}

const utf8OffsetToNormalizedUtf16 = (normalized: string) => {
  const len = normalized.length
  let isAscii = true
  for (let i = 0; i < len; i += 1) {
    if (normalized.charCodeAt(i) > 0x7f) {
      isAscii = false
      break
    }
  }
  if (isAscii) {
    return (offset: number) => {
      if (offset < 0 || offset > len || (offset | 0) !== offset) {
        throw new Error(
          `parser UTF-8 offset ${offset} is outside the normalized source`,
        )
      }
      return offset
    }
  }

  // Single-pass 64-byte UTF-8 checkpoint table (64x smaller than dense Int32Array(totalUtf8+1))
  // paired with a monotone forward cursor for O(1) amortized offset decoding.
  const CHECKPOINT_SHIFT = 6 // every 64 UTF-8 bytes
  const CHECKPOINT_STEP = 1 << CHECKPOINT_SHIFT
  const cpUtf16: number[] = [0]
  const cpUtf8: number[] = [0]
  let utf8Offset = 0
  let utf16Offset = 0
  let nextCp = CHECKPOINT_STEP
  while (utf16Offset < len) {
    const code = normalized.charCodeAt(utf16Offset)
    if (code >= 0xd800 && code <= 0xdbff) {
      utf8Offset += 4
      utf16Offset += 2
    } else if (code <= 0x7f) {
      utf8Offset += 1
      utf16Offset += 1
    } else if (code <= 0x7ff) {
      utf8Offset += 2
      utf16Offset += 1
    } else {
      utf8Offset += 3
      utf16Offset += 1
    }
    if (utf8Offset >= nextCp) {
      cpUtf8.push(utf8Offset)
      cpUtf16.push(utf16Offset)
      nextCp = utf8Offset + CHECKPOINT_STEP
    }
  }
  const totalUtf8 = utf8Offset
  const cpUtf8Arr = Int32Array.from(cpUtf8)
  const cpUtf16Arr = Int32Array.from(cpUtf16)
  const cpCount = cpUtf8Arr.length
  let curUtf8 = 0
  let curUtf16 = 0

  return (offset: number) => {
    if (offset < 0 || offset > totalUtf8) {
      throw new Error(
        `parser UTF-8 offset ${offset} is outside the normalized source`,
      )
    }
    if (offset === totalUtf8) return len
    if (offset === 0) return 0
    if (offset === curUtf8) return curUtf16

    let u8: number
    let u16: number
    if (offset > curUtf8 && offset - curUtf8 <= CHECKPOINT_STEP * 2) {
      u8 = curUtf8
      u16 = curUtf16
    } else {
      // Binary search checkpoint table for largest cpUtf8Arr[lo] <= offset
      let lo = 0
      let hi = cpCount - 1
      while (lo < hi) {
        const mid = (lo + hi + 1) >>> 1
        if (cpUtf8Arr[mid]! <= offset) lo = mid
        else hi = mid - 1
      }
      u8 = cpUtf8Arr[lo]!
      u16 = cpUtf16Arr[lo]!
    }

    while (u8 < offset && u16 < len) {
      const code = normalized.charCodeAt(u16)
      if (code >= 0xd800 && code <= 0xdbff) {
        u8 += 4
        u16 += 2
      } else if (code <= 0x7f) {
        u8 += 1
        u16 += 1
      } else if (code <= 0x7ff) {
        u8 += 2
        u16 += 1
      } else {
        u8 += 3
        u16 += 1
      }
    }
    if (u8 !== offset) {
      throw new Error(
        `parser UTF-8 offset ${offset} is outside the normalized source`,
      )
    }
    curUtf8 = u8
    curUtf16 = u16
    return u16
  }
}

const EMPTY_FROZEN_RANGES: readonly MarkdownEditorSourceRange[] = Object.freeze(
  [],
)

export const createMarkdownEditorProjection = (
  rawSource: string,
): MarkdownEditorProjectionResult => {
  validateMarkdownEditorSyntaxCoverage()
  const coordinates = createMarkdownSourceCoordinateMap(rawSource)
  const normalizedSource = coordinates.normalizedSource
  const sameRawAndNormalized = coordinates.rawSource === normalizedSource

  const sourceIdentity = resolveMarkdownSourceIdentityFromNormalized(
    normalizedSource,
    {},
  )

  // Fast fused path: when no custom directives exist (99%+ of docs), decode the WASM
  // binary tape directly into frozen MarkdownEditorSyntaxNode objects with zero
  // intermediate MarkdownParserSyntaxNode / range allocations and zero duplicate ASCII scan.
  const embeds = collectMarkdownEmbedNodes(normalizedSource)
  const captions = collectMarkdownCaptionNodes(normalizedSource)
  const anchors = collectMarkdownAnchorNodes(normalizedSource)
  if (embeds.length === 0 && captions.length === 0 && anchors.length === 0) {
    const tapeResult = collectMarkdownSyntaxTapeFromParser(normalizedSource)
    if (tapeResult !== null) {
      const { tape, kinds, diagCodes, alignments, isAscii } = tapeResult
      const nodeCount = tape.length > 0 ? tape[0]! : 0
      const toUtf16 = isAscii ? null : utf8OffsetToNormalizedUtf16(normalizedSource)
      const nodes: MarkdownEditorSyntaxNode[] = new Array(nodeCount)
      const diagnostics: MarkdownEditorProjectionDiagnostic[] = []
      const mapRange = (start: number, end: number): MarkdownEditorSourceRange =>
        Object.freeze({
          start: toUtf16 ? toUtf16(start) : start,
          end: toUtf16 ? toUtf16(end) : end,
        })
      const toRawRangeFromNorm = (norm: MarkdownEditorSourceRange) =>
        sameRawAndNormalized ? norm : Object.freeze(coordinates.toRawRange(norm))

      let pos = 1
      let prevStart = -1
      let prevEnd = 0
      let prevKind = ''
      let alreadySorted = true

      for (let i = 0; i < nodeCount; i += 1) {
        const kindIdx = tape[pos++]!
        const kind = kinds[kindIdx] ?? 'malformed'
        const u8Start = tape[pos++]!
        const u8End = tape[pos++]!
        const status: 'valid' | 'malformed' = tape[pos++]! === 1 ? 'malformed' : 'valid'
        const diagCode = diagCodes[tape[pos++]!] ?? null
        const hasParent = tape[pos++]! === 1
        const parentU8Start = tape[pos++]!
        const parentU8End = tape[pos++]!

        if (
          alreadySorted &&
          i > 0 &&
          (prevStart > u8Start ||
            (prevStart === u8Start &&
              (prevEnd < u8End || (prevEnd === u8End && prevKind > kind))))
        ) {
          alreadySorted = false
        }
        prevStart = u8Start
        prevEnd = u8End
        prevKind = kind

        const contentCount = tape[pos++]!
        let normalizedContentRanges: readonly MarkdownEditorSourceRange[]
        let rawContentRanges: readonly MarkdownEditorSourceRange[]
        if (contentCount === 0) {
          normalizedContentRanges = EMPTY_FROZEN_RANGES
          rawContentRanges = EMPTY_FROZEN_RANGES
        } else if (sameRawAndNormalized) {
          const list = new Array<MarkdownEditorSourceRange>(contentCount)
          for (let j = 0; j < contentCount; j += 1) {
            list[j] = mapRange(tape[pos++]!, tape[pos++]!)
          }
          const frozen = Object.freeze(list)
          normalizedContentRanges = frozen
          rawContentRanges = frozen
        } else {
          const nList = new Array<MarkdownEditorSourceRange>(contentCount)
          const rList = new Array<MarkdownEditorSourceRange>(contentCount)
          for (let j = 0; j < contentCount; j += 1) {
            const norm = mapRange(tape[pos++]!, tape[pos++]!)
            nList[j] = norm
            rList[j] = Object.freeze(coordinates.toRawRange(norm))
          }
          normalizedContentRanges = Object.freeze(nList)
          rawContentRanges = Object.freeze(rList)
        }

        const markerCount = tape[pos++]!
        let normalizedMarkerRanges: readonly MarkdownEditorSourceRange[]
        let rawMarkerRanges: readonly MarkdownEditorSourceRange[]
        if (markerCount === 0) {
          normalizedMarkerRanges = EMPTY_FROZEN_RANGES
          rawMarkerRanges = EMPTY_FROZEN_RANGES
        } else if (sameRawAndNormalized) {
          const list = new Array<MarkdownEditorSourceRange>(markerCount)
          for (let j = 0; j < markerCount; j += 1) {
            list[j] = mapRange(tape[pos++]!, tape[pos++]!)
          }
          const frozen = Object.freeze(list)
          normalizedMarkerRanges = frozen
          rawMarkerRanges = frozen
        } else {
          const nList = new Array<MarkdownEditorSourceRange>(markerCount)
          const rList = new Array<MarkdownEditorSourceRange>(markerCount)
          for (let j = 0; j < markerCount; j += 1) {
            const norm = mapRange(tape[pos++]!, tape[pos++]!)
            nList[j] = norm
            rList[j] = Object.freeze(coordinates.toRawRange(norm))
          }
          normalizedMarkerRanges = Object.freeze(nList)
          rawMarkerRanges = Object.freeze(rList)
        }

        const childCount = tape[pos++]!
        let childNormalizedRanges: readonly MarkdownEditorSourceRange[]
        let childRawRanges: readonly MarkdownEditorSourceRange[]
        if (childCount === 0) {
          childNormalizedRanges = EMPTY_FROZEN_RANGES
          childRawRanges = EMPTY_FROZEN_RANGES
        } else if (sameRawAndNormalized) {
          const list = new Array<MarkdownEditorSourceRange>(childCount)
          for (let j = 0; j < childCount; j += 1) {
            list[j] = mapRange(tape[pos++]!, tape[pos++]!)
          }
          const frozen = Object.freeze(list)
          childNormalizedRanges = frozen
          childRawRanges = frozen
        } else {
          const nList = new Array<MarkdownEditorSourceRange>(childCount)
          const rList = new Array<MarkdownEditorSourceRange>(childCount)
          for (let j = 0; j < childCount; j += 1) {
            const norm = mapRange(tape[pos++]!, tape[pos++]!)
            nList[j] = norm
            rList[j] = Object.freeze(coordinates.toRawRange(norm))
          }
          childNormalizedRanges = Object.freeze(nList)
          childRawRanges = Object.freeze(rList)
        }

        const tableRowCount = tape[pos++]!
        let table: MarkdownEditorTableSyntaxProjection | undefined
        if (tableRowCount > 0) {
          const separatorRow = tape[pos++]!
          const alignCount = tape[pos++]!
          const tableAlignments = new Array<MarkdownEditorTableAlignment>(alignCount)
          for (let a = 0; a < alignCount; a += 1) {
            tableAlignments[a] = alignments[tape[pos++]!] ?? 'none'
          }
          const rows = new Array<MarkdownEditorTableSyntaxRow>(tableRowCount)
          for (let r = 0; r < tableRowCount; r += 1) {
            const rowNorm = mapRange(tape[pos++]!, tape[pos++]!)
            const cellCount = tape[pos++]!
            let normalizedCellRanges: readonly MarkdownEditorSourceRange[]
            let rawCellRanges: readonly MarkdownEditorSourceRange[]
            if (cellCount === 0) {
              normalizedCellRanges = EMPTY_FROZEN_RANGES
              rawCellRanges = EMPTY_FROZEN_RANGES
            } else if (sameRawAndNormalized) {
              const cList = new Array<MarkdownEditorSourceRange>(cellCount)
              for (let c = 0; c < cellCount; c += 1) {
                cList[c] = mapRange(tape[pos++]!, tape[pos++]!)
              }
              const frozen = Object.freeze(cList)
              normalizedCellRanges = frozen
              rawCellRanges = frozen
            } else {
              const nList = new Array<MarkdownEditorSourceRange>(cellCount)
              const rList = new Array<MarkdownEditorSourceRange>(cellCount)
              for (let c = 0; c < cellCount; c += 1) {
                const norm = mapRange(tape[pos++]!, tape[pos++]!)
                nList[c] = norm
                rList[c] = Object.freeze(coordinates.toRawRange(norm))
              }
              normalizedCellRanges = Object.freeze(nList)
              rawCellRanges = Object.freeze(rList)
            }
            rows[r] = Object.freeze({
              normalizedRange: rowNorm,
              rawRange: toRawRangeFromNorm(rowNorm),
              normalizedCellRanges,
              rawCellRanges,
            })
          }
          table = Object.freeze({
            rows: Object.freeze(rows),
            separatorRow,
            alignments: Object.freeze(tableAlignments),
          })
        }

        const normalizedRange = mapRange(u8Start, u8End)
        const rawRange = toRawRangeFromNorm(normalizedRange)
        const parentNormalizedRange = hasParent
          ? mapRange(parentU8Start, parentU8End)
          : null
        const parentRawRange = parentNormalizedRange
          ? toRawRangeFromNorm(parentNormalizedRange)
          : null
        const blockIdentity = `block:${sourceIdentity}:${i}`
        const presentation =
          status === 'malformed'
            ? ('unsupported-error' as const)
            : presentationForSyntaxKind(kind)
        const frozenNode: MarkdownEditorSyntaxNode = table
          ? Object.freeze({
              blockIdentity,
              kind,
              status,
              diagnosticCode: diagCode,
              presentation,
              normalizedRange,
              rawRange,
              normalizedContentRanges,
              rawContentRanges,
              normalizedMarkerRanges,
              rawMarkerRanges,
              parentNormalizedRange,
              parentRawRange,
              childNormalizedRanges,
              childRawRanges,
              table,
            })
          : Object.freeze({
              blockIdentity,
              kind,
              status,
              diagnosticCode: diagCode,
              presentation,
              normalizedRange,
              rawRange,
              normalizedContentRanges,
              rawContentRanges,
              normalizedMarkerRanges,
              rawMarkerRanges,
              parentNormalizedRange,
              parentRawRange,
              childNormalizedRanges,
              childRawRanges,
            })
        nodes[i] = frozenNode
        if (status === 'malformed') {
          const code = diagCode ?? 'malformed-syntax'
          diagnostics.push(
            Object.freeze({
              code,
              message: `malformed markdown syntax: ${code}`,
              blockIdentity,
              normalizedRange,
              rawRange,
            }),
          )
        }
      }

      if (!alreadySorted) {
        const rawOrderMeta: Array<{
          start: number
          end: number
          kind: string
          node: MarkdownEditorSyntaxNode
        }> = new Array(nodeCount)
        for (let i = 0; i < nodeCount; i += 1) {
          const node = nodes[i]!
          rawOrderMeta[i] = {
            start: node.normalizedRange.start,
            end: node.normalizedRange.end,
            kind: node.kind,
            node,
          }
        }
        rawOrderMeta.sort((left, right) => {
          if (left.start !== right.start) return left.start - right.start
          if (left.end !== right.end) return right.end - left.end
          return left.kind < right.kind ? -1 : left.kind > right.kind ? 1 : 0
        })
        diagnostics.length = 0
        for (let i = 0; i < nodeCount; i += 1) {
          const base = rawOrderMeta[i]!.node
          const blockIdentity = `block:${sourceIdentity}:${i}`
          const rekeyed: MarkdownEditorSyntaxNode =
            base.blockIdentity === blockIdentity
              ? base
              : Object.freeze({ ...base, blockIdentity })
          nodes[i] = rekeyed
          if (rekeyed.status === 'malformed') {
            const code = rekeyed.diagnosticCode ?? 'malformed-syntax'
            diagnostics.push(
              Object.freeze({
                code,
                message: `malformed markdown syntax: ${code}`,
                blockIdentity,
                normalizedRange: rekeyed.normalizedRange,
                rawRange: rekeyed.rawRange,
              }),
            )
          }
        }
      }

      return Object.freeze({
        identity: Object.freeze({
          parser: MARKDOWN_EDITOR_PROJECTION_PARSER,
          rawSource: coordinates.rawSource,
          normalizedSource,
          version: MARKDOWN_RENDERER_VERSION,
          sourceIdentity,
        }),
        nodes: Object.freeze(nodes),
        diagnostics: Object.freeze(diagnostics),
        syntaxCoverage: Object.freeze({
          parser: MARKDOWN_EDITOR_PROJECTION_PARSER,
          version: MARKDOWN_RENDERER_VERSION,
          kinds: MARKDOWN_EDITOR_REQUIRED_SYNTAX_KINDS,
          presentation: MARKDOWN_EDITOR_KIND_PRESENTATION,
        }),
      })
    }
  }

  const parserNodes = collectMarkdownSyntaxNodesFromParser(normalizedSource)
  const directed = mergeMarkdownDirectiveSyntax(normalizedSource, parserNodes, {
    embeds,
    captions,
    anchors,
  })

  let alreadySorted = true
  const directedNodes = directed.nodes
  for (let i = 1; i < directedNodes.length; i += 1) {
    const prev = directedNodes[i - 1]!
    const cur = directedNodes[i]!
    if (
      prev.start > cur.start ||
      (prev.start === cur.start &&
        (prev.end < cur.end ||
          (prev.end === cur.end && prev.kind > cur.kind)))
    ) {
      alreadySorted = false
      break
    }
  }
  const parserProjectionNodes = alreadySorted
    ? directedNodes
    : [...directedNodes].sort((left, right) => {
        if (left.start !== right.start) return left.start - right.start
        if (left.end !== right.end) return right.end - left.end
        return left.kind < right.kind ? -1 : left.kind > right.kind ? 1 : 0
      })

  const nodeCount = parserProjectionNodes.length
  const nodes: MarkdownEditorSyntaxNode[] = new Array(nodeCount)
  const diagnostics: MarkdownEditorProjectionDiagnostic[] = []
  const toUtf16 = utf8OffsetToNormalizedUtf16(normalizedSource)

  const toNormalizedRange = (start: number, end: number) =>
    Object.freeze({ start: toUtf16(start), end: toUtf16(end) })
  const toRawRangeFromNorm = (norm: MarkdownEditorSourceRange) =>
    sameRawAndNormalized ? norm : Object.freeze(coordinates.toRawRange(norm))

  const mapRangePair = (
    ranges: readonly { readonly start: number; readonly end: number }[],
  ): readonly [
    readonly MarkdownEditorSourceRange[],
    readonly MarkdownEditorSourceRange[],
  ] => {
    const len = ranges.length
    if (len === 0) return [EMPTY_FROZEN_RANGES, EMPTY_FROZEN_RANGES]
    const normList: MarkdownEditorSourceRange[] = new Array(len)
    if (sameRawAndNormalized) {
      for (let i = 0; i < len; i += 1) {
        const r = ranges[i]!
        normList[i] = toNormalizedRange(r.start, r.end)
      }
      const frozen = Object.freeze(normList)
      return [frozen, frozen]
    }
    const rawList: MarkdownEditorSourceRange[] = new Array(len)
    for (let i = 0; i < len; i += 1) {
      const r = ranges[i]!
      const norm = toNormalizedRange(r.start, r.end)
      normList[i] = norm
      rawList[i] = Object.freeze(coordinates.toRawRange(norm))
    }
    return [Object.freeze(normList), Object.freeze(rawList)]
  }

  const hasDirectedDiags = directed.diagnostics.length > 0
  let directedDiagByKey: Map<string, (typeof directed.diagnostics)[number]> | null =
    null
  if (hasDirectedDiags) {
    directedDiagByKey = new Map()
    for (let d = 0; d < directed.diagnostics.length; d += 1) {
      const diag = directed.diagnostics[d]!
      const key = `${diag.code}\0${diag.normalizedRange.start}:${diag.normalizedRange.end}`
      if (!directedDiagByKey.has(key)) {
        directedDiagByKey.set(key, diag)
      }
    }
  }
  const nodeByNormRange = hasDirectedDiags
    ? new Map<string, MarkdownEditorSyntaxNode>()
    : null
  let firstMalformedNode: MarkdownEditorSyntaxNode | undefined
  const emittedDiagKeys = hasDirectedDiags ? new Set<string>() : null

  for (let index = 0; index < nodeCount; index += 1) {
    const node = parserProjectionNodes[index]!
    const hasParent =
      Number.isInteger(node.parentStart) && Number.isInteger(node.parentEnd)
    const blockIdentity = `block:${sourceIdentity}:${index}`
    const normalizedRange = toNormalizedRange(node.start, node.end)
    const rawRange = toRawRangeFromNorm(normalizedRange)
    const [normalizedContentRanges, rawContentRanges] = mapRangePair(
      node.contentRanges,
    )
    const [normalizedMarkerRanges, rawMarkerRanges] = mapRangePair(
      node.markerRanges,
    )
    const [childNormalizedRanges, childRawRanges] = node.children
      ? mapRangePair(node.children)
      : [EMPTY_FROZEN_RANGES, EMPTY_FROZEN_RANGES]
    const parentNormalizedRange = hasParent
      ? toNormalizedRange(node.parentStart as number, node.parentEnd as number)
      : null
    const parentRawRange = parentNormalizedRange
      ? toRawRangeFromNorm(parentNormalizedRange)
      : null

    let table: MarkdownEditorTableSyntaxProjection | undefined
    if (
      node.tableRows !== undefined &&
      node.tableSeparatorRow !== undefined &&
      node.tableAlignments !== undefined
    ) {
      const rows = new Array<MarkdownEditorTableSyntaxRow>(
        node.tableRows.length,
      )
      for (let r = 0; r < node.tableRows.length; r += 1) {
        const row = node.tableRows[r]!
        const rowNorm = toNormalizedRange(row.start, row.end)
        const [normalizedCellRanges, rawCellRanges] = mapRangePair(row.cells)
        rows[r] = Object.freeze({
          normalizedRange: rowNorm,
          rawRange: toRawRangeFromNorm(rowNorm),
          normalizedCellRanges,
          rawCellRanges,
        })
      }
      table = Object.freeze({
        rows: Object.freeze(rows),
        separatorRow: node.tableSeparatorRow,
        alignments: Object.freeze([...node.tableAlignments]),
      })
    }

    const frozenNode = Object.freeze({
      blockIdentity,
      kind: node.kind,
      status: node.status,
      diagnosticCode: node.diagnosticCode,
      presentation:
        node.status === 'malformed'
          ? ('unsupported-error' as const)
          : presentationForSyntaxKind(node.kind),
      normalizedRange,
      rawRange,
      normalizedContentRanges,
      rawContentRanges,
      normalizedMarkerRanges,
      rawMarkerRanges,
      parentNormalizedRange,
      parentRawRange,
      childNormalizedRanges,
      childRawRanges,
      ...(table ? { table } : {}),
    })
    nodes[index] = frozenNode
    if (nodeByNormRange !== null) {
      const rangeKey = `${normalizedRange.start}:${normalizedRange.end}`
      if (!nodeByNormRange.has(rangeKey)) {
        nodeByNormRange.set(rangeKey, frozenNode)
      }
      if (firstMalformedNode === undefined && node.status === 'malformed') {
        firstMalformedNode = frozenNode
      }
    }
    if (node.status === 'malformed') {
      const code = node.diagnosticCode ?? 'malformed-syntax'
      const parserDiagnostic = directedDiagByKey?.get(
        `${node.diagnosticCode}\0${node.start}:${node.end}`,
      )
      diagnostics.push(
        Object.freeze({
          code,
          message:
            parserDiagnostic?.message ?? `malformed markdown syntax: ${code}`,
          blockIdentity,
          normalizedRange,
          rawRange,
        }),
      )
      emittedDiagKeys?.add(`${code}\0${blockIdentity}`)
    }
  }
  if (hasDirectedDiags && nodeByNormRange !== null && emittedDiagKeys !== null) {
    for (let d = 0; d < directed.diagnostics.length; d += 1) {
      const diagnostic = directed.diagnostics[d]!
      const normalizedRange = toNormalizedRange(
        diagnostic.normalizedRange.start,
        diagnostic.normalizedRange.end,
      )
      const node =
        nodeByNormRange.get(`${normalizedRange.start}:${normalizedRange.end}`) ??
        firstMalformedNode
      if (!node) continue
      const dedupKey = `${diagnostic.code}\0${node.blockIdentity}`
      if (!emittedDiagKeys.has(dedupKey)) {
        emittedDiagKeys.add(dedupKey)
        diagnostics.push(
          Object.freeze({
            code: diagnostic.code,
            message: diagnostic.message,
            blockIdentity: node.blockIdentity,
            normalizedRange,
            rawRange: Object.freeze(coordinates.toRawRange(normalizedRange)),
          }),
        )
      }
    }
  }

  return Object.freeze({
    identity: Object.freeze({
      parser: MARKDOWN_EDITOR_PROJECTION_PARSER,
      rawSource: coordinates.rawSource,
      normalizedSource,
      version: MARKDOWN_RENDERER_VERSION,
      sourceIdentity,
    }),
    nodes: Object.freeze(nodes),
    diagnostics: Object.freeze(diagnostics),
    syntaxCoverage: Object.freeze({
      parser: MARKDOWN_EDITOR_PROJECTION_PARSER,
      version: MARKDOWN_RENDERER_VERSION,
      kinds: MARKDOWN_EDITOR_REQUIRED_SYNTAX_KINDS,
      presentation: MARKDOWN_EDITOR_KIND_PRESENTATION,
    }),
  })
}

const sameRange = (
  left: MarkdownEditorSourceRange | null,
  right: MarkdownEditorSourceRange | null,
) => {
  if (left === null || right === null) return left === right
  return left.start === right.start && left.end === right.end
}

const sameRangeList = (
  left: readonly MarkdownEditorSourceRange[],
  right: readonly MarkdownEditorSourceRange[],
) =>
  left.length === right.length &&
  left.every((range, index) => sameRange(range, right[index] ?? null))

const diagnosticsEquivalent = (
  left: readonly MarkdownEditorProjectionDiagnostic[],
  right: readonly MarkdownEditorProjectionDiagnostic[],
) =>
  left.length === right.length &&
  left.every((diagnostic, index) => {
    const other = right[index]
    return (
      other !== undefined &&
      diagnostic.code === other.code &&
      diagnostic.message === other.message &&
      diagnostic.blockIdentity === other.blockIdentity &&
      sameRange(diagnostic.rawRange, other.rawRange) &&
      sameRange(diagnostic.normalizedRange, other.normalizedRange)
    )
  })

const tableProjectionsEquivalent = (
  left: MarkdownEditorTableSyntaxProjection | undefined,
  right: MarkdownEditorTableSyntaxProjection | undefined,
): boolean => {
  if (!left || !right) return left === right
  return (
    left.separatorRow === right.separatorRow &&
    left.alignments.length === right.alignments.length &&
    left.alignments.every(
      (alignment, index) => alignment === right.alignments[index],
    ) &&
    left.rows.length === right.rows.length &&
    left.rows.every((row, index) => {
      const other = right.rows[index]
      return (
        other !== undefined &&
        sameRange(row.rawRange, other.rawRange) &&
        sameRange(row.normalizedRange, other.normalizedRange) &&
        sameRangeList(row.rawCellRanges, other.rawCellRanges) &&
        sameRangeList(row.normalizedCellRanges, other.normalizedCellRanges)
      )
    })
  )
}

export const transferMarkdownEditorProjection = (
  projection: MarkdownEditorProjectionResult,
): MarkdownEditorProjectionResult =>
  typeof structuredClone === 'function'
    ? structuredClone(projection)
    : (JSON.parse(JSON.stringify(projection)) as MarkdownEditorProjectionResult)

export const createMarkdownEditorWorkerProjection = (
  rawSource: string,
): MarkdownEditorProjectionResult =>
  transferMarkdownEditorProjection(createMarkdownEditorProjection(rawSource))

export const markdownEditorProjectionsEquivalent = (
  left: MarkdownEditorProjectionResult,
  right: MarkdownEditorProjectionResult,
): boolean => {
  if (!markdownRenderIdentitiesEqual(left, right)) return false
  if (left.syntaxCoverage.parser !== right.syntaxCoverage.parser) return false
  if (left.syntaxCoverage.version !== right.syntaxCoverage.version) return false
  if (left.syntaxCoverage.kinds.length !== right.syntaxCoverage.kinds.length) {
    return false
  }
  if (
    !left.syntaxCoverage.kinds.every(
      (kind, index) => kind === right.syntaxCoverage.kinds[index],
    )
  ) {
    return false
  }
  if (!diagnosticsEquivalent(left.diagnostics, right.diagnostics)) return false
  if (left.nodes.length !== right.nodes.length) return false
  return left.nodes.every((node, index) => {
    const other = right.nodes[index]
    if (!other) return false
    return (
      node.blockIdentity === other.blockIdentity &&
      node.kind === other.kind &&
      node.status === other.status &&
      node.diagnosticCode === other.diagnosticCode &&
      node.presentation === other.presentation &&
      sameRange(node.rawRange, other.rawRange) &&
      sameRange(node.normalizedRange, other.normalizedRange) &&
      sameRangeList(node.rawContentRanges, other.rawContentRanges) &&
      sameRangeList(node.normalizedContentRanges, other.normalizedContentRanges) &&
      sameRangeList(node.rawMarkerRanges, other.rawMarkerRanges) &&
      sameRangeList(node.normalizedMarkerRanges, other.normalizedMarkerRanges) &&
      sameRange(node.parentRawRange, other.parentRawRange) &&
      sameRange(node.parentNormalizedRange, other.parentNormalizedRange) &&
      sameRangeList(node.childRawRanges, other.childRawRanges) &&
      sameRangeList(node.childNormalizedRanges, other.childNormalizedRanges) &&
      tableProjectionsEquivalent(node.table, other.table)
    )
  })
}

export const compareMarkdownEditorProjectionThreads = (
  rawSource: string,
): {
  readonly equivalent: boolean
  readonly main: MarkdownEditorProjectionResult
  readonly worker: MarkdownEditorProjectionResult
} => {
  const main = createMarkdownEditorProjection(rawSource)
  const worker = createMarkdownEditorWorkerProjection(rawSource)
  return Object.freeze({
    equivalent: markdownEditorProjectionsEquivalent(main, worker),
    main,
    worker,
  })
}
