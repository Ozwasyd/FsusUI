import { describe, expect, it } from 'vitest'
import {
  applyMarkdownEditorChanges,
  composeMarkdownEditorPositionMaps,
  createMarkdownEditorPositionMap,
  MarkdownEditorTransactionStore,
  toMarkdownEditorTransactionEvent,
  validateMarkdownEditorChanges,
  type MarkdownEditorChange,
  type MarkdownEditorTransaction,
} from '../markdown-editor/src/markdown-editor-transaction'

const command = (
  changes: MarkdownEditorChange[],
): MarkdownEditorTransaction => ({
  changes,
  origin: 'command',
  history: 'separate',
})

describe('Markdown editor transaction snapshots', () => {
  it('preserves all positions in the public inverse, including unchanged edits after a shift', () => {
    const changes = [
      { from: 0, to: 1, insert: 'A' },
      { from: 1, to: 1, insert: '+' },
      { from: 1, to: 2, insert: 'a' },
      { from: 2, to: 4, insert: '' },
      { from: 4, to: 5, insert: 'B' },
    ]
    const applied = applyMarkdownEditorChanges('Aa🙂b', changes)!
    expect(applied.value).toBe('A+aB')
    expect(applied.inverse).toEqual([
      { from: 0, to: 1, insert: 'A' },
      { from: 1, to: 2, insert: '' },
      { from: 2, to: 3, insert: 'a' },
      { from: 3, to: 3, insert: '🙂' },
      { from: 3, to: 4, insert: 'b' },
    ])
    expect(Object.isFrozen(applied.inverse)).toBe(true)
    expect(applied.inverse.every(Object.isFrozen)).toBe(true)
    expect(
      applyMarkdownEditorChanges(applied.value, applied.inverse)?.value,
    ).toBe('Aa🙂b')
  })

  it('isolates stored changes, maps and published events from caller mutation', () => {
    const before = 'x'.repeat(256)
    const changes = Array.from({ length: 32 }, (_, i) => ({
      from: i * 8,
      to: i * 8 + 1,
      insert: '++',
    }))
    const store = new MarkdownEditorTransactionStore(before)
    const transaction = command(changes)
    const result = store.dispatch(transaction)
    const event = toMarkdownEditorTransactionEvent(transaction, result)
    const standalone = createMarkdownEditorPositionMap(changes)
    changes[0]!.insert = 'changed'
    changes.splice(0)
    expect(Object.isFrozen(event.transaction)).toBe(true)
    expect(Object.isFrozen(event.transaction.changes)).toBe(true)
    expect(event.transaction.changes.every(Object.isFrozen)).toBe(true)
    expect(event.transaction.changes[0]!.insert).toBe('++')
    expect(standalone.map(256, 1)).toBe(288)
    expect(result.positionMap!.map(256, 1)).toBe(288)
    expect(store.undo().value).toBe(before)
    expect(store.redo().value).toBe('++xxxxxxx'.repeat(32))
    expect(store.history.retainedUnits).toBe(96)
  })

  it('keeps the full map for unchanged text and for edits that cancel across boundaries', () => {
    const store = new MarkdownEditorTransactionStore('abc')
    const same = store.dispatch(
      command([
        { from: 0, to: 2, insert: 'ab' },
        { from: 2, to: 3, insert: 'c' },
      ]),
    )
    expect(same.positionMap!.map(1, 1)).toBe(2)
    expect(same.positionMap!.map(1, -1)).toBe(0)
    const cancelled = store.dispatch(
      command([
        { from: 0, to: 1, insert: '' },
        { from: 1, to: 1, insert: 'a' },
      ]),
    )
    expect(cancelled.positionMap!.map(1, 1)).toBe(0)
    for (const result of [same, cancelled]) {
      expect(result).toMatchObject({
        accepted: true,
        value: 'abc',
        valueChanged: false,
        revision: 0,
        history: { undoDepth: 0, retainedUnits: 0 },
      })
    }
  })

  it('accepts empty output, rejects late invalid changes and restores the original', () => {
    const store = new MarkdownEditorTransactionStore('abc🙂')
    const result = store.dispatch(
      command([
        { from: 0, to: 3, insert: 'abc' },
        { from: 3, to: 4, insert: 'y' },
      ]),
    )
    expect(result).toMatchObject({
      accepted: false,
      reason: 'invalid-change',
      revision: 0,
    })
    expect(
      store.dispatch(command([{ from: 0, to: 5, insert: '' }])).value,
    ).toBe('')
    expect(store.undo().value).toBe('abc🙂')
    expect(store.redo().value).toBe('')
  })

  it('keeps the existing history entry if a skipped edit makes replay split a surrogate', () => {
    const store = new MarkdownEditorTransactionStore('a')
    store.dispatch(command([{ from: 1, to: 1, insert: 'b' }]))
    const replace = (insert: string) =>
      store.dispatch({
        changes: [{ from: 0, to: 2, insert }],
        origin: 'programmatic',
        history: 'skip',
      })
    expect(replace('😃').accepted).toBe(true)
    expect(store.undo()).toMatchObject({
      accepted: false,
      reason: 'invalid-change',
      value: '😃',
      history: { undoDepth: 1, redoDepth: 0 },
    })
    expect(replace('xy').accepted).toBe(true)
    expect(store.undo().value).toBe('x')
  })

  it('preserves each merged history map in replay order', () => {
    const store = new MarkdownEditorTransactionStore('ab')
    for (let i = 0; i < 3; i++) {
      store.dispatch(
        {
          origin: 'input',
          history: 'merge',
          selection: { start: 3 + i, end: 3 + i },
          changes: [{ from: 2 + i, to: 2 + i, insert: '+' }],
        },
        { now: i * 10, mergeDirection: 'forward' },
      )
    }
    expect(store.history.undoDepth).toBe(1)
    const undone = store.undo()
    expect(undone.value).toBe('ab')
    const expected = composeMarkdownEditorPositionMaps(
      [4, 3, 2].map((from) => [{ from, to: from + 1, insert: '' }]),
    )
    for (let i = 0; i <= 5; i++) {
      const range = { start: i, end: 5 }
      expect(undone.positionMap!.mapRange(range)).toEqual(
        expected.mapRange(range),
      )
    }
    expect(store.redo().value).toBe('ab+++')
  })

  it('keeps edits at the history limit and evicts all entries for one oversized edit', () => {
    const before = 'x'.repeat(500_000)
    const store = new MarkdownEditorTransactionStore(before)
    const atLimit = 'y'.repeat(500_000)
    store.dispatch(command([{ from: 0, to: before.length, insert: atLimit }]))
    expect(store.history.retainedUnits).toBe(1_000_000)
    expect(store.undo().value).toBe(before)
    expect(store.redo().value).toBe(atLimit)
    const oversized = store.dispatch(
      command([{ from: 0, to: atLimit.length, insert: `${before}+` }]),
    )
    expect(oversized).toMatchObject({
      accepted: true,
      historyChanged: true,
      history: { undoDepth: 0, redoDepth: 0, retainedUnits: 0 },
    })
    expect(store.undo().reason).toBe('no-history')
  })

  it.each([12, 13, 64, 256])(
    'preserves short retained text of length %i, including raw UTF-16',
    (n) => {
      const before = 'a'.repeat(4096)
      const insert = `\udc00${'a'.repeat(n - 2)}\ud800`
      const store = new MarkdownEditorTransactionStore(before)
      const changed = store.dispatch(command([{ from: 4, to: n + 4, insert }]))
      expect(changed.value.slice(4, n + 4)).toBe(insert)
      expect(store.undo().value).toBe(before)
      expect(store.redo().value).toBe(changed.value)
      const skipped = store.dispatch({
        origin: 'programmatic',
        history: 'skip',
        changes: [
          { from: 0, to: 4, insert: '' },
          { from: n + 4, to: 4096, insert: '' },
        ],
      })
      expect(skipped.value).toBe(insert)
    },
  )

  it('checks each field once during validation and stops at an invalid start', () => {
    let reads = 0
    const change = {
      get from() {
        reads += 1
        return 1
      },
      get to() {
        reads += 1
        return 2
      },
      get insert() {
        reads += 1
        return 'Z'
      },
    }
    expect(validateMarkdownEditorChanges('abc', [change])).toBe(true)
    expect(reads).toBe(3)
    const invalid = {
      from: Number.NaN,
      get to() {
        reads += 1
        return 1
      },
      insert: '',
    }
    expect(validateMarkdownEditorChanges('abc', [invalid, change])).toBe(false)
    expect(reads).toBe(3)
  })

  it.each([32, 33, 2048])(
    'handles %i changed and unchanged spans across batch sizes',
    (count) => {
      const value = 'a🙂z'.repeat(count)
      const store = new MarkdownEditorTransactionStore(value)
      const changes = Array.from({ length: count }, (_, i) => ({
        from: i * 4 + 1,
        to: i * 4 + 3,
        insert: i % 2 === 0 ? '🙂' : '!',
      }))
      const expected =
        'a🙂za!z'.repeat(Math.floor(count / 2)) + (count % 2 ? 'a🙂z' : '')
      const result = store.dispatch(command(changes))
      expect(result.value).toBe(expected)
      expect(result.positionMap!.map(value.length, 1)).toBe(expected.length)
      expect(store.undo().value).toBe(value)
      expect(store.redo().value).toBe(expected)
    },
  )
})
