import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MarkdownEditorTransactionStore,
  normalizeMarkdownEditorSelection,
} from '../markdown-editor/src/markdown-editor-transaction'

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

const checkOffsets = (value: string) => {
  const expected: number[][] = []
  const actual: number[][] = []
  for (const { index: start, segment } of segmenter.segment(value)) {
    const end = start + segment.length
    for (let i = start; i < end; i++) {
      const caret = normalizeMarkdownEditorSelection(value, {
        start: i,
        end: i,
      })!
      const left = normalizeMarkdownEditorSelection(value, {
        start: i,
        end: value.length,
      })!
      const right = normalizeMarkdownEditorSelection(value, {
        start: -1,
        end: i,
      })!
      actual.push([caret.start, caret.end, left.start, right.end])
      const nearest = i - start <= end - i ? start : end
      expected.push([nearest, nearest, start, i === start ? start : end])
    }
  }
  expect(actual).toEqual(expected)
}

describe('Markdown editor grapheme selection', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([
    ['combining accents and kana', 'e\u0308a\u0301カ\u3099ｶ\uff9eо\u0483'],
    ['skin tones and joiners', '👩🏿‍💻👨‍👩‍👧‍👦✈️👍🏽'],
    ['regional indicators with odd and even prefixes', '🇨🇦🇳🇿🇦'.repeat(7)],
    ['Indic conjuncts', 'क्‍षक्ष्त्रि'.repeat(6)],
    ['Hangul syllables and jamo', '가각\u1100\u1161\u11a8'],
    [
      'right-to-left scripts and prepend characters',
      '\u0600شبكة عَرَبِيَّة מִלָּה',
    ],
    [
      'keycaps and tag characters',
      '1\ufe0f\u20e3🏴\u{e0067}\u{e0062}\u{e007f}',
    ],
    ['isolated surrogates and controls', '\ude02\r\n\ud800\u0301\0\ud820x\r\n'],
    ['long combining sequences', `a${'\u0301'.repeat(100)}`],
    ['long prepend sequences', `${'\u0600'.repeat(81)}x`],
    ['long joiner sequences', `${'👨🏽‍'.repeat(23)}👧`],
    ['long conjuncts', `क${'\u094d'.repeat(48)}क`],
  ])('matches full segmentation for %s', (_, text) => {
    checkOffsets('🚀'.repeat(19) + text + '🇩🇪'.repeat(11))
    checkOffsets(`${text}\r\n${text}`)
  })

  it('keeps both ends of a backward selection across two clusters', () => {
    const prefix = '行'.repeat(128)
    const value = `${prefix}👩🏿‍💻\r\ne\u0301${prefix}`
    const store = new MarkdownEditorTransactionStore(value)
    expect(
      store.setSelection({ start: 129, end: 138, direction: 'backward' }),
    ).toBe(true)
    expect(store.selection).toEqual({
      start: 128,
      end: 139,
      direction: 'backward',
    })
    expect(
      store.setSelection({ start: 130, end: 138, direction: 'backward' }),
    ).toBe(false)
  })

  it('uses nearby text for a cluster inside a long unbroken line', () => {
    const prefix = '語'.repeat(32768)
    const value = `${prefix}👨‍👩‍👧‍👦${prefix}`
    const segment = vi.spyOn(Intl.Segmenter.prototype, 'segment')
    const inside = prefix.length + 3
    const result = normalizeMarkdownEditorSelection(value, {
      start: inside,
      end: inside,
    })
    expect(result?.start).toBe(prefix.length)
    for (const [input] of segment.mock.calls) {
      expect(input.length).toBeLessThan(64)
    }
  })

  it('recognizes ordinary pairs and CRLF without invoking the segmenter', () => {
    const segment = vi.spyOn(Intl.Segmenter.prototype, 'segment')
    const value = 'ΩΣ漢é字한글カナПриветשלוםمرحبا。'
    for (let i = 1; i < value.length; i++) {
      const result = normalizeMarkdownEditorSelection(value, {
        start: i,
        end: i,
      })
      expect(result?.start).toBe(i)
    }
    expect(
      normalizeMarkdownEditorSelection('a\r\nb', { start: 2, end: 2 })?.start,
    ).toBe(1)
    expect(
      normalizeMarkdownEditorSelection('a\r\nb', { start: 0, end: 2 })?.end,
    ).toBe(3)
    expect(segment).not.toHaveBeenCalled()
  })

  it('segments a short unbroken cluster only once', () => {
    const value = `a${'\u0301'.repeat(47)}`
    const segment = vi.spyOn(Intl.Segmenter.prototype, 'segment')
    const result = normalizeMarkdownEditorSelection(value, {
      start: 12,
      end: 12,
    })
    expect(result).toEqual({ start: 0, end: 0, direction: 'none' })
    expect(segment.mock.calls.length).toBeLessThanOrEqual(1)
  })

  it('reads each validated endpoint once even for a backward range', () => {
    const start = vi.fn(() => 2)
    const end = vi.fn(() => 4)
    const result = normalizeMarkdownEditorSelection('x😀e\u0301z', {
      direction: 'backward',
      get start() {
        return start()
      },
      get end() {
        return end()
      },
    })
    expect(result).toEqual({ start: 1, end: 5, direction: 'backward' })
    expect(start).toHaveBeenCalledTimes(1)
    expect(end).toHaveBeenCalledTimes(1)
  })

  it('preserves clamping, signed zero and rejection of non-integral endpoints', () => {
    const value = '文\r\né'
    expect(
      normalizeMarkdownEditorSelection(value, { start: -0, end: 0 }),
    ).toEqual({ start: 0, end: 0, direction: 'none' })
    expect(
      normalizeMarkdownEditorSelection(value, { start: -9, end: 99 }),
    ).toEqual({ start: 0, end: 4, direction: 'none' })
    for (const n of [NaN, Infinity, -Infinity, 1.5]) {
      expect(
        normalizeMarkdownEditorSelection(value, { start: n, end: n }),
      ).toBeUndefined()
      expect(
        normalizeMarkdownEditorSelection(value, { start: 0, end: n }),
      ).toBeUndefined()
    }
  })
})
