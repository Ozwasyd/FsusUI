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

  it('replays adjacent replacements of unequal widths and maps all intermediate cuts', () => {
    const store = new MarkdownEditorTransactionStore('Xab🙂cdZ')
    const changes = [
      { from: 1, to: 2, insert: 'A1' },
      { from: 3, to: 4, insert: '' },
      { from: 3, to: 5, insert: '中' },
      { from: 4, to: 5, insert: 'C' },
    ]
    for (const [i, change] of changes.entries()) {
      const cursor = change.from + change.insert.length
      expect(
        store.dispatch(
          {
            changes: [change],
            origin: 'input',
            history: 'merge',
            selection: { start: cursor, end: cursor },
          },
          { now: i, mergeDirection: 'forward' },
        ).accepted,
      ).toBe(true)
    }
    expect(store.history.undoDepth).toBe(1)
    expect(store.value).toBe('XA1中CdZ')
    expect(store.undo().value).toBe('Xab🙂cdZ')
    const redo = store.redo()
    expect(redo.value).toBe('XA1中CdZ')
    const expected = composeMarkdownEditorPositionMaps(
      changes.map((change) => [change]),
    )
    for (const start of [0, 1, 2, 3, 5, 6, 7]) {
      const anchor = { start, end: start + 1 }
      expect(redo.positionMap!.mapRange(anchor)).toEqual(
        expected.mapRange(anchor),
      )
    }
    const prefix = { start: 0, end: 1 }
    expect(redo.positionMap!.rebase(prefix)).toEqual(expected.rebase(prefix))
    for (const map of [expected, redo.positionMap!]) {
      expect(() => map.rebase({ start: 5, end: 6 })).toThrow(
        'remap start 5 is outside the map',
      )
    }
  })

  it('replays a batch followed by nonadjacent edits in one merge group', () => {
    const store = new MarkdownEditorTransactionStore('abcd')
    const steps = [
      [
        { from: 0, to: 0, insert: '<' },
        { from: 4, to: 4, insert: '>' },
      ],
      [{ from: 2, to: 3, insert: 'B' }],
      [{ from: 4, to: 5, insert: 'D' }],
    ]
    for (const [i, changes] of steps.entries()) {
      const cursor = i === 0 ? 2 : i === 1 ? 4 : 5
      expect(
        store.dispatch(
          {
            changes,
            origin: 'input',
            history: 'merge',
            selection: { start: cursor, end: cursor },
          },
          { now: i, mergeDirection: 'forward' },
        ).accepted,
      ).toBe(true)
    }
    expect(store.history.undoDepth).toBe(1)
    expect(store.undo().value).toBe('abcd')
    const redo = store.redo()
    expect(redo.value).toBe('<aBcD>')
    const expected = composeMarkdownEditorPositionMaps(steps)
    expect(redo.positionMap!.mapRange({ start: 0, end: 4 })).toEqual(
      expected.mapRange({ start: 0, end: 4 }),
    )
  })

  it.each(['typing', 'backspace', 'delete'] as const)(
    'replays adjacent %s as one history entry without losing intermediate positions',
    (kind) => {
      const pieces = ['A', '🙂', 'ab', '👩🏽‍💻', 'Q']
      const text = pieces.join('')
      const filled = `x${text}y`
      const original = kind === 'typing' ? 'xy' : filled
      const result = kind === 'typing' ? filled : 'xy'
      const store = new MarkdownEditorTransactionStore(original)
      const forward: MarkdownEditorChange[][] = []
      const inverse: MarkdownEditorChange[][] = []
      let cursor = kind === 'backspace' ? text.length + 1 : 1
      const direction = kind === 'backspace' ? 'backward' : 'forward'
      if (kind === 'backspace') pieces.reverse()
      for (const [i, part] of pieces.entries()) {
        const from = kind === 'backspace' ? cursor - part.length : cursor
        const to = kind === 'delete' ? cursor + part.length : cursor
        const insert = kind === 'typing' ? part : ''
        const change = { from, to, insert }
        cursor = from + insert.length
        const edit = store.dispatch(
          {
            changes: [change],
            origin: 'input',
            history: 'merge',
            selection: { start: cursor, end: cursor },
          },
          { mergeDirection: direction, now: i * 5 },
        )
        expect(edit.accepted).toBe(true)
        forward.push([change])
        inverse.unshift([
          { from, to: cursor, insert: kind === 'typing' ? '' : part },
        ])
      }
      expect(store.history.undoDepth).toBe(1)
      expect(store.value).toBe(result)
      const undo = store.undo()
      expect(undo.value).toBe(original)
      const redo = store.redo()
      expect(redo.value).toBe(result)
      expect(store.undo().value).toBe(original)
      store.reset('after')
      for (const [replay, steps] of [
        [undo, inverse],
        [redo, forward],
      ] as const) {
        const expected = composeMarkdownEditorPositionMaps(steps)
        const map = replay.positionMap!
        expect(Object.isFrozen(map)).toBe(true)
        for (let i = 0; i <= filled.length; i++) {
          expect(map.map(i, -1)).toBe(expected.map(i, -1))
          expect(map.map(i, 1)).toBe(expected.map(i, 1))
          const range = { start: i, end: filled.length }
          expect(map.mapRange(range)).toEqual(expected.mapRange(range))
        }
        expect(map.rebase({ start: 0, end: 1 })).toEqual(
          expected.rebase({ start: 0, end: 1 }),
        )
        expect(() => map.map(-1, 1)).toThrow(RangeError)
      }
    },
  )

  it.each([
    ['inside a pair', 'a😃b'],
    ['after joining two surrogate halves', 'a\ud800X\udc00b'],
    ['outside the new value', 'ab'],
  ])(
    'keeps a merged entry when a skipped edit makes an intermediate cut invalid %s',
    (_, replacement) => {
      const store = new MarkdownEditorTransactionStore('ab')
      for (let i = 1; i <= 2; i++) {
        store.dispatch(
          {
            changes: [{ from: i, to: i, insert: '+' }],
            history: 'merge',
            origin: 'input',
            selection: { start: i + 1, end: i + 1 },
          },
          { now: i, mergeDirection: 'forward' },
        )
      }
      const replace = (insert: string) =>
        store.dispatch({
          changes: [{ from: 0, to: store.value.length, insert }],
          origin: 'programmatic',
          history: 'skip',
        })
      expect(replace(replacement).accepted).toBe(true)
      expect(store.undo()).toMatchObject({
        accepted: false,
        reason: 'invalid-change',
        value: replacement,
        history: { undoDepth: 1, redoDepth: 0 },
      })
      expect(replace('x12y').accepted).toBe(true)
      expect(store.undo().value).toBe('xy')
    },
  )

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
