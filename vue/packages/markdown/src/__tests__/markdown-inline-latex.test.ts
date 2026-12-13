import { describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { mount } from '@vue/test-utils'

const renderedRequests: Array<{
  source: string
  displayMode: boolean
  lifecycleKey: string
}> = []

vi.mock('@fsusui/wasm/markdown-heavy-feature-isolated-lazy', () => ({
  createLazyMarkdownHeavyFeatureIsolatedRender: (request: {
    kind: string
    source: string
    displayMode?: boolean
    lifecycleKey: string
  }) => {
    if (request.kind === 'latex') {
      renderedRequests.push({
        source: request.source,
        displayMode: Boolean(request.displayMode),
        lifecycleKey: request.lifecycleKey,
      })
    }
    return Object.freeze({
      promise: Promise.resolve(
        Object.freeze({
          kind: 'latex' as const,
          payload: `<span class="katex"><math xmlns="http://www.w3.org/1998/Math/MathML"><mtext>${request.source}</mtext></math></span>`,
        }),
      ),
      resources: () =>
        Object.freeze({ listeners: 0, observers: 0, runtimes: 0, tasks: 0 }),
      teardown: () => undefined,
    })
  },
}))

import { FsusMarkdownRenderer } from '../index'

const flushAsync = async (turns = 16) => {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve()
    await nextTick()
  }
}

describe('FsusMarkdownRenderer inline & nested LaTeX activation', () => {
  it('activates multiple complex inline LaTeX spans nested in bold, links, and tables alongside block LaTeX with distinct lifecycle nodeIds', async () => {
    renderedRequests.length = 0

    const content = [
      'Inline **$\\mathbb{R}$** and [$\\mathbb{Z}$](https://example.com) and simple $x^2$.',
      '',
      '| Set | Formula |',
      '| --- | --- |',
      '| Complex | $\\mathbb{C}$ |',
      '',
      '$$',
      '\\mathbb{Q}',
      '$$',
    ].join('\n')

    const wrapper = mount(FsusMarkdownRenderer, {
      props: { content, mode: 'article' },
      attachTo: document.body,
    })

    try {
      await vi.waitFor(
        () => {
          expect(wrapper.findAll('[data-latex-rendered="katex"]')).toHaveLength(4)
        },
        { timeout: 5000 },
      )
      await flushAsync()

      expect(wrapper.findAll('[data-latex-placeholder="true"]')).toHaveLength(0)
      expect(wrapper.findAll('[data-latex-rendered="mathml"]')).toHaveLength(1)
      expect(
        renderedRequests.map(({ source, displayMode }) => ({
          source,
          displayMode,
        })),
      ).toEqual([
        { source: '\\mathbb{R}', displayMode: false },
        { source: '\\mathbb{Z}', displayMode: false },
        { source: '\\mathbb{C}', displayMode: false },
        { source: '\\mathbb{Q}', displayMode: true },
      ])
      expect(
        new Set(renderedRequests.map((entry) => entry.lifecycleKey)).size,
      ).toBe(4)
    } finally {
      wrapper.unmount()
    }
  })
})
