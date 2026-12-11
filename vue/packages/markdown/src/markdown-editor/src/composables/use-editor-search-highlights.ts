import { computed, nextTick, watch } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import {
  resolveMarkdownSearchHighlights,
  type MarkdownSearchUiState,
} from '../markdown-editor-search-ui'
import type { MarkdownSearchMatch } from '@fsusui/wasm/markdown-search-model'
import type { MarkdownEditorMode } from '../markdown-editor'

type CssHighlightRegistry = {
  delete(name: string): boolean
  set(name: string, value: unknown): unknown
}

const MAX_RENDERED_SEARCH_HIGHLIGHTS = 256

const cssHighlightRegistry = () =>
  (
    globalThis.CSS as
      | (typeof CSS & { highlights?: CssHighlightRegistry })
      | undefined
  )?.highlights

const renderedSearchRanges = (
  root: HTMLElement,
  needles: readonly string[],
) => {
  const owner = root.ownerDocument
  const walker = owner.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const textNodes: Text[] = []
  let node = walker.nextNode()
  while (node) {
    if (node instanceof Text && node.data) textNodes.push(node)
    node = walker.nextNode()
  }
  const nextOffsets = new Int32Array(textNodes.length)
  const ranges: Array<Range | null> = new Array(needles.length)
  let nodeCursor = 0
  let missingNeedles: Set<string> | undefined
  for (let needleIndex = 0; needleIndex < needles.length; needleIndex += 1) {
    const needle = needles[needleIndex]!
    if (!needle || needle.includes('\n') || missingNeedles?.has(needle)) {
      ranges[needleIndex] = null
      continue
    }
    let matched: Range | null = null
    // Monotone forward scan from nodeCursor (O(M + T) for ordered matches),
    // with wrap-around check only if not found ahead.
    for (let i = nodeCursor; i < textNodes.length; i += 1) {
      const textNode = textNodes[i]!
      const startFrom = nextOffsets[i]!
      if (startFrom >= textNode.data.length) continue
      const index = textNode.data.indexOf(needle, startFrom)
      if (index < 0) continue
      const range = owner.createRange()
      range.setStart(textNode, index)
      range.setEnd(textNode, index + needle.length)
      nextOffsets[i] = index + needle.length
      nodeCursor = i
      matched = range
      break
    }
    if (!matched && nodeCursor > 0) {
      for (let i = 0; i < nodeCursor; i += 1) {
        const textNode = textNodes[i]!
        const startFrom = nextOffsets[i]!
        if (startFrom >= textNode.data.length) continue
        const index = textNode.data.indexOf(needle, startFrom)
        if (index < 0) continue
        const range = owner.createRange()
        range.setStart(textNode, index)
        range.setEnd(textNode, index + needle.length)
        nextOffsets[i] = index + needle.length
        matched = range
        break
      }
    }
    ranges[needleIndex] = matched
    // Text offsets only advance, so a needle missing from all remaining text cannot reappear.
    if (!matched) (missingNeedles ??= new Set()).add(needle)
  }
  return ranges
}

export const useEditorSearchHighlights = (options: {
  currentMode: Ref<MarkdownEditorMode>
  editorValue: Ref<string>
  inputVisible: ComputedRef<boolean>
  previewRendererRef: Ref<HTMLElement | { $el?: HTMLElement } | null>
  searchCurrentIndex: Ref<number | null>
  searchMatches: Ref<readonly MarkdownSearchMatch[]>
  searchUiState: Ref<MarkdownSearchUiState>
}) => {
  const renderedSearchHighlights = computed(() => {
    const allMatches = options.searchMatches.value
    const currentIndex = options.searchCurrentIndex.value
    if (allMatches.length <= MAX_RENDERED_SEARCH_HIGHLIGHTS) {
      return resolveMarkdownSearchHighlights({
        currentIndex,
        matches: allMatches,
        mode: options.currentMode.value,
        source: options.editorValue.value,
      }).items
    }
    const current = Math.max(0, currentIndex ?? 0)
    const half = Math.floor(MAX_RENDERED_SEARCH_HIGHLIGHTS / 2)
    const start = Math.min(
      Math.max(0, current - half),
      allMatches.length - MAX_RENDERED_SEARCH_HIGHLIGHTS,
    )
    const windowMatches = allMatches.slice(
      start,
      start + MAX_RENDERED_SEARCH_HIGHLIGHTS,
    )
    const localCurrent =
      currentIndex !== null &&
      currentIndex >= start &&
      currentIndex < start + windowMatches.length
        ? currentIndex - start
        : null
    return resolveMarkdownSearchHighlights({
      currentIndex: localCurrent,
      matches: windowMatches,
      mode: options.currentMode.value,
      source: options.editorValue.value,
    }).items
  })

  const visibleSearchHighlights = computed(() =>
    options.searchUiState.value.open && options.inputVisible.value
      ? renderedSearchHighlights.value
      : [],
  )

  const hasSourceHighlights = computed(
    () =>
      options.searchUiState.value.open &&
      options.inputVisible.value &&
      options.searchMatches.value.length > 0,
  )

  const sourceLineStarts = computed(() => {
    if (!hasSourceHighlights.value) return [0]
    const source = options.editorValue.value
    const starts = [0]
    let index = source.indexOf('\n')
    while (index !== -1) {
      starts.push(index + 1)
      index = source.indexOf('\n', index + 1)
    }
    return starts
  })

  const searchHighlightStyle = (range: {
    readonly start: number
    readonly end: number
  }) => {
    const source = options.editorValue.value
    const starts = sourceLineStarts.value
    let lo = 0
    let hi = starts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1
      if (starts[mid]! <= range.start) lo = mid
      else hi = mid - 1
    }
    const line = lo
    const lineStart = starts[line]!
    const column = range.start - lineStart
    const nextLineStart = starts[line + 1]
    const lineEnd = nextLineStart !== undefined ? nextLineStart - 1 : source.length
    const visibleEnd = Math.min(range.end, lineEnd)
    return {
      '--markdown-search-column': String(column),
      '--markdown-search-length': String(Math.max(1, visibleEnd - range.start)),
      '--markdown-search-line': String(line),
    }
  }

  const syncRenderedSearchHighlights = () => {
    const registry = cssHighlightRegistry()
    if (!registry) return
    registry.delete('markdown-search-match')
    registry.delete('markdown-search-current')
    if (!options.searchUiState.value.open || !options.searchMatches.value.length)
      return
    const candidate = options.previewRendererRef.value
    const root = candidate instanceof HTMLElement ? candidate : candidate?.$el
    if (!(root instanceof HTMLElement)) return
    const renderedItems = renderedSearchHighlights.value
    const needles = renderedItems.map(({ match }) =>
      options.editorValue.value.slice(match.range.start, match.range.end),
    )
    const ranges = renderedSearchRanges(root, needles)
    const HighlightCtor = (
      globalThis as typeof globalThis & {
        Highlight?: new (...ranges: Range[]) => unknown
      }
    ).Highlight
    const visibleRanges = ranges.filter((range): range is Range =>
      Boolean(range),
    )
    if (!HighlightCtor || !visibleRanges.length) return
    registry.set('markdown-search-match', new HighlightCtor(...visibleRanges))
    const current = renderedItems.findIndex(({ current }) => current)
    if (current >= 0 && ranges[current]) {
      registry.set(
        'markdown-search-current',
        new HighlightCtor(ranges[current]),
      )
    }
  }

  const clearRenderedSearchHighlights = () => {
    cssHighlightRegistry()?.delete('markdown-search-match')
    cssHighlightRegistry()?.delete('markdown-search-current')
  }

  watch(
    [
      options.searchMatches,
      options.searchCurrentIndex,
      () => options.searchUiState.value.open,
      options.currentMode,
    ],
    () => void nextTick(syncRenderedSearchHighlights),
    { flush: 'post' },
  )

  return {
    clearRenderedSearchHighlights,
    searchHighlightStyle,
    syncRenderedSearchHighlights,
    visibleSearchHighlights,
  }
}
