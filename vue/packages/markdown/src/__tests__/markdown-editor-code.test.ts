import { describe, expect, it } from 'vitest'
import { insertMarkdownCodeFence } from '../markdown-editor/src/markdown-editor-code'

describe('Markdown editor code fences', () => {
  it.each(['`', '~'] as const)(
    'uses the shortest safe %s fence for the selected source only',
    (char) => {
      const outer = char.repeat(529)
      const body = `${char.repeat(3)}\n示例 ${char.repeat(512)}\n${char.repeat(4)}`
      const end = outer.length + body.length
      const fence = char.repeat(513)
      const inserted = `${fence}js\n${body}\n${fence}`

      const plan = insertMarkdownCodeFence({
        fence: char,
        language: 'javascript',
        revision: 8,
        selection: { direction: 'backward', end, start: outer.length },
        source: outer + body + outer,
      })

      expect(plan.transaction).toMatchObject({
        changes: [{ from: outer.length, insert: inserted, to: end }],
        expectedRevision: 8,
        history: 'separate',
        selection: {
          direction: 'none',
          end: outer.length + inserted.length,
          start: outer.length + inserted.length,
        },
      })
    },
  )
})
