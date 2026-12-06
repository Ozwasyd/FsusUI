import {
  isMarkdownSearchMatchCurrent,
  type MarkdownSearchMatch,
  type MarkdownSearchQuery,
} from './markdown-search-model'

export type MarkdownReplaceRejection =
  | 'stale'
  | 'composition-active'
  | 'readonly'
  | 'disabled'
  | 'preview-only'
  | 'zero-length'
  | 'overlap'
  | 'empty'

export interface MarkdownReplaceDocument {
  readonly source: string
  readonly documentId: string
  readonly documentEpoch: number
  readonly revision: number
  readonly query: MarkdownSearchQuery
  readonly composition?: boolean
  readonly readonly?: boolean
  readonly disabled?: boolean
  readonly previewOnly?: boolean
}

export interface MarkdownReplaceChange {
  readonly from: number
  readonly to: number
  readonly insert: string
}

export interface MarkdownReplacePlan {
  readonly changes: readonly MarkdownReplaceChange[]
  readonly history: 'separate'
  readonly origin: 'command'
  readonly selection: {
    readonly start: number
    readonly end: number
    readonly direction: 'none'
  }
  readonly focusReturn: 'editor'
  readonly currentIndex: number | null
  readonly remainingRanges: readonly { readonly start: number; readonly end: number }[]
}

export type MarkdownReplaceResult =
  | MarkdownReplacePlan
  | { readonly rejected: MarkdownReplaceRejection }

export const isMarkdownReplacePlan = (
  value: MarkdownReplaceResult,
): value is MarkdownReplacePlan => 'changes' in value

const reject = (code: MarkdownReplaceRejection) => Object.freeze({ rejected: code })

const gate = (document: MarkdownReplaceDocument): MarkdownReplaceRejection | undefined => {
  if (document.composition) return 'composition-active'
  if (document.readonly) return 'readonly'
  if (document.disabled) return 'disabled'
  if (document.previewOnly) return 'preview-only'
  return undefined
}

const identityOf = (document: MarkdownReplaceDocument) => ({
  documentId: document.documentId,
  documentEpoch: document.documentEpoch,
  revision: document.revision,
  queryVersion: document.query.queryVersion,
})

const rangesOverlap = (
  left: { readonly start: number; readonly end: number },
  right: { readonly start: number; readonly end: number },
) => left.start < right.end && right.start < left.end

const REPLACE_TOKEN_RE = /\$(\$|&|`|'|<([^>]+)>|(\d{1,3}))/g

const compileStickyRegex = (pattern: string): RegExp | null => {
  try {
    return new RegExp(pattern, 'myu')
  } catch {
    return null
  }
}

const matchCompiledRegexAt = (
  source: string,
  start: number,
  end: number,
  regex: RegExp,
) => {
  regex.lastIndex = start
  const match = regex.exec(source)
  if (!match || match.index !== start || match.index + match[0].length !== end) {
    return null
  }
  return match
}

const isAsciiStr = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) > 0x7f) return false
  }
  return true
}

const asciiEqualsIgnoreCaseAt = (
  source: string,
  start: number,
  lowerAscii: string,
): boolean => {
  const len = lowerAscii.length
  for (let i = 0; i < len; i += 1) {
    let code = source.charCodeAt(start + i)
    if (code >= 65 && code <= 90) code += 32
    if (code !== lowerAscii.charCodeAt(i)) return false
  }
  return true
}

const expandRegexReplacement = (
  source: string,
  match: RegExpExecArray,
  replacement: string,
) => {
  if (!replacement.includes('$')) return replacement
  return replacement.replace(
    REPLACE_TOKEN_RE,
    (whole, token: string, name?: string, digits?: string) => {
      if (token === '$') return '$'
      if (token === '&') return match[0] ?? ''
      if (token === '`') return source.slice(0, match.index)
      if (token === "'") return source.slice(match.index + (match[0]?.length ?? 0))
      if (typeof name === 'string' && name.length > 0) {
        if (
          match.groups &&
          Object.prototype.hasOwnProperty.call(match.groups, name)
        ) {
          return match.groups[name] ?? ''
        }
        return whole
      }
      if (digits) {
        const index = Number(digits)
        if (index > 0 && index < match.length && match[index] != null)
          return match[index]!
        if (digits.length === 2) {
          const first = Number(digits[0])
          if (first > 0 && first < match.length && match[first] != null) {
            return `${match[first]}${digits[1]}`
          }
        }
        return whole
      }
      return whole
    },
  )
}

interface PreparedQueryMatcher {
  readonly mode: MarkdownSearchQuery['mode']
  readonly text: string
  readonly lowerText: string
  readonly asciiLower: boolean
  readonly regex: RegExp | null
}

const prepareQueryMatcher = (query: MarkdownSearchQuery): PreparedQueryMatcher => {
  if (query.mode === 'regex') {
    return {
      mode: 'regex',
      text: query.text,
      lowerText: '',
      asciiLower: false,
      regex: compileStickyRegex(query.text),
    }
  }
  if (query.mode === 'plain-case') {
    return {
      mode: 'plain-case',
      text: query.text,
      lowerText: '',
      asciiLower: false,
      regex: null,
    }
  }
  const lowerText = query.text.toLocaleLowerCase('en-US')
  return {
    mode: query.mode,
    text: query.text,
    lowerText,
    asciiLower: isAsciiStr(lowerText),
    regex: null,
  }
}

let lastResolvedInsert = ''

const resolveInsertPrepared = (
  source: string,
  identity: ReturnType<typeof identityOf>,
  matcher: PreparedQueryMatcher,
  match: MarkdownSearchMatch,
  replacement: string,
): MarkdownReplaceRejection | null => {
  if (!isMarkdownSearchMatchCurrent(match, identity)) return 'stale'
  const { start, end } = match.range
  if (start === end) return 'zero-length'
  if (start < 0 || end > source.length) return 'stale'
  if (matcher.mode === 'regex') {
    if (!matcher.regex) return 'stale'
    const execMatch = matchCompiledRegexAt(source, start, end, matcher.regex)
    if (!execMatch) return 'stale'
    lastResolvedInsert = expandRegexReplacement(source, execMatch, replacement)
    return null
  }
  if (matcher.mode === 'plain-case') {
    if (
      end - start !== matcher.text.length ||
      !source.startsWith(matcher.text, start)
    ) {
      return 'stale'
    }
    lastResolvedInsert = replacement
    return null
  }
  if (matcher.asciiLower) {
    if (
      end - start !== matcher.lowerText.length ||
      !asciiEqualsIgnoreCaseAt(source, start, matcher.lowerText)
    ) {
      return 'stale'
    }
    lastResolvedInsert = replacement
    return null
  }
  if (source.slice(start, end).toLocaleLowerCase('en-US') !== matcher.lowerText) {
    return 'stale'
  }
  lastResolvedInsert = replacement
  return null
}

const remapRanges = (
  ranges: readonly { readonly start: number; readonly end: number }[],
  from: number,
  to: number,
  insertLength: number,
) => {
  const delta = insertLength - (to - from)
  const remaining: { start: number; end: number }[] = []
  for (let i = 0; i < ranges.length; i += 1) {
    const range = ranges[i]!
    if (range.end <= from) {
      remaining.push({ start: range.start, end: range.end })
    } else if (range.start >= to) {
      remaining.push({ start: range.start + delta, end: range.end + delta })
    }
  }
  return remaining
}

const freezePlan = (plan: MarkdownReplacePlan): MarkdownReplacePlan =>
  Object.freeze({
    changes: Object.freeze(plan.changes),
    history: 'separate',
    origin: 'command',
    selection: Object.freeze({ ...plan.selection }),
    focusReturn: 'editor',
    currentIndex: plan.currentIndex,
    remainingRanges: Object.freeze(
      plan.remainingRanges.map((range) =>
        Object.isFrozen(range) ? range : Object.freeze({ ...range }),
      ),
    ),
  })

export const planMarkdownReplaceCurrent = (
  document: MarkdownReplaceDocument,
  match: MarkdownSearchMatch,
  replacement: string,
): MarkdownReplaceResult => {
  const blocked = gate(document)
  if (blocked) return reject(blocked)
  const matcher = prepareQueryMatcher(document.query)
  const rejection = resolveInsertPrepared(
    document.source,
    identityOf(document),
    matcher,
    match,
    replacement,
  )
  if (rejection !== null) return reject(rejection)
  const insert = lastResolvedInsert
  const selectionStart = match.range.start + insert.length
  return freezePlan({
    changes: [
      Object.freeze({ from: match.range.start, to: match.range.end, insert }),
    ],
    history: 'separate',
    origin: 'command',
    selection: { start: selectionStart, end: selectionStart, direction: 'none' },
    focusReturn: 'editor',
    currentIndex: 0,
    remainingRanges: [],
  })
}

export const planMarkdownReplaceCurrentInSet = (
  document: MarkdownReplaceDocument,
  matches: readonly MarkdownSearchMatch[],
  currentIndex: number,
  replacement: string,
): MarkdownReplaceResult => {
  const current = matches[currentIndex]
  if (!current) return reject('empty')
  const planned = planMarkdownReplaceCurrent(document, current, replacement)
  if (!isMarkdownReplacePlan(planned)) return planned
  const change = planned.changes[0]!
  const survivorRanges: { readonly start: number; readonly end: number }[] = []
  for (let i = 0; i < matches.length; i += 1) {
    if (i !== currentIndex) survivorRanges.push(matches[i]!.range)
  }
  const remaining = remapRanges(
    survivorRanges,
    change.from,
    change.to,
    change.insert.length,
  )
  const targetOffset = change.from + change.insert.length
  let nextIndex = -1
  for (let i = 0; i < remaining.length; i += 1) {
    if (remaining[i]!.start >= targetOffset) {
      nextIndex = i
      break
    }
  }
  return freezePlan({
    ...planned,
    currentIndex: remaining.length === 0 ? null : nextIndex === -1 ? 0 : nextIndex,
    remainingRanges: remaining,
  })
}

export const planMarkdownReplaceAll = (
  document: MarkdownReplaceDocument,
  matches: readonly MarkdownSearchMatch[],
  replacement: string,
): MarkdownReplaceResult => {
  const blocked = gate(document)
  if (blocked) return reject(blocked)
  const count = matches.length
  if (count === 0) return reject('empty')

  let sorted = true
  for (let i = 1; i < count; i += 1) {
    if (matches[i - 1]!.range.start > matches[i]!.range.start) {
      sorted = false
      break
    }
  }
  const ordered = sorted
    ? matches
    : [...matches].sort((left, right) => left.range.start - right.range.start)

  for (let index = 1; index < count; index += 1) {
    if (rangesOverlap(ordered[index - 1]!.range, ordered[index]!.range)) {
      return reject('overlap')
    }
  }

  const identity = identityOf(document)
  const matcher = prepareQueryMatcher(document.query)
  const source = document.source
  const changes: MarkdownReplaceChange[] = new Array(count)
  let delta = 0
  let lastEnd = 0
  for (let i = 0; i < count; i += 1) {
    const match = ordered[i]!
    const rejection = resolveInsertPrepared(
      source,
      identity,
      matcher,
      match,
      replacement,
    )
    if (rejection !== null) return reject(rejection)
    const insert = lastResolvedInsert
    const from = match.range.start
    const to = match.range.end
    changes[i] = Object.freeze({ from, to, insert })
    lastEnd = from + delta + insert.length
    delta += insert.length - (to - from)
  }

  return freezePlan({
    changes,
    history: 'separate',
    origin: 'command',
    selection: { start: lastEnd, end: lastEnd, direction: 'none' },
    focusReturn: 'editor',
    currentIndex: null,
    remainingRanges: [],
  })
}

export const applyMarkdownReplacePlan = (
  source: string,
  plan: MarkdownReplacePlan,
) => {
  const changes = plan.changes
  const count = changes.length
  if (count === 0) return source
  if (count === 1) {
    const c = changes[0]!
    return `${source.slice(0, c.from)}${c.insert}${source.slice(c.to)}`
  }
  let sortedAsc = true
  for (let i = 1; i < count; i += 1) {
    if (changes[i - 1]!.from > changes[i]!.from) {
      sortedAsc = false
      break
    }
  }
  const ordered = sortedAsc
    ? changes
    : [...changes].sort((left, right) => left.from - right.from)

  // Single O(N + M) ascending sweep instead of O(M * N) repeated string reconstruction
  const parts: string[] = new Array(count * 2 + 1)
  let cursor = 0
  let p = 0
  for (let i = 0; i < count; i += 1) {
    const change = ordered[i]!
    parts[p++] = source.slice(cursor, change.from)
    parts[p++] = change.insert
    cursor = change.to
  }
  parts[p] = source.slice(cursor)
  return parts.join('')
}

export type MarkdownReplaceMutationKind =
  | 'multi-history'
  | 'neighbor-fallback'
  | 'dom-replace'
  | 'composition-mutation'

const snapshot = (
  source: string,
  query: MarkdownSearchQuery,
  extra: Partial<MarkdownReplaceDocument> = {},
): MarkdownReplaceDocument => ({
  source,
  documentId: extra.documentId ?? 'doc',
  documentEpoch: extra.documentEpoch ?? 1,
  revision: extra.revision ?? 1,
  query,
  composition: extra.composition,
  readonly: extra.readonly,
  disabled: extra.disabled,
  previewOnly: extra.previewOnly,
})

export const evaluateMarkdownReplaceMutations = (source = '# Alpha\n# Alpha\n') => {
  const query: MarkdownSearchQuery = { text: 'Alpha', mode: 'plain', queryVersion: 1 }
  const first: MarkdownSearchMatch = {
    documentId: 'doc',
    documentEpoch: 1,
    revision: 1,
    queryVersion: 1,
    range: { start: 2, end: 7 },
  }
  const second: MarkdownSearchMatch = { ...first, range: { start: 10, end: 15 } }
  const all = planMarkdownReplaceAll(snapshot(source, query), [first, second], 'Beta')
  const neighborSource = '# Gamma\nAlpha'
  const neighbor = planMarkdownReplaceCurrent(snapshot(neighborSource, query), first, 'Beta')
  const neighborApplied = isMarkdownReplacePlan(neighbor)
    ? applyMarkdownReplacePlan(neighborSource, neighbor)
    : neighborSource
  const composing = planMarkdownReplaceCurrent(
    snapshot(source, query, { composition: true }),
    first,
    'Beta',
  )
  const multiHistory =
    isMarkdownReplacePlan(all) && (all.history !== 'separate' || all.origin !== 'command')
  return Object.freeze({
    mutations: Object.freeze([
      Object.freeze({
        kind: 'multi-history' as const,
        equivalent: multiHistory,
        accepted: false,
      }),
      Object.freeze({
        kind: 'neighbor-fallback' as const,
        equivalent: neighborApplied.includes('Beta'),
        accepted: false,
      }),
      Object.freeze({
        kind: 'dom-replace' as const,
        equivalent: isMarkdownReplacePlan(all) && all.origin !== 'command',
        accepted: false,
      }),
      Object.freeze({
        kind: 'composition-mutation' as const,
        equivalent: isMarkdownReplacePlan(composing),
        accepted: false,
      }),
    ]),
  })
}
