import { describe, expect, it, vi } from 'vitest'
import {
  calculateMarkdownEditorMetrics,
  createMarkdownEditorMetricsSession,
  type MarkdownEditorMetricsOptions,
} from '../markdown-editor/src/markdown-editor-metrics'

const unchanged = { from: 0, to: 0, insert: '' } as const

describe('Markdown editor selection metrics', () => {
  it.each(['intl', 'fallback'] as const)(
    'counts moving and reversed partial selections with %s segmentation',
    (segmenter) => {
      const config = { segmenter, includeBytes: true, locale: 'en' }
      for (const unit of [
        'notes 中文 e\u0301 👩🏽‍💻 🇮🇹\n',
        'a\rb\u0301\r\nx\u200d😃 ',
        '🇦🇿🇮',
        'क्‍ष',
        '\ud800x\udc00',
        '\u0301',
      ]) {
        const source = unit.repeat(Math.ceil(512 / unit.length))
        const session = createMarkdownEditorMetricsSession(config)
        session.calculate(source)
        for (let i = 0; i < 32; i++) {
          const start = 7 + i,
            end = 420 + (i % 6)
          const selection = i % 2 ? { start: end, end: start } : { start, end }
          const expected = calculateMarkdownEditorMetrics(source, {
            ...config,
            selection,
          })
          const actual = session.calculate(source, {
            selection,
            change: unchanged,
          })
          expect(actual).toEqual({ ...expected, scannedCodeUnits: 0 })
          expect(session.current()).toBe(actual)
          expect(Object.isFrozen(actual)).toBe(true)
        }
      }
    },
  )

  it('uses the original boundaries for long complex runs and an initial low surrogate', () => {
    for (const unit of [
      '👩🏽‍💻',
      '😄',
      'क्‍ष',
      '각',
      '🇨🇦🇮',
      '\u0600',
      'בְּרֵאשִׁית',
      '\rA\u0301',
    ]) {
      const source = unit.repeat(Math.ceil(800 / unit.length))
      const session = createMarkdownEditorMetricsSession({ segmenter: 'intl' })
      session.calculate(source)
      for (const [start, end] of [
        [1, 680],
        [2, 681],
        [681, 3],
        [3, 683],
        [9, 670],
        [11, 670],
      ] as const) {
        const selection = { start, end }
        const actual = session.calculate(source, {
          selection,
          change: unchanged,
        })
        expect(actual.graphemeSelectionLength).toBe(
          calculateMarkdownEditorMetrics(source, {
            selection,
            segmenter: 'intl',
          }).graphemeSelectionLength,
        )
      }
    }
  })

  it('keeps selection counts independent of edits, resets and segmentation changes', () => {
    const before = `A${'🙂 '.repeat(180)}B`
    const after = `A${'zz '.repeat(180)}B`
    const selection = { start: 10, end: 370 }
    const session = createMarkdownEditorMetricsSession()
    session.calculate(before, { selection })
    const check = (text: string, options: MarkdownEditorMetricsOptions) => {
      const actual = session.calculate(text, {
        ...options,
        selection,
        change: unchanged,
      })
      expect(actual.graphemeSelectionLength).toBe(
        calculateMarkdownEditorMetrics(text, { ...options, selection })
          .graphemeSelectionLength,
      )
    }
    // A stale no-op hint can match the edges of a different string.
    check(after, {})
    check(before, {})
    session.calculate(after, {
      selection,
      change: { from: 1, to: before.length - 1, insert: after.slice(1, -1) },
    })
    check(after, {})
    session.calculate(before, { selection })
    check(before, { segmenter: 'fallback' })
    check(before, { segmenter: 'intl', locale: 'zh-CN' })
    check(before, { segmenter: 'intl', locale: 'zh-CN', includeBytes: true })
  })

  it('handles full, disjoint and out-of-range selections without changing slice semantics', () => {
    const text = 'a🙂'.repeat(240)
    const session = createMarkdownEditorMetricsSession()
    session.calculate(text)
    for (const [start, end] of [
      [16, 188],
      [16, 188],
      [0, text.length],
      [300, 650],
      [302, 651],
      [0, 0],
      [-380, -1],
      [20.5, 666.5],
      [2, 900],
      [651, 302],
      [17, 22],
      [652, 303],
    ] as const) {
      const selection = { start, end }
      const actual = session.calculate(text, { selection, change: unchanged })
      expect(actual).toEqual({
        ...calculateMarkdownEditorMetrics(text, { selection }),
        scannedCodeUnits: 0,
      })
    }
  })
})

describe('Markdown editor grapheme runs', () => {
  it('segments repeated short windows at most once per scan', () => {
    const segment = vi.spyOn(Intl.Segmenter.prototype, 'segment')
    const text = 'ae\u0301 bx\u0308 '.repeat(256)
    try {
      const result = calculateMarkdownEditorMetrics(text, { segmenter: 'intl' })
      expect(result.graphemeCount).toBe(6 * 256)
      for (const window of ['e\u0301', 'x\u0308']) {
        const hits = segment.mock.calls.filter(([part]) => part === window)
        expect(hits.length).toBeLessThanOrEqual(1)
      }
    } finally {
      segment.mockRestore()
    }
  })

  it('keeps whole and partial counts across short, long and distinct windows', () => {
    const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' })
    const count = (value: string) => Array.from(segmenter.segment(value)).length
    const distinct = Array.from(
      { length: 160 },
      (_, i) => `${String.fromCharCode(0x4e00 + i)}\u0301 `,
    ).join('')
    for (const unit of [
      'é œ ÷ a\r\n\rx \r É',
      '👩🏾‍💻 a🙂 👍🏿 🚀️ \u0600ب 🇦🇺🇩 ',
      'é\u0301 e\u0301 e\u0308 x\u0301 \u02ff\u0300 t\u200d👩 ',
      'x\udfff \ud800x 🇦 x🏿 ',
      `a${'\u0301'.repeat(64)} b${'\u0308'.repeat(63)} `,
      distinct,
    ]) {
      const text = unit.repeat(Math.ceil(512 / unit.length))
      const selection = { start: 1, end: text.length - 2 }
      const selected = text.slice(selection.start, selection.end)
      const intl = calculateMarkdownEditorMetrics(text, {
        segmenter: 'intl',
        locale: 'en',
        selection,
      })
      expect(intl.graphemeCount).toBe(count(text))
      expect(intl.graphemeSelectionLength).toBe(count(selected))
      const fallback = calculateMarkdownEditorMetrics(text, {
        segmenter: 'fallback',
        selection,
      })
      expect(fallback.graphemeCount).toBe(Array.from(text).length)
      expect(fallback.graphemeSelectionLength).toBe(Array.from(selected).length)
    }
  })

  it('retains the trailing code unit when a CR precedes a base and mark', () => {
    const text = 'a\rb\u0301'.repeat(64)
    expect(
      calculateMarkdownEditorMetrics(text, { segmenter: 'intl' }).graphemeCount,
    ).toBe(4 * 64)
  })
})
