import { describe, expect, it } from 'vitest'

import { rebaseMarkdownEditorCommandTransaction } from '../markdown-editor/src/kernel/editor-kernel'
import {
  createMarkdownEditorPositionMap,
  type MarkdownEditorChange,
} from '../markdown-editor/src/markdown-editor-transaction'

const insertsAt = (offset: number, count: number) =>
  Array.from({ length: count }, () => ({
    from: offset,
    to: offset,
    insert: 'x',
  }))

describe('Markdown editor position maps for batched edits', () => {
  it('keeps boundary affinity and counts only deleted UTF-16 units', () => {
    const changes = [
      ...insertsAt(1, 32),
      { from: 1, to: 3, insert: '🍙' },
      { from: 3, to: 5, insert: '' },
      ...insertsAt(5, 4),
      { from: 7, to: 10, insert: 'Z' },
    ]
    const map = createMarkdownEditorPositionMap(changes)
    changes[0]!.insert = 'changed'
    expect(map.map(1, -1)).toBe(1)
    expect(map.map(1, 1)).toBe(35)
    expect(map.map(3, -1)).toBe(33)
    expect(map.map(3, 1)).toBe(35)
    expect(map.map(5, 1)).toBe(35)
    expect(map.mapRange({ start: 1, end: 5 })).toEqual({
      deleted: true,
      partiallyDeleted: false,
    })
    expect(map.mapRange({ start: 2, end: 8 })).toEqual({
      deleted: false,
      partiallyDeleted: true,
      range: { start: 33, end: 42 },
    })
    expect(map.mapRange({ start: 6, end: 6 })).toEqual({
      deleted: false,
      partiallyDeleted: false,
      range: { start: 40, end: 40 },
    })
  })

  it('rebases disjoint command edits and rejects ones spanning a replacement', () => {
    const changes = Array.from({ length: 256 }, (_, i) => ({
      from: i * 4,
      to: i * 4 + 1,
      insert: 'ab',
    }))
    const map = createMarkdownEditorPositionMap(changes, {
      source: 'x'.repeat(1024),
    })
    const command = {
      origin: 'command' as const,
      history: 'separate' as const,
      changes: [
        { from: 1, to: 3, insert: 'a' },
        { from: 1021, to: 1023, insert: 'b' },
      ],
      selection: { start: 1023, end: 1023 },
    }
    expect(rebaseMarkdownEditorCommandTransaction(command, map)).toEqual({
      ...command,
      changes: [
        { from: 2, to: 4, insert: 'a' },
        { from: 1277, to: 1279, insert: 'b' },
      ],
      selection: { start: 1279, end: 1279 },
    })
    expect(map.rebase({ start: 1020, end: 1020 })).toEqual({
      status: 'deleted',
    })
    expect(map.rebase({ start: 1022, end: 1019 })).toEqual({
      start: 1274,
      end: 1276,
      status: 'partial',
    })
    expect(
      rebaseMarkdownEditorCommandTransaction(
        {
          ...command,
          changes: [{ from: 1019, to: 1022, insert: 'b' }],
        },
        map,
      ),
    ).toBeUndefined()
  })

  it('retains input-order mapping and ordered rebase for noncanonical batches', () => {
    for (const edits of [
      [
        { from: 8, to: 10, insert: 'x' },
        { from: 1, to: 3, insert: 'abc' },
      ],
      [
        { from: 1, to: 5, insert: 'ab' },
        { from: 3, to: 6, insert: 'z' },
      ],
    ] satisfies MarkdownEditorChange[][]) {
      const short = createMarkdownEditorPositionMap(edits, {
        source: 'x'.repeat(60),
      })
      const long = createMarkdownEditorPositionMap(
        [...edits, ...insertsAt(50, 20)],
        {
          source: 'x'.repeat(60),
        },
      )
      for (let start = 0; start <= 12; start += 1) {
        const range = { start, end: start + 2 }
        expect(long.map(start, -1)).toBe(short.map(start, -1))
        expect(long.map(start, 1)).toBe(short.map(start, 1))
        expect(long.mapRange(range)).toEqual(short.mapRange(range))
        expect(long.rebase(range)).toEqual(short.rebase(range))
      }
    }
  })

  it('still validates out-of-bounds changes past the queried anchor', () => {
    const map = createMarkdownEditorPositionMap(insertsAt(10, 16), {
      source: 'abc',
    })
    expect(() => map.rebase({ start: 0, end: 1 })).toThrow(/insert at 10/)
    expect(() => map.rebase({ start: -1, end: 0 })).toThrow(/remap start -1/)
  })
})
