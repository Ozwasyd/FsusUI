import { describe, expect, it } from 'vitest'

import { createMarkdownSourceCoordinateMap } from '../markdown-runtime'

const assertEveryRawCaret = (raw: string) => {
  const map = createMarkdownSourceCoordinateMap(raw)
  for (let rawOffset = 0; rawOffset <= raw.length; rawOffset += 1) {
    const normalized = map.toNormalizedOffset(rawOffset)
    const carets = map.rawCaretsAtNormalized(normalized)
    const collapsed = map.collapsedRawRangeAtNormalized(normalized)
    expect(carets).toContain(rawOffset)
    expect(carets[0]).toBe(collapsed.start)
    expect(carets[carets.length - 1]).toBe(collapsed.end)
    expect(map.toRawOffset(normalized, { affinity: 'backward' })).toBe(carets[0])
    expect(map.toRawOffset(normalized, { affinity: 'forward' })).toBe(
      carets[carets.length - 1],
    )
    expect(rawOffset).toBeGreaterThanOrEqual(collapsed.start)
    expect(rawOffset).toBeLessThanOrEqual(collapsed.end)
    if (carets.length === 1) {
      expect(map.toUniqueRawOffset(normalized)).toBe(rawOffset)
      expect(map.toRawOffset(normalized)).toBe(rawOffset)
    } else {
      expect(() => map.toUniqueRawOffset(normalized)).toThrow(/not a unique raw caret/i)
    }
  }
  return map
}

describe('Markdown source coordinate map contract', () => {
  it('shares a bounded set of frozen maps across ASCII and Unicode sources', () => {
    const raw = '# First\n\nbody'
    const first = createMarkdownSourceCoordinateMap(raw)
    expect(Object.isFrozen(first)).toBe(true)
    expect(createMarkdownSourceCoordinateMap(raw)).toBe(first)

    const edit = createMarkdownSourceCoordinateMap('# First\n body')
    expect(edit).not.toBe(first)
    expect(edit.toRawLineColumn(9)).toEqual({ line: 2, column: 1 })
    expect(first.toRawLineColumn(9)).toEqual({ line: 3, column: 0 })
    expect(() => createMarkdownSourceCoordinateMap('bad\uDC00')).toThrow(/surrogate/)
    const unicode = createMarkdownSourceCoordinateMap('序章\r\n')
    createMarkdownSourceCoordinateMap('## Heading\n')
    expect(createMarkdownSourceCoordinateMap('序章\r\n')).toBe(unicode)
    expect(createMarkdownSourceCoordinateMap(raw)).toBe(first)
    createMarkdownSourceCoordinateMap('last revision')
    expect(createMarkdownSourceCoordinateMap(raw)).not.toBe(first)
  })

  it.each(['', 'plain\n\n', '\uFEFF\r\nA\rB\n中\r\n👩‍💻\r\n', 'A\r\r\n\n'])(
    'round-trips raw line columns across every caret in %j',
    (raw) => {
      const map = createMarkdownSourceCoordinateMap(raw)
      const breaks = Array.from(
        raw.matchAll(/\r\n?|\n/g),
        (match) => match.index! + match[0].length,
      )
      expect(map.toRawOffsetFromLineColumn({ line: 1, column: 0 })).toBe(0)
      for (let offset = 0; offset <= raw.length; offset += 1) {
        const preceding = breaks.filter((start) => start <= offset)
        const position = {
          line: preceding.length + 1,
          column: offset - (preceding.at(-1) ?? 0),
        }
        expect(map.toRawLineColumn(offset)).toEqual(position)
        expect(map.toRawOffsetFromLineColumn(position)).toBe(offset)
      }
    },
  )

  it('extends a partial line index in either lookup direction', () => {
    const map = createMarkdownSourceCoordinateMap('\uFEFFa\r\nb\nc\rd\r\ne')
    expect(map.toRawLineColumn(0)).toEqual({ line: 1, column: 0 })
    expect(map.toRawOffsetFromLineColumn({ line: 3, column: 1 })).toBe(7)
    expect(() => map.toRawOffsetFromLineColumn({ line: 3, column: 2 })).toThrow(
      /outside the map/,
    )
    expect(map.toRawLineColumn(4)).toEqual({ line: 2, column: 0 })
    expect(map.toRawLineColumn(10)).toEqual({ line: 4, column: 2 })
    expect(map.toRawOffsetFromLineColumn({ line: 5, column: 1 })).toBe(12)
    expect(() => map.toRawOffsetFromLineColumn({ line: 6, column: 0 })).toThrow(
      /outside the map/,
    )
  })

  it('keeps grapheme boundaries correct across line changes, CRLF and EOF', () => {
    const raw = '👩‍💻e\u0301\r\n文🇨🇳\n'
    const map = createMarkdownSourceCoordinateMap(raw)
    const segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(raw)
    for (const offset of [1, 4, 5, 6, 7, 8, 9, 10, 13, raw.length, 2, 5]) {
      const expected = segments.containing(Math.min(offset, raw.length - 1))!
      expect(map.graphemeBoundaryAt(offset)).toEqual({
        start: expected.index,
        end: expected.index + expected.segment.length,
      })
    }
  })

  it('accounts for every raw UTF-16 caret including BOM and CRLF interiors', () => {
    const raw = '\uFEFFheader\r\n\r\n中\t  \\  \r\n👩‍💻e\u0301\n'
    const map = assertEveryRawCaret(raw)

    expect(map.rawSource).toBe(raw)
    expect(map.normalizedSource).toBe('header\n\n中\t  \\  \n👩‍💻e\u0301\n')
    expect(Object.is(map.rawSource, raw)).toBe(true)
    expect(map.rawCaretsAtNormalized(0)).toEqual([0, 1])
    expect(map.collapsedRawRangeAtNormalized(0)).toEqual({ start: 0, end: 1 })
  })

  it('does not use a normalized offset directly against CRLF raw source', () => {
    const raw = 'a\r\nb'
    const map = createMarkdownSourceCoordinateMap(raw)

    expect(map.toNormalizedOffset(3)).toBe(2)
    expect(map.toRawOffset(2, { affinity: 'forward' })).toBe(3)
    expect(map.toRawOffset(2, { affinity: 'backward' })).toBe(3)
  })

  it('reports unmappable malformed UTF-16 input clearly without mutating it', () => {
    const raw = 'before\uD800after'

    expect(() => createMarkdownSourceCoordinateMap(raw)).toThrow(
      /surrogate|map|invalid/i,
    )
    expect(raw).toBe('before\uD800after')
  })

  it('covers BOM, LF, CRLF, mixed newlines, CJK, emoji/ZWJ, combining marks, and RTL', () => {
    const raw = '\uFEFF拉丁\n中文\r\n👩‍💻e\u0301\rשלום\n'
    const map = assertEveryRawCaret(raw)

    expect(map.rawSource).toBe(raw)
    expect(map.normalizedSource).toBe('拉丁\n中文\n👩‍💻e\u0301\nשלום\n')

    expect(map.toNormalizedOffset(1)).toBe(0)
    expect(raw[1]).toBe('拉')
    expect(map.toRawOffset(0, { affinity: 'forward' })).toBe(1)

    const cjkRaw = raw.indexOf('中')
    expect(map.toRawOffset(map.toNormalizedOffset(cjkRaw))).toBe(cjkRaw)

    const emojiRaw = raw.indexOf('👩')
    expect(map.toRawOffset(map.toNormalizedOffset(emojiRaw))).toBe(emojiRaw)
    expect(map.toRawOffset(map.toNormalizedOffset(emojiRaw + 2))).toBe(emojiRaw + 2)

    const combiningRaw = raw.indexOf('e\u0301')
    expect(map.toRawOffset(map.toNormalizedOffset(combiningRaw + 1))).toBe(
      combiningRaw + 1,
    )

    const rtlRaw = raw.indexOf('ש')
    expect(map.toRawOffset(map.toNormalizedOffset(rtlRaw))).toBe(rtlRaw)
    expect(map.toRawOffset(map.toNormalizedOffset(rtlRaw + 3))).toBe(rtlRaw + 3)
  })

  it('fails if a normalized CRLF index is treated as a raw index', () => {
    const raw = 'a\r\nb'
    const map = createMarkdownSourceCoordinateMap(raw)
    const rawOffset = map.toRawOffset(2, { affinity: 'forward' })

    expect(map.normalizedSource[2]).toBe('b')
    expect(raw[rawOffset]).toBe('b')
    expect(rawOffset).not.toBe(2)
    expect(raw[2]).toBe('\n')
  })

  it('fails if the BOM is dropped from the offset map', () => {
    const raw = '\uFEFFhi'
    const map = createMarkdownSourceCoordinateMap(raw)

    expect(map.toNormalizedOffset(1)).toBe(0)
    expect(raw[1]).toBe('h')
    expect(map.toRawOffset(0, { affinity: 'forward' })).toBe(1)
    expect(map.toRawOffset(0, { affinity: 'backward' })).toBe(0)
    expect(map.toNormalizedOffset(0)).toBe(0)
  })

  it('does not mutate the caller source while mapping well-formed input', () => {
    const raw = '\uFEFFa\r\nb'
    const before = raw
    const map = createMarkdownSourceCoordinateMap(raw)

    expect(raw).toBe(before)
    expect(Object.is(map.rawSource, raw)).toBe(true)
    expect(map.normalizedSource).toBe('a\nb')
  })

  it('uses affinity when a normalized caret spans a collapsed CRLF pair', () => {
    const raw = 'a\r\nb'
    const map = assertEveryRawCaret(raw)

    expect(map.toNormalizedOffset(1)).toBe(1)
    expect(map.toNormalizedOffset(2)).toBe(1)
    expect(map.rawCaretsAtNormalized(1)).toEqual([1, 2])
    expect(map.toRawOffset(1, { affinity: 'backward' })).toBe(1)
    expect(map.toRawOffset(1, { affinity: 'forward' })).toBe(2)
    expect(map.toRawRange({ start: 1, end: 1 }, { expandCollapsed: true })).toEqual({
      start: 1,
      end: 2,
    })
    expect(() => map.toUniqueRawOffset(1)).toThrow(/not a unique raw caret/i)
  })

  it('expands BOM+CRLF interiors instead of skipping or inventing a unique reverse', () => {
    const raw = '\uFEFF\r\nbody'
    const map = assertEveryRawCaret(raw)
    expect(map.toNormalizedOffset(0)).toBe(0)
    expect(map.toNormalizedOffset(1)).toBe(0)
    expect(map.toNormalizedOffset(2)).toBe(0)
    expect(map.rawCaretsAtNormalized(0)).toEqual([0, 1, 2])
    expect(map.collapsedRawRangeAtNormalized(0)).toEqual({ start: 0, end: 2 })
    expect(map.toRawOffset(0, { affinity: 'backward' })).toBe(0)
    expect(map.toRawOffset(0, { affinity: 'forward' })).toBe(2)
    expect(map.toRawRange({ start: 0, end: 0 }, { expandCollapsed: true })).toEqual({
      start: 0,
      end: 2,
    })
    expect(() => map.toUniqueRawOffset(0)).toThrow(/not a unique raw caret/i)
  })

  it('maps lone CR the same way as LF in the normalized view', () => {
    const raw = 'a\rb'
    const map = createMarkdownSourceCoordinateMap(raw)

    expect(map.normalizedSource).toBe('a\nb')
    expect(map.toNormalizedOffset(2)).toBe(2)
    expect(map.toRawOffset(2)).toBe(2)
    expect(raw[map.toRawOffset(1)]).toBe('\r')
  })
})
