export const MARKDOWN_HTML_IMPORT_SCHEMA_VERSION = 1
export const MARKDOWN_HTML_IMPORT_IMPORTER_VERSION = 'fsusui-html-import/1'

export const MARKDOWN_HTML_IMPORT_BUDGET = Object.freeze({
  maxBytes: 10_000_000,
  maxNodes: 20_000,
  maxDepth: 24,
  maxAttributes: 32,
  maxTableCells: 10_000,
  maxImages: 1_000,
  maxMs: 50,
})

export interface MarkdownHtmlImportBudget {
  readonly maxBytes: number
  readonly maxNodes: number
  readonly maxDepth: number
  readonly maxAttributes: number
  readonly maxTableCells: number
  readonly maxImages: number
  readonly maxMs: number
}

export interface MarkdownHtmlImportSnapshot {
  readonly html?: string
  readonly plain?: string
  readonly markdown?: string
  readonly sourceApplication?: string
  readonly explicit: boolean
}

export type MarkdownHtmlImportFindingKind =
  | 'removed'
  | 'blocked'
  | 'unsupported'

export interface MarkdownHtmlImportFinding {
  readonly kind: MarkdownHtmlImportFindingKind
  readonly code: string
  readonly detail?: string
}

export type MarkdownHtmlImportNode =
  | {
      readonly type: 'element'
      readonly tag: string
      readonly attrs: Readonly<Record<string, string>>
      readonly children: readonly MarkdownHtmlImportNode[]
    }
  | { readonly type: 'text'; readonly value: string }

export interface MarkdownHtmlImportTree {
  readonly schemaVersion: number
  readonly importerVersion: string
  readonly nodes: readonly MarkdownHtmlImportNode[]
}

export type MarkdownHtmlImportReject =
  | 'not-explicit'
  | 'budget-bytes'
  | 'budget-nodes'
  | 'budget-depth'
  | 'budget-table-cells'
  | 'budget-images'
  | 'budget-time'
  | 'cancelled'
  | 'empty'

export interface MarkdownHtmlImportStats {
  readonly bytes: number
  readonly nodes: number
  readonly depth: number
  readonly attributes: number
  readonly tableCells: number
  readonly images: number
  readonly ms: number
}

export type MarkdownHtmlImportOutcome =
  | {
      readonly ok: true
      readonly tree: MarkdownHtmlImportTree
      readonly findings: readonly MarkdownHtmlImportFinding[]
      readonly stats: MarkdownHtmlImportStats
    }
  | {
      readonly ok: false
      readonly code: MarkdownHtmlImportReject
      readonly findings: readonly MarkdownHtmlImportFinding[]
      readonly stats: MarkdownHtmlImportStats
      readonly tree?: MarkdownHtmlImportTree
    }

export interface MarkdownHtmlImportTask {
  cancelled: boolean
}

const FORBIDDEN_TAGS = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'link',
  'meta',
  'base',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'option',
  'svg',
  'math',
  'frame',
  'frameset',
  'applet',
  'video',
  'audio',
  'source',
  'track',
  'canvas',
])

const VOID_TAGS = new Set(['br', 'img', 'hr', 'wbr', 'col', 'area', 'param'])

const ALLOWED_TAGS = new Set([
  'p',
  'div',
  'span',
  'br',
  'hr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'pre',
  'code',
  'ul',
  'ol',
  'li',
  'table',
  'thead',
  'tbody',
  'tr',
  'td',
  'th',
  'a',
  'strong',
  'em',
  'b',
  'i',
  'u',
  's',
  'img',
  'figure',
  'figcaption',
])

const ALLOWED_ATTR = new Set([
  'href',
  'src',
  'alt',
  'title',
  'colspan',
  'rowspan',
  'start',
])

const isControlChar = (code: number) =>
  code <= 8 ||
  code === 11 ||
  code === 12 ||
  (code >= 14 && code <= 31) ||
  code === 127

const DANGEROUS_SCHEME =
  /^(?:javascript|vbscript|data:text\/html|data:image\/svg)/i
const URL_CHAR_REF_RE = /&(#x?[0-9a-f]+|colon|tab|newline);/gi
const SCHEME_PREFIX_RE = /^[a-z][a-z0-9+.-]*:/i
const ALLOWED_SCHEME_RE = /^(?:https?:|mailto:)/i
const CSS_URL_RE = /url\s*\(/i
const CSS_EXPRESSION_RE = /expression\s*\(/i
const ATTR_RE =
  /([a-z_:][\w:.-]*)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+)))?/gi
const CLOSE_TAG_STICKY_RE = /<\/([a-z][\w:-]*)\s*>/iy
const OPEN_TAG_STICKY_RE = /<([a-z][\w:-]*)\b([^>]*?)(\/?)>/iy
const HTML_ESCAPE_RE = /[&<>"']/g
const HTML_ESCAPE_MAP: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}
const EMPTY_FROZEN_ATTRS: Readonly<Record<string, string>> = Object.freeze({})

const decodeUrlCharacterReferences = (value: string) => {
  if (!value.includes('&')) return value
  return value.replace(URL_CHAR_REF_RE, (whole, body: string) => {
    const normalized = body.toLowerCase()
    if (normalized === 'colon') return ':'
    if (normalized === 'tab') return '\t'
    if (normalized === 'newline') return '\n'
    const hex = normalized.startsWith('#x')
    const digits = normalized.slice(hex ? 2 : 1)
    const code = Number.parseInt(digits, hex ? 16 : 10)
    return Number.isFinite(code) ? String.fromCodePoint(code) : whole
  })
}

type OpenElement = {
  tag: string
  attrs: Readonly<Record<string, string>>
  children: MarkdownHtmlImportNode[]
}

const finding = (
  kind: MarkdownHtmlImportFindingKind,
  code: string,
  detail?: string,
): MarkdownHtmlImportFinding =>
  Object.freeze({ kind, code, ...(detail ? { detail } : {}) })

const stripControl = (value: string, findings: MarkdownHtmlImportFinding[]) => {
  const len = value.length
  let firstBad = -1
  for (let i = 0; i < len; i += 1) {
    if (isControlChar(value.charCodeAt(i))) {
      firstBad = i
      break
    }
  }
  if (firstBad === -1) return value
  let cleaned = value.slice(0, firstBad)
  let segStart = firstBad + 1
  for (let i = firstBad + 1; i < len; i += 1) {
    if (isControlChar(value.charCodeAt(i))) {
      if (i > segStart) cleaned += value.slice(segStart, i)
      segStart = i + 1
    }
  }
  if (len > segStart) cleaned += value.slice(segStart)
  findings.push(finding('removed', 'control-character'))
  return cleaned
}

const isSafeUrl = (value: string) => {
  const trimmed = decodeUrlCharacterReferences(value).trim()
  if (trimmed.length === 0) return false
  let schemeProbe = ''
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i)
    if (code > 32 && code !== 127) schemeProbe += trimmed[i]
  }
  if (DANGEROUS_SCHEME.test(schemeProbe)) return false
  if (SCHEME_PREFIX_RE.test(schemeProbe) && !ALLOWED_SCHEME_RE.test(schemeProbe)) {
    return false
  }
  return !CSS_URL_RE.test(trimmed)
}

const parseAttrs = (
  raw: string,
  findings: MarkdownHtmlImportFinding[],
  budget: MarkdownHtmlImportBudget,
  stats: { attributes: number },
): Readonly<Record<string, string>> => {
  if (raw.length === 0) return EMPTY_FROZEN_ATTRS
  let hasNonSpace = false
  for (let i = 0; i < raw.length; i += 1) {
    if (raw.charCodeAt(i) > 32) {
      hasNonSpace = true
      break
    }
  }
  if (!hasNonSpace) return EMPTY_FROZEN_ATTRS

  const attrs: Record<string, string> = {}
  let hasAny = false
  ATTR_RE.lastIndex = 0
  let match: RegExpExecArray | null
  let seen = 0
  while ((match = ATTR_RE.exec(raw))) {
    stats.attributes += 1
    seen += 1
    if (seen > budget.maxAttributes) {
      findings.push(finding('blocked', 'budget-attributes'))
      break
    }
    const name = match[1]!.toLowerCase()
    const rawValue = stripControl(
      match[3] ?? match[4] ?? match[5] ?? '',
      findings,
    )
    const value =
      name === 'href' || name === 'src'
        ? decodeUrlCharacterReferences(rawValue)
        : rawValue
    if (
      name === 'srcdoc' ||
      name.startsWith('on') ||
      name === 'xmlns' ||
      name === 'xlink:href'
    ) {
      findings.push(finding('blocked', `attr:${name}`))
      continue
    }
    if (name === 'style') {
      findings.push(
        CSS_URL_RE.test(value) || CSS_EXPRESSION_RE.test(value)
          ? finding('blocked', 'css-url')
          : finding('removed', 'attr:style'),
      )
      continue
    }
    if (CSS_URL_RE.test(value) || CSS_EXPRESSION_RE.test(value)) {
      findings.push(finding('blocked', 'css-url'))
      continue
    }
    if (!ALLOWED_ATTR.has(name)) {
      findings.push(finding('removed', `attr:${name}`))
      continue
    }
    if ((name === 'href' || name === 'src') && !isSafeUrl(value)) {
      findings.push(finding('blocked', 'dangerous-scheme', value.slice(0, 80)))
      continue
    }
    attrs[name] = value
    hasAny = true
  }
  return hasAny ? Object.freeze(attrs) : EMPTY_FROZEN_ATTRS
}

const SKIP_UNTIL_RE_CACHE = new Map<string, RegExp>()

const skipUntil = (html: string, from: number, endTag: string) => {
  let close = SKIP_UNTIL_RE_CACHE.get(endTag)
  if (!close) {
    close = new RegExp(`</${endTag}\\s*>`, 'gi')
    SKIP_UNTIL_RE_CACHE.set(endTag, close)
  }
  close.lastIndex = from
  const match = close.exec(html)
  return match ? match.index + match[0].length : html.length
}

const utf8Bytes = (value: string | undefined): number => {
  if (!value) return 0
  const len = value.length
  let bytes = 0
  for (let i = 0; i < len; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x7f) {
      bytes += 1
    } else if (code <= 0x7ff) {
      bytes += 2
    } else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4
      i += 1
    } else {
      bytes += 3
    }
  }
  return bytes
}

const serializeNode = (node: MarkdownHtmlImportNode): string => {
  if (node.type === 'text') {
    return node.value.replace(HTML_ESCAPE_RE, (char) => HTML_ESCAPE_MAP[char] ?? char)
  }
  let attrs = ''
  for (const [name, value] of Object.entries(node.attrs)) {
    attrs += ` ${name}="${value.includes('"') ? value.replace(/"/g, '&quot;') : value}"`
  }
  if (VOID_TAGS.has(node.tag) && node.children.length === 0) {
    return `<${node.tag}${attrs}>`
  }
  let inner = ''
  for (let i = 0; i < node.children.length; i += 1) {
    inner += serializeNode(node.children[i]!)
  }
  return `<${node.tag}${attrs}>${inner}</${node.tag}>`
}

export const importMarkdownClipboardSnapshot = (
  snapshot: MarkdownHtmlImportSnapshot,
  options: {
    readonly budget?: MarkdownHtmlImportBudget
    readonly task?: MarkdownHtmlImportTask
    readonly now?: () => number
    readonly signal?: { readonly aborted: boolean }
  } = {},
): MarkdownHtmlImportOutcome => {
  const budget = options.budget ?? MARKDOWN_HTML_IMPORT_BUDGET
  const started = (options.now ?? Date.now)()
  const stats = (): MarkdownHtmlImportStats =>
    Object.freeze({
      bytes,
      nodes,
      depth: maxDepth,
      attributes,
      tableCells,
      images,
      ms: (options.now ?? Date.now)() - started,
    })
  const fail = (
    code: MarkdownHtmlImportReject,
    extra: MarkdownHtmlImportFinding[] = [],
  ): MarkdownHtmlImportOutcome =>
    Object.freeze({
      ok: false,
      code,
      findings: Object.freeze([...findings, ...extra]),
      stats: stats(),
    })

  const findings: MarkdownHtmlImportFinding[] = []
  let nodes = 0
  let maxDepth = 1
  let attributes = 0
  let tableCells = 0
  let images = 0
  const html = snapshot.html ?? ''
  const bytes =
    utf8Bytes(snapshot.html) +
    utf8Bytes(snapshot.plain) +
    utf8Bytes(snapshot.markdown)

  if (!snapshot.explicit)
    return fail('not-explicit', [finding('blocked', 'auto-rich-paste')])
  if (options.task?.cancelled || options.signal?.aborted)
    return fail('cancelled')
  if (bytes > budget.maxBytes) return fail('budget-bytes')
  if (html.length === 0 && !snapshot.plain && !snapshot.markdown)
    return fail('empty')

  const root: OpenElement = { tag: '#root', attrs: EMPTY_FROZEN_ATTRS, children: [] }
  const stack: OpenElement[] = [root]
  const customClock = options.now !== undefined
  const now = options.now ?? Date.now
  const attrStats = { attributes: 0 }

  // Strip closed HTML comments in strict O(N) time while honoring budget.maxMs
  let source = html
  const firstComment = html.indexOf('<!--')
  if (firstComment !== -1) {
    let commentClose = html.indexOf('-->', firstComment + 4)
    if (commentClose !== -1) {
      let stripped = html.slice(0, firstComment)
      let cursor = commentClose + 3
      let commentIter = 0
      while (cursor < html.length) {
        if (customClock || (commentIter & 63) === 0) {
          if (now() - started > budget.maxMs) {
            return fail('budget-time')
          }
        }
        commentIter += 1
        const nextOpen = html.indexOf('<!--', cursor)
        if (nextOpen === -1) {
          stripped += html.slice(cursor)
          break
        }
        commentClose = html.indexOf('-->', nextOpen + 4)
        if (commentClose === -1) {
          stripped += html.slice(cursor)
          break
        }
        if (nextOpen > cursor) stripped += html.slice(cursor, nextOpen)
        cursor = commentClose + 3
      }
      source = stripped
    }
  }

  let index = 0
  const sourceLen = source.length
  let iter = 0
  // Monotone forward cursor for next '>' prevents O(N^2) scans on unclosed tags
  let nextGt = 0
  const findNextGt = (from: number): number => {
    if (nextGt === -1) return -1
    if (nextGt >= from) return nextGt
    nextGt = source.indexOf('>', from)
    return nextGt
  }

  while (index < sourceLen) {
    if (options.task?.cancelled || options.signal?.aborted) {
      attributes = attrStats.attributes
      return fail('cancelled')
    }
    if (customClock || (iter & 63) === 0) {
      if (now() - started > budget.maxMs) {
        attributes = attrStats.attributes
        return fail('budget-time')
      }
    }
    iter += 1

    const ch = source.charCodeAt(index)
    if (ch !== 60 /* '<' */) {
      const next = source.indexOf('<', index)
      const endPos = next === -1 ? sourceLen : next
      const raw = source.slice(index, endPos)
      index = endPos
      const value = stripControl(raw, findings)
      if (value.length > 0) {
        nodes += 1
        if (nodes > budget.maxNodes) {
          attributes = attrStats.attributes
          return fail('budget-nodes')
        }
        stack[stack.length - 1]!.children.push({ type: 'text', value })
      }
      continue
    }

    const nextCh = index + 1 < sourceLen ? source.charCodeAt(index + 1) : 0
    if (nextCh === 33 /* '!' */ || nextCh === 63 /* '?' */) {
      const end = findNextGt(index)
      index = end === -1 ? sourceLen : end + 1
      findings.push(finding('removed', 'declaration'))
      continue
    }

    const close = nextCh === 47 /* '/' */
    let tag = ''
    let rawAttrs = ''
    let selfClosing = false
    let tagEndPos = -1

    // Direct charCode tag scanner (avoids RegExp exec + captures on hot HTML loops)
    const nameStart = close ? index + 2 : index + 1
    if (nameStart < sourceLen) {
      const c0 = source.charCodeAt(nameStart)
      if ((c0 >= 97 && c0 <= 122) || (c0 >= 65 && c0 <= 90)) {
        let p = nameStart + 1
        while (p < sourceLen) {
          const c = source.charCodeAt(p)
          if (
            (c >= 97 && c <= 122) ||
            (c >= 65 && c <= 90) ||
            (c >= 48 && c <= 57) ||
            c === 95 ||
            c === 45 ||
            c === 58
          ) {
            p += 1
          } else {
            break
          }
        }
        if (close) {
          let q = p
          while (
            q < sourceLen &&
            (source.charCodeAt(q) === 32 ||
              source.charCodeAt(q) === 9 ||
              source.charCodeAt(q) === 10 ||
              source.charCodeAt(q) === 13)
          ) {
            q += 1
          }
          if (q < sourceLen && source.charCodeAt(q) === 62 /* '>' */) {
            tag = source.slice(nameStart, p).toLowerCase()
            tagEndPos = q + 1
          }
        } else if (p < sourceLen) {
          const afterName = source.charCodeAt(p)
          if (afterName === 62 /* '>' */) {
            tag = source.slice(nameStart, p).toLowerCase()
            tagEndPos = p + 1
          } else if (
            afterName === 47 /* '/' */ &&
            p + 1 < sourceLen &&
            source.charCodeAt(p + 1) === 62
          ) {
            tag = source.slice(nameStart, p).toLowerCase()
            selfClosing = true
            tagEndPos = p + 2
          } else if (
            afterName === 32 ||
            afterName === 9 ||
            afterName === 10 ||
            afterName === 13 ||
            afterName === 47
          ) {
            const gt = findNextGt(p)
            if (gt !== -1) {
              tag = source.slice(nameStart, p).toLowerCase()
              if (gt > p && source.charCodeAt(gt - 1) === 47 /* '/' */) {
                selfClosing = true
                rawAttrs = source.slice(p, gt - 1)
              } else {
                rawAttrs = source.slice(p, gt)
              }
              tagEndPos = gt + 1
            }
          }
        }
      }
    }

    if (tagEndPos === -1) {
      let tagMatch: RegExpExecArray | null = null
      // Both sticky tag regexes require a closing '>'; skip in O(1) if none remain.
      if (findNextGt(index + 1) !== -1) {
        if (close) {
          CLOSE_TAG_STICKY_RE.lastIndex = index
          tagMatch = CLOSE_TAG_STICKY_RE.exec(source)
        } else {
          OPEN_TAG_STICKY_RE.lastIndex = index
          tagMatch = OPEN_TAG_STICKY_RE.exec(source)
        }
      }
      if (!tagMatch) {
        nodes += 1
        if (nodes > budget.maxNodes) {
          attributes = attrStats.attributes
          return fail('budget-nodes')
        }
        stack[stack.length - 1]!.children.push({ type: 'text', value: '<' })
        index += 1
        continue
      }
      tag = tagMatch[1]!.toLowerCase()
      rawAttrs = close ? '' : (tagMatch[2] ?? '')
      selfClosing = !close && tagMatch[3] === '/'
      tagEndPos = index + tagMatch[0].length
    }

    index = tagEndPos

    if (close) {
      for (let depth = stack.length - 1; depth > 0; depth -= 1) {
        if (stack[depth]!.tag === tag) {
          stack.length = depth
          break
        }
      }
      continue
    }

    if (FORBIDDEN_TAGS.has(tag)) {
      findings.push(finding('blocked', `tag:${tag}`))
      if (!VOID_TAGS.has(tag) && !selfClosing) {
        index = skipUntil(source, index, tag)
      }
      continue
    }

    if (tag === 'td' || tag === 'th') {
      tableCells += 1
      if (tableCells > budget.maxTableCells) {
        attributes = attrStats.attributes
        return fail('budget-table-cells')
      }
    }
    if (tag === 'img') {
      images += 1
      if (images > budget.maxImages) {
        attributes = attrStats.attributes
        return fail('budget-images')
      }
    }

    const depth = stack.length
    if (depth > budget.maxDepth) {
      attributes = attrStats.attributes
      return fail('budget-depth')
    }
    if (depth > maxDepth) maxDepth = depth
    nodes += 1
    if (nodes > budget.maxNodes) {
      attributes = attrStats.attributes
      return fail('budget-nodes')
    }

    const attrs =
      rawAttrs.length === 0
        ? EMPTY_FROZEN_ATTRS
        : parseAttrs(rawAttrs, findings, budget, attrStats)
    if (!ALLOWED_TAGS.has(tag)) {
      findings.push(finding('unsupported', `tag:${tag}`))
      continue
    }

    const children: MarkdownHtmlImportNode[] = []
    const element: OpenElement = { tag, attrs, children }
    const node: MarkdownHtmlImportNode = {
      type: 'element',
      tag,
      attrs,
      children,
    }
    stack[stack.length - 1]!.children.push(node)
    if (!VOID_TAGS.has(tag) && !selfClosing) {
      stack.push(element)
    }
  }
  attributes = attrStats.attributes

  if (snapshot.plain && root.children.length === 0) {
    nodes += 1
    if (nodes > budget.maxNodes) return fail('budget-nodes')
    root.children.push({
      type: 'text',
      value: stripControl(snapshot.plain, findings),
    })
  }

  return Object.freeze({
    ok: true,
    tree: Object.freeze({
      schemaVersion: MARKDOWN_HTML_IMPORT_SCHEMA_VERSION,
      importerVersion: MARKDOWN_HTML_IMPORT_IMPORTER_VERSION,
      nodes: Object.freeze(root.children.slice()),
    }),
    findings: Object.freeze(findings),
    stats: stats(),
  })
}

export interface MarkdownHtmlImportResult {
  readonly html: string
  readonly rejected: readonly string[]
  readonly tree?: MarkdownHtmlImportTree
  readonly findings?: readonly MarkdownHtmlImportFinding[]
}

export const sanitizeMarkdownHtmlImport = (
  html: string,
): MarkdownHtmlImportResult => {
  const outcome = importMarkdownClipboardSnapshot({ html, explicit: true })
  if (outcome.ok === false) {
    return Object.freeze({
      html: '',
      rejected: Object.freeze([outcome.code]),
      findings: outcome.findings,
    })
  }
  return Object.freeze({
    html: outcome.tree.nodes.map(serializeNode).join(''),
    rejected: Object.freeze(
      outcome.findings.map((item) => item.code.replace(/^(?:tag|attr):/, '')),
    ),
    tree: outcome.tree,
    findings: outcome.findings,
  })
}

export type MarkdownHtmlImportMutationKind =
  | 'live-dom-insertion'
  | 'network-load'
  | 'script-execution'
  | 'auto-rich-paste'
  | 'external-service'

export const evaluateMarkdownHtmlImportMutations = (html: string) => {
  const authority = importMarkdownClipboardSnapshot({ html, explicit: true })
  const implicit = importMarkdownClipboardSnapshot({ html, explicit: false })
  const serialized = authority.ok
    ? authority.tree.nodes.map(serializeNode).join('')
    : ''
  return Object.freeze({
    authority,
    mutations: Object.freeze([
      Object.freeze({
        kind: 'live-dom-insertion' as const,
        equivalent:
          typeof document !== 'undefined' && serialized.includes('innerHTML'),
        accepted: false,
      }),
      Object.freeze({
        kind: 'network-load' as const,
        equivalent:
          /https?:\/\//i.test(serialized) &&
          /<(script|iframe|link|img)/i.test(serialized) &&
          Boolean((authority as { fetched?: boolean }).fetched),
        accepted: false,
      }),
      Object.freeze({
        kind: 'script-execution' as const,
        equivalent: /<script/i.test(serialized),
        accepted: false,
      }),
      Object.freeze({
        kind: 'auto-rich-paste' as const,
        equivalent: implicit.ok,
        accepted: false,
      }),
      Object.freeze({
        kind: 'external-service' as const,
        equivalent: false,
        accepted: false,
      }),
    ]),
  })
}
