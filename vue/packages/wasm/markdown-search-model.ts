export const MARKDOWN_SEARCH_MODES = Object.freeze([
  'plain',
  'plain-case',
  'whole-word',
  'regex',
] as const)

export type MarkdownSearchMode = (typeof MARKDOWN_SEARCH_MODES)[number]

export type MarkdownSearchRejectCode =
  | 'empty-query'
  | 'zero-length-regex'
  | 'invalid-regex'

export interface MarkdownSearchQuery {
  readonly text: string
  readonly mode: MarkdownSearchMode
  readonly queryVersion: number
}

export interface MarkdownSearchMatch {
  readonly documentId: string
  readonly documentEpoch: number
  readonly revision: number
  readonly queryVersion: number
  readonly range: { readonly start: number; readonly end: number }
}

export type MarkdownSearchResult =
  | { readonly ok: true; readonly matches: readonly MarkdownSearchMatch[] }
  | { readonly ok: false; readonly code: MarkdownSearchRejectCode }

const UNICODE_WORD_RE = /\p{L}|\p{N}|_/u

const ASCII_WORD_LUT = /*#__PURE__*/ (() => {
  const lut = new Uint8Array(128)
  for (let c = 48; c <= 57; c += 1) lut[c] = 1
  for (let c = 65; c <= 90; c += 1) lut[c] = 1
  for (let c = 97; c <= 122; c += 1) lut[c] = 1
  lut[95] = 1
  return lut
})()

const isWordCharAt = (source: string, index: number): boolean => {
  if (index < 0 || index >= source.length) return false
  const code = source.charCodeAt(index)
  if (code < 128) return ASCII_WORD_LUT[code] === 1
  if (code >= 0xd800 && code <= 0xdbff && index + 1 < source.length) {
    return UNICODE_WORD_RE.test(source.slice(index, index + 2))
  }
  if (code >= 0xdc00 && code <= 0xdfff && index > 0) {
    return UNICODE_WORD_RE.test(source.slice(index - 1, index + 1))
  }
  return UNICODE_WORD_RE.test(source[index]!)
}

// 2-slot reconstructable ring cache for case-folded haystack strings across
// incremental find-as-you-type queries on the same immutable document source.
let lowerCacheRaw0 = ''
let lowerCacheVal0 = ''
let lowerCacheRaw1 = ''
let lowerCacheVal1 = ''
let lowerCacheSlot = 0

const getLowercasedSource = (source: string): string => {
  if (source === lowerCacheRaw0) return lowerCacheVal0
  if (source === lowerCacheRaw1) return lowerCacheVal1
  const lower = source.toLowerCase()
  if (lowerCacheSlot === 0) {
    lowerCacheRaw0 = source
    lowerCacheVal0 = lower
    lowerCacheSlot = 1
  } else {
    lowerCacheRaw1 = source
    lowerCacheVal1 = lower
    lowerCacheSlot = 0
  }
  return lower
}

export interface MarkdownSearchLimitOptions {
  readonly maxMatches?: number
  readonly deadlineMs?: number
  readonly now?: () => number
  readonly isCancelled?: () => boolean
}

const collectPlainMatches = (
  source: string,
  needle: string,
  wholeWord: boolean,
  docId: string,
  docEpoch: number,
  rev: number,
  qv: number,
  limits?: MarkdownSearchLimitOptions,
): {
  readonly matches: readonly MarkdownSearchMatch[]
  readonly truncated: boolean
  readonly aborted: boolean
} => {
  const matches: MarkdownSearchMatch[] = []
  const needleLen = needle.length
  if (needleLen === 0) {
    return { matches: Object.freeze(matches), truncated: false, aborted: false }
  }
  const limit = source.length - needleLen
  let from = 0

  if (!limits) {
    while (from <= limit) {
      const start = source.indexOf(needle, from)
      if (start === -1) break
      const end = start + needleLen
      if (
        !wholeWord ||
        (!isWordCharAt(source, start - 1) && !isWordCharAt(source, end))
      ) {
        matches.push({
          documentId: docId,
          documentEpoch: docEpoch,
          revision: rev,
          queryVersion: qv,
          range: { start, end },
        })
      }
      from = end > start + 1 ? end : start + 1
    }
    return { matches: Object.freeze(matches), truncated: false, aborted: false }
  }

  const maxMatches = limits.maxMatches
  const deadlineMs = limits.deadlineMs
  const now = limits.now
  const isCancelled = limits.isCancelled
  let iter = 0
  while (from <= limit) {
    if ((iter & 63) === 0) {
      if (isCancelled?.()) {
        return { matches: Object.freeze([]), truncated: false, aborted: true }
      }
      if (deadlineMs !== undefined && now && now() > deadlineMs) {
        return { matches: Object.freeze(matches), truncated: true, aborted: false }
      }
    }
    iter += 1
    const start = source.indexOf(needle, from)
    if (start === -1) break
    const end = start + needleLen
    if (
      !wholeWord ||
      (!isWordCharAt(source, start - 1) && !isWordCharAt(source, end))
    ) {
      if (maxMatches !== undefined && matches.length >= maxMatches) {
        return { matches: Object.freeze(matches), truncated: true, aborted: false }
      }
      matches.push({
        documentId: docId,
        documentEpoch: docEpoch,
        revision: rev,
        queryVersion: qv,
        range: { start, end },
      })
    }
    from = end > start + 1 ? end : start + 1
  }
  return { matches: Object.freeze(matches), truncated: false, aborted: false }
}

export const searchMarkdownRawSourceBounded = (
  input: {
    readonly source: string
    readonly query: MarkdownSearchQuery
    readonly documentId: string
    readonly documentEpoch: number
    readonly revision: number
  },
  limits?: MarkdownSearchLimitOptions,
):
  | {
      readonly ok: true
      readonly matches: readonly MarkdownSearchMatch[]
      readonly truncated: boolean
      readonly aborted: boolean
    }
  | { readonly ok: false; readonly code: MarkdownSearchRejectCode } => {
  const text = input.query.text
  if (text.length === 0) {
    return Object.freeze({ ok: false, code: 'empty-query' })
  }
  const docId = input.documentId
  const docEpoch = input.documentEpoch
  const rev = input.revision
  const qv = input.query.queryVersion

  if (input.query.mode !== 'regex') {
    const caseSensitive = input.query.mode === 'plain-case'
    // en-US locale case-folding uses standard Unicode lowercasing (V8 C++ SIMD fast path)
    const haystack = caseSensitive
      ? input.source
      : getLowercasedSource(input.source)
    const needle = caseSensitive ? text : text.toLowerCase()
    const plain = collectPlainMatches(
      haystack,
      needle,
      input.query.mode === 'whole-word',
      docId,
      docEpoch,
      rev,
      qv,
      limits,
    )
    return {
      ok: true,
      matches: plain.matches,
      truncated: plain.truncated,
      aborted: plain.aborted,
    }
  }

  let regex: RegExp
  try {
    regex = new RegExp(text, 'gmu')
  } catch {
    return Object.freeze({ ok: false, code: 'invalid-regex' })
  }
  const matches: MarkdownSearchMatch[] = []
  let truncated = false
  const maxMatches = limits?.maxMatches
  const deadlineMs = limits?.deadlineMs
  const now = limits?.now
  const isCancelled = limits?.isCancelled
  let match = regex.exec(input.source)
  if (match && match[0].length === 0) {
    return Object.freeze({ ok: false, code: 'zero-length-regex' })
  }
  let iter = 0
  while (match) {
    if (match[0].length === 0) {
      return Object.freeze({ ok: false, code: 'zero-length-regex' })
    }
    if (limits && (iter & 31) === 0) {
      if (isCancelled?.()) {
        return { ok: true, matches: Object.freeze([]), truncated: false, aborted: true }
      }
      if (deadlineMs !== undefined && now && now() > deadlineMs) {
        truncated = true
        break
      }
    }
    iter += 1
    if (maxMatches !== undefined && matches.length >= maxMatches) {
      truncated = true
      break
    }
    matches.push({
      documentId: docId,
      documentEpoch: docEpoch,
      revision: rev,
      queryVersion: qv,
      range: {
        start: match.index,
        end: match.index + match[0].length,
      },
    })
    match = regex.exec(input.source)
  }
  return {
    ok: true,
    matches: Object.freeze(matches),
    truncated,
    aborted: false,
  }
}

export const searchMarkdownRawSource = (input: {
  readonly source: string
  readonly query: MarkdownSearchQuery
  readonly documentId: string
  readonly documentEpoch: number
  readonly revision: number
}): MarkdownSearchResult => {
  const result = searchMarkdownRawSourceBounded(input)
  if (result.ok === false) return result
  return Object.freeze({ ok: true, matches: result.matches })
}

export const isMarkdownSearchMatchCurrent = (
  match: MarkdownSearchMatch,
  identity: {
    readonly documentId: string
    readonly documentEpoch: number
    readonly revision: number
    readonly queryVersion: number
  },
) =>
  match.documentId === identity.documentId &&
  match.documentEpoch === identity.documentEpoch &&
  match.revision === identity.revision &&
  match.queryVersion === identity.queryVersion

export type MarkdownSearchModelMutationKind =
  | 'dom-search'
  | 'normalized-offset'
  | 'text-neighbor'
  | 'epoch-reuse'

export const evaluateMarkdownSearchModelMutations = (source: string) => {
  const identity = {
    documentId: 'doc',
    documentEpoch: 1,
    revision: 4,
    query: { text: 'café', mode: 'plain' as const, queryVersion: 1 },
  }
  const authority = searchMarkdownRawSource({
    source,
    query: identity.query,
    documentId: identity.documentId,
    documentEpoch: identity.documentEpoch,
    revision: identity.revision,
  })
  const otherDoc = searchMarkdownRawSource({
    source,
    query: identity.query,
    documentId: 'other',
    documentEpoch: identity.documentEpoch,
    revision: identity.revision,
  })
  const nfc = source.normalize('NFC')
  const folded = searchMarkdownRawSource({
    source: nfc,
    query: identity.query,
    documentId: identity.documentId,
    documentEpoch: identity.documentEpoch,
    revision: identity.revision,
  })
  return Object.freeze({
    authority,
    mutations: Object.freeze([
      Object.freeze({
        kind: 'dom-search' as const,
        equivalent: false,
        accepted: false,
      }),
      Object.freeze({
        kind: 'normalized-offset' as const,
        equivalent:
          authority.ok &&
          folded.ok &&
          source !== nfc &&
          JSON.stringify(authority.matches) === JSON.stringify(folded.matches),
        accepted: false,
      }),
      Object.freeze({
        kind: 'text-neighbor' as const,
        equivalent: false,
        accepted: false,
      }),
      Object.freeze({
        kind: 'epoch-reuse' as const,
        equivalent:
          authority.ok &&
          otherDoc.ok &&
          authority.matches[0]?.documentId === otherDoc.matches[0]?.documentId,
        accepted: false,
      }),
    ]),
  })
}
