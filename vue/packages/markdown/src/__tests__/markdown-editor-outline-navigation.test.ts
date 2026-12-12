import { describe, expect, it, vi } from 'vitest'
import { computed, shallowRef } from 'vue'
import { createMarkdownAnchorMap } from '@fsusui/wasm/markdown-runtime'
import { useEditorOutlineReveal } from '../markdown-editor/src/composables/use-editor-outline-reveal'
import {
  createMarkdownOutlineModel,
  resolveMarkdownEditorOutline,
  revealHeading,
} from '../markdown-editor/src/markdown-editor-outline'
import {
  planMarkdownOutlineReveal,
  resolveMarkdownActiveHeading,
  resolveMarkdownOutlineActive,
} from '../markdown-editor/src/markdown-editor-outline-active'
import { resolveWritingAids } from '../markdown-editor/src/markdown-editor-writing-aids'

const documentIdentity = { id: 'editor', epoch: 3 }
const actual = { documentIdentity, revision: 4 }

describe('Outline navigation', () => {
  it('retains explicit ownership and distinguishes current, stale and deleted headings', () => {
    const { items } = createMarkdownOutlineModel('# One\n\n## Two\n', documentIdentity)
    const last = items.at(-1)!
    const context = { items, documentId: 'editor', documentEpoch: 3, revision: 4 }
    const previous = resolveMarkdownOutlineActive({
      ...context,
      owner: 'outline',
      caret: last.sourceRange.start,
    })
    const next = resolveMarkdownOutlineActive({ ...context, previous, caret: 0 })
    expect(next.headingId).toBe(last.nodeId)
    const sparse = new Array<typeof last>(2)
    sparse[1] = last
    expect(resolveMarkdownOutlineActive({ ...context, previous, items: sparse })).toEqual(next)
    expect(revealHeading([], last.nodeId, actual, actual, { previousOutline: sparse }))
      .toBe('deleted')
    expect(planMarkdownOutlineReveal([], last.nodeId, { previousOutline: sparse }).status)
      .toBe('deleted')
    expect(resolveMarkdownActiveHeading(items, last.sourceRange)).toBe(last)
    expect(planMarkdownOutlineReveal(items, last.nodeId, { previousOutline: items }).range)
      .toEqual(last.sourceRange)
    const remaining = items.slice(0, -1)
    expect(revealHeading(remaining, last.nodeId, actual, actual, { previousOutline: items }))
      .toBe('deleted')
    expect(planMarkdownOutlineReveal(remaining, last.nodeId, { previousOutline: items }).status)
      .toBe('deleted')
    expect(revealHeading(items, last.nodeId, actual, { ...actual, revision: 5 })).toBe('stale')
  })

  it('preserves first-match semantics for caller-owned arrays and frozen getters', () => {
    const items = resolveMarkdownEditorOutline({
      documentIdentity,
      revision: 4,
      source: '# One\n# Two',
      nodes: [
        { kind: 'heading', rawRange: { start: 0, end: 5 } },
        { kind: 'heading', rawRange: { start: 6, end: 11 } },
      ],
    })
    const second = items[1]!
    expect(resolveMarkdownActiveHeading(items, second.sourceRange)).toBe(second)
    let id = ''
    const first = Object.freeze({
      ...items[0]!,
      get nodeId() {
        return id
      },
    })
    const external = Object.freeze([first, second])
    expect(planMarkdownOutlineReveal(external, '').range).toEqual(first.sourceRange)
    expect(resolveMarkdownActiveHeading(external, second.sourceRange)).toBe(second)
    id = second.nodeId
    expect(resolveMarkdownActiveHeading(external, second.sourceRange)).toBe(first)
    expect(planMarkdownOutlineReveal(external, id).range).toEqual(first.sourceRange)
  })

  const mountNavigation = (source: string) => {
    const { projection, items } = createMarkdownOutlineModel(source, documentIdentity)
    const map = createMarkdownAnchorMap({ source, projection, identity: documentIdentity })
    const textarea = document.createElement('textarea')
    textarea.style.lineHeight = '20px'
    Object.defineProperty(textarea, 'scrollHeight', { value: 10000 })
    const scroll = vi.fn()
    textarea.scrollTo = scroll
    const select = vi.fn()
    const state = { source }
    const navigation = useEditorOutlineReveal({
      applyTypewriterScroll: vi.fn(),
      currentMode: shallowRef('source' as const),
      documentIdentity,
      editorAnchorMap: computed(() => map),
      editorProjection: computed(() => projection),
      getRevision: () => actual.revision,
      getSource: () => state.source,
      reducedMotionRequested: () => true,
      refreshLiveWindow: vi.fn(),
      refreshWritingAidsDocument: vi.fn(),
      resolvedWritingAids: shallowRef(resolveWritingAids()),
      restoreTextareaSelection: async () => {},
      setStoreSelection: select,
      syncMirrorLayerScroll: vi.fn(),
      textareaRef: shallowRef(textarea),
    })
    return { navigation, select, scroll, items, projection, state }
  }

  it.each(['\n', '\r\n', '\r', '\n\r\r\n'])('scrolls using only literal LF breaks for %j', async (sep) => {
    const source = ['# One', '', 'Text', '', '# Two'].join(sep)
    const { navigation, select, scroll, items } = mountNavigation(source)
    const last = items.at(-1)!
    expect(navigation.revealHeading(last.nodeId)).toBe('success')
    await Promise.resolve()
    const offset = last.sourceRange.start
    expect(select).toHaveBeenCalledWith({ start: offset, end: offset, direction: 'none' }, true)
    const top = (source.slice(0, offset).split('\n').length - 1) * 20
    expect(scroll).toHaveBeenLastCalledWith({ top, behavior: 'auto' })
    expect(navigation.revealSourceRange({ start: offset, end: offset }, { reducedMotion: false }))
      .toBe('success')
    await Promise.resolve()
    expect(scroll).toHaveBeenLastCalledWith({ top, behavior: 'smooth' })
  })

  it('guards older outlines, non-heading anchors and a source change during selection', async () => {
    const source = '# One\n\nText\n\n# Two'
    const { navigation, select, scroll, projection, items, state } = mountNavigation(source)
    const paragraph = projection.nodes.find((node) => node.kind === 'paragraph')!
    expect(navigation.revealHeading(paragraph.id, {
      previousOutline: [{ ...items[0]!, nodeId: paragraph.id }],
    })).toBe('deleted')
    expect(navigation.revealHeading('missing')).toBe('not-found')
    expect(navigation.revealSourceRange({ start: 1, end: source.length + 1 })).toBe('not-found')
    expect(select).not.toHaveBeenCalled()
    expect(navigation.revealHeading(paragraph.id)).toBe('success')
    state.source = 'changed'
    await Promise.resolve()
    expect(scroll).toHaveBeenLastCalledWith({ top: 0, behavior: 'auto' })
  })
})
