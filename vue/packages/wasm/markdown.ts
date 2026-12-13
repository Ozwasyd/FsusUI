export const MARKDOWN_RENDERER_VERSION = 'markdown-wasm-contract@2026-07-29'
export const MARKDOWN_RENDER_PARSER = 'fsus-markdown-runtime'

declare const markdownSafeHtmlBrand: unique symbol
declare const markdownSafeRenderResultBrand: unique symbol

export type MarkdownSafeHtml = string & {
  readonly [markdownSafeHtmlBrand]: true
}

export interface MarkdownSafeRenderAuthority {
  readonly [markdownSafeRenderResultBrand]: true
}

export type MarkdownRenderMode = 'article' | 'about' | 'preview' | 'editor'
export type MarkdownRenderFeature =
  | 'code_block'
  | 'latex'
  | 'mermaid'
  | 'table'
  | 'image'
  | 'heading'
  | 'link'
  | 'emphasis'
  | 'footnote'
export type MarkdownPlaceholderKind =
  | 'latex_inline'
  | 'latex_block'
  | 'mermaid_block'

export interface MarkdownRenderMetadata {
  readonly mode: MarkdownRenderMode
  readonly baseUrl: string | null
  readonly allowLatex: boolean
  readonly allowMermaid: boolean
  readonly sourceLength: number
  readonly sourceLineCount?: number
  readonly normalizedSourceLength?: number
  readonly featureCount: number
  readonly placeholderCount: number
  readonly rendererVersion: string
}

export interface MarkdownRenderRequest {
  source: string
  baseUrl?: string | null
  mode?: MarkdownRenderMode
  allowLatex?: boolean
  allowMermaid?: boolean
  contentVersion?: number | string | null
}

export interface MarkdownRenderPlaceholder {
  readonly kind: MarkdownPlaceholderKind
  readonly token: string
  readonly label: string
  readonly line: number
  readonly source?: string
  readonly column?: number
  readonly endLine?: number
  readonly endColumn?: number
  readonly startOffset?: number
  readonly endOffset?: number
}

export interface MarkdownSafeRenderResult extends MarkdownSafeRenderAuthority {
  readonly html: MarkdownSafeHtml
  readonly parser: string
  readonly rawSource: string
  readonly normalizedSource: string
  readonly sourceIdentity: string
  readonly features: readonly MarkdownRenderFeature[]
  readonly placeholders: readonly MarkdownRenderPlaceholder[]
  readonly rendererVersion: string
  readonly metadata?: MarkdownRenderMetadata
}

export type MarkdownRenderChunkKind =
  | 'heading'
  | 'paragraph'
  | 'list'
  | 'table'
  | 'code'
  | 'blockquote'
  | 'latex'
  | 'mermaid'
  | 'footnotes'
  | 'rule'
  | 'generated'

export interface MarkdownRenderChunk {
  readonly key: string
  readonly kind: MarkdownRenderChunkKind
  readonly html: MarkdownSafeHtml
  readonly estimatedSize: number
  readonly htmlStartOffset: number
  readonly htmlEndOffset: number
}

export interface MarkdownRenderTimings {
  readonly initMs: number
  readonly encodeMs: number
  readonly wasmRenderMs: number
  readonly readHtmlMs: number
  readonly readFeaturesMs: number
  readonly readPlaceholdersMs: number
  readonly readMetadataMs: number
  readonly totalMs: number
}

export interface MarkdownRendererSurfaceContract {
  root: string
  detail: string
  body: string
  text: string
  textInlineCode: string
  listItem: string
  listItemInlineCode: string
  paragraph: string
  placeholder: string
  error: string
  mermaid: string
  latex: string
  code: string
}

export const MARKDOWN_RENDERER_SURFACE_CLASSES: MarkdownRendererSurfaceContract =
  Object.freeze({
    root: 'markdown-renderer',
    detail: 'markdown-renderer markdown-renderer--detail',
    body: 'markdown-renderer__body',
    text: 'markdown-renderer__text',
    textInlineCode: 'markdown-renderer__text--inline-code',
    listItem: 'markdown-renderer__list-item',
    listItemInlineCode: 'markdown-renderer__list-item--inline-code',
    paragraph: 'markdown-renderer__paragraph',
    placeholder: 'markdown-renderer__placeholder',
    error: 'markdown-renderer__error',
    mermaid: 'markdown-renderer__mermaid',
    latex: 'markdown-renderer__latex',
    code: 'markdown-renderer__code',
  })

export function normalizeMarkdownSource(input: string): string {
  if (typeof input !== 'string' || input.length === 0) return ''
  const hasBom = input.charCodeAt(0) === 0xfeff
  const hasCr = input.includes('\r')
  if (!hasBom && !hasCr) return input
  let result = hasBom ? input.slice(1) : input
  if (hasCr) {
    result = result.replace(/\r\n?/g, '\n')
  }
  return result
}

const fnv1aUpdate = (hash: number, value: string): number => {
  let h = hash
  for (let i = 0; i < value.length; i += 1) {
    h ^= value.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h
}

const FNV1A_VERSION_SEED = /*#__PURE__*/ Math.imul(
  fnv1aUpdate(0x811c9dc5, MARKDOWN_RENDERER_VERSION) ^ 0,
  0x01000193,
)

export function resolveMarkdownSourceIdentityFromHash(
  sourceHash: number,
  normalizedLength: number,
  payload: Pick<
    MarkdownRenderRequest,
    'baseUrl' | 'mode' | 'allowLatex' | 'allowMermaid'
  >,
): string {
  const baseUrl = payload.baseUrl ?? ''
  const mode = payload.mode ?? 'article'
  const latexFlag = payload.allowLatex === false ? 'no-latex' : 'latex'
  const mermaidFlag = payload.allowMermaid === false ? 'no-mermaid' : 'mermaid'

  let hash = Math.imul(sourceHash ^ 0, 0x01000193)
  hash = fnv1aUpdate(hash, baseUrl)
  hash = Math.imul(hash ^ 0, 0x01000193)
  hash = fnv1aUpdate(hash, mode)
  hash = Math.imul(hash ^ 0, 0x01000193)
  hash = fnv1aUpdate(hash, latexFlag)
  hash = Math.imul(hash ^ 0, 0x01000193)
  hash = fnv1aUpdate(hash, mermaidFlag)

  const totalLen =
    MARKDOWN_RENDERER_VERSION.length +
    normalizedLength +
    baseUrl.length +
    mode.length +
    latexFlag.length +
    mermaidFlag.length +
    5

  return `markdown:${totalLen}:${(hash >>> 0).toString(36)}`
}

export function resolveMarkdownSourceIdentityFromNormalized(
  normalizedSource: string,
  payload: Pick<
    MarkdownRenderRequest,
    'baseUrl' | 'mode' | 'allowLatex' | 'allowMermaid'
  >,
): string {
  const sourceHash = fnv1aUpdate(FNV1A_VERSION_SEED, normalizedSource)
  return resolveMarkdownSourceIdentityFromHash(
    sourceHash,
    normalizedSource.length,
    payload,
  )
}

export function resolveMarkdownSourceIdentity(
  request: MarkdownRenderRequest | string,
): string {
  const payload = typeof request === 'string' ? { source: request } : request
  return resolveMarkdownSourceIdentityFromNormalized(
    normalizeMarkdownSource(payload.source),
    payload,
  )
}

export function escapeMarkdownHtml(input: string): string {
  return String(input).replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&':
        return '&amp;'
      case '<':
        return '&lt;'
      case '>':
        return '&gt;'
      case '"':
        return '&quot;'
      case "'":
        return '&#39;'
      default:
        return char
    }
  })
}

function hasInlineDollarMath(source: string): boolean {
  const len = source.length
  let pos = 0
  while (pos < len) {
    const hit = source.indexOf('$', pos)
    if (hit < 0) return false
    let bs = 0
    while (hit > bs && source.charCodeAt(hit - 1 - bs) === 92) bs += 1
    if ((bs & 1) === 1) {
      pos = hit + 1
      continue
    }
    if (hit + 1 < len && source.charCodeAt(hit + 1) === 36) {
      const close = source.indexOf('$$', hit + 2)
      if (close > hit + 2 && source.slice(hit + 2, close).trim().length > 0) {
        return true
      }
      pos = hit + 2
      continue
    }
    if (hit + 1 >= len) return false
    const next = source.charCodeAt(hit + 1)
    if (next === 32 || next === 9 || next === 10 || next === 13) {
      pos = hit + 1
      continue
    }
    let cursor = hit + 1
    while (cursor < len) {
      const close = source.indexOf('$', cursor)
      if (close < 0) return false
      const span = source.slice(cursor, close)
      if (span.includes('\n') || span.includes('\r')) break
      if (span.includes('`')) {
        let btPos = source.indexOf('`', cursor)
        let hasCodeSpan = false
        while (btPos >= 0 && btPos < close) {
          let run = 1
          while (btPos + run < len && source.charCodeAt(btPos + run) === 96) run += 1
          let btBs = 0
          while (btPos > btBs && source.charCodeAt(btPos - 1 - btBs) === 92) btBs += 1
          if ((btBs & 1) === 0) {
            let scan = btPos + run
            while (scan < len) {
              const btClose = source.indexOf('`', scan)
              if (btClose < 0) break
              let closeRun = 1
              while (btClose + closeRun < len && source.charCodeAt(btClose + closeRun) === 96) {
                closeRun += 1
              }
              if (closeRun === run) {
                hasCodeSpan = true
                break
              }
              scan = btClose + closeRun
            }
            if (hasCodeSpan) break
          }
          btPos = source.indexOf('`', btPos + run)
        }
        if (hasCodeSpan) break
      }
      let closeBs = 0
      while (close > closeBs && source.charCodeAt(close - 1 - closeBs) === 92) {
        closeBs += 1
      }
      if ((closeBs & 1) === 1) {
        cursor = close + 1
        continue
      }
      const prev = source.charCodeAt(close - 1)
      const after = close + 1 < len ? source.charCodeAt(close + 1) : 0
      const validClose =
        close > hit + 1 &&
        prev !== 32 &&
        prev !== 9 &&
        prev !== 10 &&
        prev !== 13 &&
        !(after >= 48 && after <= 57)
      if (validClose) return true
      break
    }
    pos = hit + 1
  }
  return false
}

export function detectMarkdownFeatures(
  source: string,
): MarkdownRenderFeature[] {
  const normalized = normalizeMarkdownSource(source)
  const features = new Set<MarkdownRenderFeature>()

  if (normalized.includes('```') || normalized.includes('~~~')) {
    features.add('code_block')
  }
  if (
    normalized.includes('$$') ||
    normalized.includes('\\(') ||
    normalized.includes('\\[') ||
    hasInlineDollarMath(normalized)
  ) {
    features.add('latex')
  }
  if (normalized.includes('```mermaid') || normalized.includes(':::mermaid')) {
    features.add('mermaid')
  }
  if (normalized.includes('|')) {
    features.add('table')
  }
  if (normalized.includes('![')) {
    features.add('image')
  }
  if (normalized.includes('#')) {
    features.add('heading')
  }
  if (normalized.includes('](')) {
    features.add('link')
  }
  if (normalized.includes('[^')) {
    features.add('footnote')
  }

  return [...features]
}

export function detectMarkdownPlaceholders(
  source: string,
): MarkdownRenderPlaceholder[] {
  const normalized = normalizeMarkdownSource(source)
  const placeholders: MarkdownRenderPlaceholder[] = []
  const lines = normalized.split('\n')

  lines.forEach((line, index) => {
    const trimmed = line.trimStart()
    if (trimmed.startsWith('```mermaid')) {
      placeholders.push({
        kind: 'mermaid_block',
        token: 'mermaid',
        label: 'Mermaid 图表将在 Wasm 渲染器中占位',
        line: index + 1,
      })
      return
    }

    if (trimmed === '$$' || trimmed.startsWith('$$ ')) {
      placeholders.push({
        kind: 'latex_block',
        token: 'latex-block',
        label: 'LaTeX 块公式将在 Wasm 渲染器中占位',
        line: index + 1,
      })
      return
    }

    if (
      line.includes('\\(') ||
      line.includes('\\[') ||
      hasInlineDollarMath(line)
    ) {
      placeholders.push({
        kind: 'latex_inline',
        token: 'latex-inline',
        label: 'LaTeX 行内公式将在 Wasm 渲染器中占位',
        line: index + 1,
      })
    }
  })

  return placeholders
}
