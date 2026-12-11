import {
  createMarkdownEditorProjection,
  type MarkdownEditorTableSyntaxProjection,
} from '@fsusui/wasm/markdown-runtime'

export interface MarkdownEditorTableInsert {
  readonly rows: number
  readonly columns: number
}

export type MarkdownTableAlignment = 'left' | 'center' | 'right'

export interface ParsedMarkdownTable {
  readonly header: readonly string[]
  readonly alignments: readonly (MarkdownTableAlignment | null)[]
  readonly rows: readonly (readonly string[])[]
  readonly columnCount: number
  readonly newline: string
}

const emptyRow = (columns: number, fill: (index: number) => string) =>
  `| ${Array.from({ length: columns }, (_, index) => fill(index)).join(' | ')} |`

export const insertMarkdownTable = ({
  rows,
  columns,
}: MarkdownEditorTableInsert): string => {
  const safeColumns = Math.max(1, columns)
  const safeRows = Math.max(0, rows)
  const header = emptyRow(safeColumns, (index) => `Column ${index + 1}`)
  const divider = `| ${Array.from({ length: safeColumns }, () => '---').join(' | ')} |`
  const body = Array.from({ length: safeRows }, () =>
    emptyRow(safeColumns, () => ''),
  )
  return [header, divider, ...body].join('\n')
}

export const formatMarkdownTableAlignmentCell = (
  alignment?: MarkdownTableAlignment | null,
  minWidth = 3,
): string => {
  if (minWidth <= 3) {
    if (alignment === 'center') return ':---:'
    if (alignment === 'right') return '---:'
    if (alignment === 'left') return ':---'
    return '---'
  }
  const dashes = Math.max(
    1,
    minWidth - (alignment === 'center' ? 2 : alignment ? 1 : 0),
  )
  if (alignment === 'center') return `:${'-'.repeat(dashes)}:`
  if (alignment === 'right') return `${'-'.repeat(Math.max(1, dashes))}:`
  if (alignment === 'left') return `:${'-'.repeat(Math.max(1, dashes))}`
  return '-'.repeat(Math.max(3, minWidth))
}

export const parseMarkdownTableFromProjectionNode = (
  source: string,
  node: {
    readonly rawRange: { readonly start: number; readonly end: number }
    readonly table?: MarkdownEditorTableSyntaxProjection
  },
): ParsedMarkdownTable | null => {
  const semantic = node.table
  if (!semantic || semantic.separatorRow !== 1 || semantic.rows.length < 2) {
    return null
  }
  const headerRow = semantic.rows[0]!
  const separatorRow = semantic.rows[semantic.separatorRow]!
  const columnCount = headerRow.rawCellRanges.length
  if (
    columnCount === 0 ||
    separatorRow.rawCellRanges.length !== columnCount ||
    semantic.alignments.length !== columnCount
  ) {
    return null
  }
  const tableStart = node.rawRange.start
  const tableEnd = node.rawRange.end
  const firstCrLf = source.indexOf('\r\n', tableStart)
  const newline = firstCrLf !== -1 && firstCrLf < tableEnd ? '\r\n' : '\n'

  const headerCells = new Array<string>(columnCount)
  for (let c = 0; c < columnCount; c += 1) {
    const r = headerRow.rawCellRanges[c]!
    headerCells[c] = source.slice(r.start, r.end)
  }
  const alignments = new Array<MarkdownTableAlignment | null>(columnCount)
  for (let c = 0; c < columnCount; c += 1) {
    const a = semantic.alignments[c]!
    alignments[c] = a === 'none' ? null : a
  }
  const bodyCount = semantic.rows.length - 2
  const rows = new Array<readonly string[]>(bodyCount)
  let outRow = 0
  for (let rIdx = 0; rIdx < semantic.rows.length; rIdx += 1) {
    if (rIdx === 0 || rIdx === semantic.separatorRow) continue
    const cellRanges = semantic.rows[rIdx]!.rawCellRanges
    if (cellRanges.length > columnCount) return null
    const rowCells = new Array<string>(columnCount)
    for (let c = 0; c < columnCount; c += 1) {
      if (c < cellRanges.length) {
        const cr = cellRanges[c]!
        rowCells[c] = source.slice(cr.start, cr.end)
      } else {
        rowCells[c] = ''
      }
    }
    rows[outRow++] = Object.freeze(rowCells)
  }
  return {
    header: Object.freeze(headerCells),
    alignments: Object.freeze(alignments),
    rows: Object.freeze(rows),
    columnCount,
    newline,
  }
}

export const parseMarkdownTableBlock = (
  tableText: string,
): ParsedMarkdownTable | null => {
  const projection = createMarkdownEditorProjection(tableText)
  const tables = projection.nodes.filter(
    (node) => node.kind === 'table' && node.status === 'valid' && node.table,
  )
  if (tables.length !== 1) return null
  const node = tables[0]!
  if (node.rawRange.start !== 0) return null
  for (let i = node.rawRange.end; i < tableText.length; i += 1) {
    const c = tableText.charCodeAt(i)
    if (c !== 10 && c !== 13) return null
  }
  return parseMarkdownTableFromProjectionNode(tableText, node)
}

export const serializeMarkdownTable = (
  table: {
    readonly header: readonly string[]
    readonly alignments?: readonly (MarkdownTableAlignment | null)[]
    readonly rows: readonly (readonly string[])[]
    readonly newline?: string
  },
  pad = false,
): string => {
  const nl = table.newline ?? '\n'
  const colCount = Math.max(
    table.header.length,
    table.alignments?.length ?? 0,
    ...table.rows.map((r) => r.length),
  )
  if (colCount === 0) return ''

  if (!pad) {
    const headerRow = `| ${table.header.map((c) => c ?? '').join(' | ')} |`
    const sepRow = `| ${Array.from({ length: colCount }, (_, i) =>
      formatMarkdownTableAlignmentCell(table.alignments?.[i]),
    ).join(' | ')} |`
    const bodyRows = table.rows.map((row) => {
      const paddedRow = Array.from(
        { length: colCount },
        (_, i) => row[i] ?? '',
      )
      return `| ${paddedRow.join(' | ')} |`
    })
    return [headerRow, sepRow, ...bodyRows].join(nl)
  }

  const colWidths = Array.from({ length: colCount }, () => 3)
  for (let c = 0; c < colCount; c++) {
    colWidths[c] = Math.max(colWidths[c]!, (table.header[c] ?? '').length)
    for (const row of table.rows) {
      colWidths[c] = Math.max(colWidths[c]!, (row[c] ?? '').length)
    }
  }

  const padCell = (
    cellContent: string,
    col: number,
    align: MarkdownTableAlignment | null | undefined,
  ) => {
    const width = colWidths[col]!
    const diff = width - cellContent.length
    if (diff <= 0) return cellContent
    if (align === 'right') {
      return ' '.repeat(diff) + cellContent
    }
    if (align === 'center') {
      const left = Math.floor(diff / 2)
      const right = diff - left
      return ' '.repeat(left) + cellContent + ' '.repeat(right)
    }
    return cellContent + ' '.repeat(diff)
  }

  const headerRow = `| ${table.header
    .map((c, i) => padCell(c ?? '', i, table.alignments?.[i]))
    .join(' | ')} |`

  const sepRow = `| ${Array.from({ length: colCount }, (_, i) =>
    formatMarkdownTableAlignmentCell(table.alignments?.[i], colWidths[i]),
  ).join(' | ')} |`

  const bodyRows = table.rows.map((row) => {
    const cells = Array.from({ length: colCount }, (_, i) =>
      padCell(row[i] ?? '', i, table.alignments?.[i]),
    )
    return `| ${cells.join(' | ')} |`
  })

  return [headerRow, sepRow, ...bodyRows].join(nl)
}

export const serializeMarkdownTableWithLineEnding = (
  table: ParsedMarkdownTable,
  original: string,
  pad = false,
): string => {
  const serialized = serializeMarkdownTable(table, pad)
  if (original.endsWith('\n')) {
    return serialized.endsWith('\n') ? serialized : `${serialized}\n`
  }
  return serialized.endsWith('\n') ? serialized.slice(0, -1) : serialized
}

const isAsciiSpaceCode = (c: number) => c === 32 || c === 9

// Serializes a ParsedMarkdownTable (matching serializeMarkdownTableWithLineEnding) AND
// computes the exact parser-trimmed { start, end } relative offset of (targetRow, targetColumn)
// in O(1) without running a second full WASM projection over the serialized output.
export const serializeMarkdownTableWithTargetCell = (
  table: ParsedMarkdownTable,
  original: string,
  targetRow: number,
  targetColumn: number,
  pad = false,
): {
  readonly serialized: string
  readonly cellRange: { readonly start: number; readonly end: number } | null
  readonly exact: boolean
} => {
  const nl = table.newline ?? '\n'
  let colCount = Math.max(table.header.length, table.alignments?.length ?? 0)
  for (let r = 0; r < table.rows.length; r += 1) {
    const len = table.rows[r]!.length
    if (len > colCount) colCount = len
  }
  if (colCount === 0) {
    const serialized = original.endsWith('\n') ? '\n' : ''
    return { serialized, cellRange: null, exact: true }
  }

  if (pad) {
    const serialized = serializeMarkdownTableWithLineEnding(table, original, true)
    return { serialized, cellRange: null, exact: false }
  }

  const lineCount = 2 + table.rows.length
  const lines = new Array<string>(lineCount)

  const formatRow = (cells: readonly string[]): string => {
    let row = '| '
    for (let c = 0; c < colCount; c += 1) {
      if (c > 0) row += ' | '
      row += cells[c] ?? ''
    }
    row += ' |'
    return row
  }

  lines[0] = formatRow(table.header)
  let sepRow = '| '
  for (let c = 0; c < colCount; c += 1) {
    if (c > 0) sepRow += ' | '
    sepRow += formatMarkdownTableAlignmentCell(table.alignments?.[c])
  }
  sepRow += ' |'
  lines[1] = sepRow
  for (let r = 0; r < table.rows.length; r += 1) {
    lines[r + 2] = formatRow(table.rows[r]!)
  }

  let serialized = lines.join(nl)
  if (original.endsWith('\n')) {
    if (!serialized.endsWith('\n')) serialized += '\n'
  } else if (serialized.endsWith('\n')) {
    serialized = serialized.slice(0, -1)
  }

  // targetRow: 0 is header (line 0), >= 1 are body rows (line targetRow + 1)
  const targetLineIdx = targetRow === 0 ? 0 : targetRow + 1
  if (
    targetRow < 0 ||
    targetLineIdx >= lineCount ||
    targetColumn < 0 ||
    targetColumn >= colCount
  ) {
    return { serialized, cellRange: null, exact: true }
  }

  const targetCells = targetRow === 0 ? table.header : table.rows[targetRow - 1]!
  // If any cell in target row contains pipe/escape/backtick/newline, fall back to parser
  for (let c = 0; c < colCount; c += 1) {
    const cell = targetCells[c] ?? ''
    if (
      cell.includes('|') ||
      cell.includes('\\') ||
      cell.includes('`') ||
      cell.includes('\n') ||
      cell.includes('\r')
    ) {
      return { serialized, cellRange: null, exact: false }
    }
  }

  let rowOffset = 0
  const nlLen = nl.length
  for (let i = 0; i < targetLineIdx; i += 1) {
    rowOffset += lines[i]!.length + nlLen
  }
  // Walk up to targetColumn inside "| c0 | c1 | ... |"
  // Pipe before cell 0 is at rowOffset + 0; between pipe and next pipe is " " + cell + " ".
  let pipePos = rowOffset
  for (let c = 0; c < targetColumn; c += 1) {
    pipePos += 3 + (targetCells[c]?.length ?? 0)
  }
  const cellText = targetCells[targetColumn] ?? ''
  const rawStart = pipePos + 1
  const rawEnd = pipePos + 3 + cellText.length
  // Match C++ fill_table_cell_source_ranges trim of leading/trailing ASCII space/tab
  let s = rawStart
  let e = rawEnd
  while (s < e && isAsciiSpaceCode(serialized.charCodeAt(s))) s += 1
  while (e > s && isAsciiSpaceCode(serialized.charCodeAt(e - 1))) e -= 1
  return { serialized, cellRange: { start: s, end: e }, exact: true }
}

export const formatMarkdownTableBlock = (
  tableBlock: string,
  pad = false,
): string | null => {
  const parsed = parseMarkdownTableBlock(tableBlock)
  if (!parsed) return null
  const formatted = serializeMarkdownTable(parsed, pad)
  return tableBlock.endsWith('\n') ? `${formatted}\n` : formatted
}

export const formatMarkdownTable = (source: string): string => {
  const nodes = createMarkdownEditorProjection(source).nodes
  const tables: typeof nodes[number][] = []
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!
    if (node.kind === 'table' && node.status === 'valid' && node.table !== undefined) {
      tables.push(node)
    }
  }
  if (tables.length === 0) return source
  let sorted = true
  for (let i = 1; i < tables.length; i += 1) {
    if (tables[i]!.rawRange.start < tables[i - 1]!.rawRange.start) {
      sorted = false
      break
    }
  }
  if (!sorted) {
    tables.sort((left, right) => left.rawRange.start - right.rawRange.start)
  }
  const pieces: string[] = []
  let cursor = 0
  let changed = false
  for (let i = 0; i < tables.length; i += 1) {
    const node = tables[i]!
    const start = node.rawRange.start
    const end = node.rawRange.end
    if (start < cursor) continue
    const parsed = parseMarkdownTableFromProjectionNode(source, node)
    if (!parsed) continue
    const serialized = serializeMarkdownTable(parsed, false)
    const endsWithNl = end > start && source.charCodeAt(end - 1) === 10
    const formatted = endsWithNl ? `${serialized}\n` : serialized
    pieces.push(source.slice(cursor, start), formatted)
    cursor = end
    changed = true
  }
  if (!changed) return source
  if (cursor < source.length) pieces.push(source.slice(cursor))
  return pieces.join('')
}
