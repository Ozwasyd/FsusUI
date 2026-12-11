import { describe, expect, it, vi } from 'vitest'
import {
  calculateMarkdownSourceAnchorY,
  type MarkdownEditorSourceAnchorLayoutInput,
  type MarkdownEditorSourceAnchorPrefix,
} from '../markdown-editor/src/markdown-editor-writing-aids'

const firstLine = 'The first line wraps'
const secondLine = 'The second line also wraps'
const completeLines = `${firstLine}\n${secondLine}\n`
const caretLine = 'Editing here'
const measure = (text: string) => text.length * 8

const layoutInput = (source: string): MarkdownEditorSourceAnchorLayoutInput => ({
  caretSourceOffset: source.length,
  inlineSize: 80,
  lineHeight: 20,
  measureTextWidth: measure,
  paddingBlockStart: 4,
  source,
})

const emptyPrefix = (): MarkdownEditorSourceAnchorPrefix => ({
  source: '',
  inlineSize: 0,
  visualLine: 0,
})

describe('Markdown editor typewriter layout prefix', () => {
  it('remeasures the caret line while reusing completed lines across local edits', () => {
    const prefix = emptyPrefix()
    const source = completeLines + caretLine
    expect(calculateMarkdownSourceAnchorY(layoutInput(source), prefix)).toBe(
      calculateMarkdownSourceAnchorY(layoutInput(source)),
    )
    expect(prefix.source).toBe(completeLines)

    const measureTextWidth = vi.fn(measure)
    const input = layoutInput(`${source} 📝\na new line`)
    expect(calculateMarkdownSourceAnchorY({ ...input, measureTextWidth }, prefix)).toBe(
      calculateMarkdownSourceAnchorY(input),
    )
    expect(measureTextWidth).not.toHaveBeenCalledWith(firstLine)
    expect(measureTextWidth).not.toHaveBeenCalledWith(secondLine)
    expect(measureTextWidth).toHaveBeenCalledWith(`${caretLine} 📝`)
    expect(prefix.source).toBe(`${source} 📝\n`)
  })

  it('recomputes after earlier edits, changed widths, and backward navigation', () => {
    const prefix = emptyPrefix()
    const source = completeLines + caretLine
    calculateMarkdownSourceAnchorY(layoutInput(source), prefix)
    const edited = layoutInput(`One replaced opening line\n${secondLine}\n${caretLine}`)
    const measureTextWidth = vi.fn(measure)

    for (const input of [
      edited,
      { ...edited, inlineSize: 35 },
      { ...edited, inlineSize: 140 },
      { ...edited, inlineSize: 140, caretSourceOffset: 8 },
      layoutInput('A reset document'),
    ]) {
      measureTextWidth.mockClear()
      expect(calculateMarkdownSourceAnchorY({ ...input, measureTextWidth }, prefix)).toBe(
        calculateMarkdownSourceAnchorY(input),
      )
      expect(measureTextWidth).toHaveBeenCalled()
    }
    expect(prefix.source).toBe('')
  })
})
