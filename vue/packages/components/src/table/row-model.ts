import type { VNode } from 'vue'
import { getByPath } from '@fsusui/core'
import type {
  FsusSortOrder,
  FsusTableColumnDef,
  FsusTableSummaryMethod,
  TableFlatRow,
  TableVisibleSlice,
} from './types'

export const collectTreeParentKeys = (
  rows: Record<string, any>[],
  rowKey: string,
  childrenKey: string,
  out = new Set<string | number>(),
): Set<string | number> => {
  rows.forEach((row, idx) => {
    const kids = row[childrenKey]
    if (Array.isArray(kids) && kids.length > 0) {
      out.add(row[rowKey] ?? idx)
      collectTreeParentKeys(kids, rowKey, childrenKey, out)
    }
  })
  return out
}

let cachedCollator: Intl.Collator | undefined
const getDefaultCollator = () => (cachedCollator ??= new Intl.Collator())

const isSimplePropKey = (key: string) => !key.includes('.') && !key.includes('[')

const f64Scratch = new Float64Array(1)
const u32Scratch = new Uint32Array(f64Scratch.buffer)

// 100% stable O(N) Float64 LSD Radix Sort over indices [0..n-1]
const radixSortFiniteNumericIndices = (
  values: Float64Array,
  n: number,
  ascending: boolean,
): Uint32Array => {
  const loA = new Uint32Array(n)
  const hiA = new Uint32Array(n)
  const idxA = new Uint32Array(n)
  const loB = new Uint32Array(n)
  const hiB = new Uint32Array(n)
  const idxB = new Uint32Array(n)

  const counts = new Uint32Array(8 * 256)
  for (let i = 0; i < n; i += 1) {
    const v = values[i]!
    f64Scratch[0] = v === 0 ? 0 : v // canonicalize -0.0 -> +0.0
    let lo = u32Scratch[0]!
    let hi = u32Scratch[1]!
    if ((hi & 0x80000000) !== 0) {
      lo = (~lo) >>> 0
      hi = (~hi) >>> 0
    } else {
      hi = (hi ^ 0x80000000) >>> 0
    }
    if (!ascending) {
      lo = (~lo) >>> 0
      hi = (~hi) >>> 0
    }
    loA[i] = lo
    hiA[i] = hi
    idxA[i] = i
    counts[lo & 0xff]! += 1
    counts[256 + ((lo >>> 8) & 0xff)]! += 1
    counts[512 + ((lo >>> 16) & 0xff)]! += 1
    counts[768 + (lo >>> 24)]! += 1
    counts[1024 + (hi & 0xff)]! += 1
    counts[1280 + ((hi >>> 8) & 0xff)]! += 1
    counts[1536 + ((hi >>> 16) & 0xff)]! += 1
    counts[1792 + (hi >>> 24)]! += 1
  }

  let srcLo = loA
  let dstLo = loB
  let srcHi = hiA
  let dstHi = hiB
  let srcIdx = idxA
  let dstIdx = idxB
  const offsets = new Uint32Array(256)

  for (let pass = 0; pass < 8; pass += 1) {
    const base = pass << 8
    const isHi = pass >= 4
    const shift = (pass & 3) << 3
    const firstKey = isHi ? srcHi[0]! : srcLo[0]!
    const firstBucket = (firstKey >>> shift) & 0xff
    if (counts[base + firstBucket] === n) continue

    let sum = 0
    for (let b = 0; b < 256; b += 1) {
      offsets[b] = sum
      sum += counts[base + b]!
    }
    if (isHi) {
      for (let i = 0; i < n; i += 1) {
        const hi = srcHi[i]!
        const pos = offsets[(hi >>> shift) & 0xff]!
        offsets[(hi >>> shift) & 0xff] = pos + 1
        dstLo[pos] = srcLo[i]!
        dstHi[pos] = hi
        dstIdx[pos] = srcIdx[i]!
      }
    } else {
      for (let i = 0; i < n; i += 1) {
        const lo = srcLo[i]!
        const pos = offsets[(lo >>> shift) & 0xff]!
        offsets[(lo >>> shift) & 0xff] = pos + 1
        dstLo[pos] = lo
        dstHi[pos] = srcHi[i]!
        dstIdx[pos] = srcIdx[i]!
      }
    }
    let tmp = srcLo
    srcLo = dstLo
    dstLo = tmp
    tmp = srcHi
    srcHi = dstHi
    dstHi = tmp
    tmp = srcIdx
    srcIdx = dstIdx
    dstIdx = tmp
  }

  return srcIdx
}

export const filterTableRows = (
  data: Record<string, any>[],
  leafColumns: FsusTableColumnDef[],
  activeFilters: Record<string, unknown[]>,
): Record<string, any>[] => {
  const activeKeys = Object.keys(activeFilters)
  if (activeKeys.length === 0) return data

  const colByKey = new Map<string, FsusTableColumnDef>()
  for (let i = 0; i < leafColumns.length; i += 1) {
    const col = leafColumns[i]!
    colByKey.set(col.key, col)
  }

  const compiled: Array<{
    readonly col: FsusTableColumnDef
    readonly values: unknown[]
    readonly valueSet: Set<unknown> | null
    readonly singleValue: unknown
    readonly propKey: string
    readonly simpleProp: boolean
  }> = []

  for (let i = 0; i < activeKeys.length; i += 1) {
    const colKey = activeKeys[i]!
    const vals = activeFilters[colKey]
    if (!vals || vals.length === 0) continue
    const col = colByKey.get(colKey)
    if (!col) continue
    const propKey = col.prop || col.key
    compiled.push({
      col,
      values: vals,
      valueSet: !col.filterMethod && vals.length > 3 ? new Set(vals) : null,
      singleValue: vals[0],
      propKey,
      simpleProp: isSimplePropKey(propKey),
    })
  }
  if (compiled.length === 0) return data

  const filterCount = compiled.length
  const out: Record<string, any>[] = []
  for (let r = 0; r < data.length; r += 1) {
    const row = data[r]!
    let matchesAll = true
    for (let f = 0; f < filterCount; f += 1) {
      const entry = compiled[f]!
      if (entry.col.filterMethod) {
        let matched = false
        for (let v = 0; v < entry.values.length; v += 1) {
          if (entry.col.filterMethod(entry.values[v], row, entry.col)) {
            matched = true
            break
          }
        }
        if (!matched) {
          matchesAll = false
          break
        }
      } else {
        const cellVal = entry.simpleProp
          ? row[entry.propKey]
          : getByPath(row, entry.propKey)
        if (entry.valueSet !== null) {
          if (!entry.valueSet.has(cellVal)) {
            matchesAll = false
            break
          }
        } else if (entry.values.length === 1) {
          if (cellVal !== entry.singleValue) {
            matchesAll = false
            break
          }
        } else if (!entry.values.includes(cellVal)) {
          matchesAll = false
          break
        }
      }
    }
    if (matchesAll) out.push(row)
  }
  return out
}

export const sortTableRows = (
  data: Record<string, any>[],
  sortKey: string,
  sortOrder: FsusSortOrder,
): Record<string, any>[] => {
  if (!sortKey || !sortOrder) return data
  const n = data.length
  if (n <= 1) return [...data]

  const ascending = sortOrder === 'asc'
  const dir = ascending ? 1 : -1
  const simple = isSimplePropKey(sortKey)

  // Single-pass Schwartzian extraction + type classification
  const rawValues = new Array<unknown>(n)
  let allFiniteNumbers = true
  let allNonNullStrings = true
  let hasNullish = false

  for (let i = 0; i < n; i += 1) {
    const row = data[i]!
    const val = simple ? row[sortKey] : getByPath(row, sortKey)
    rawValues[i] = val
    const t = typeof val
    if (t === 'number') {
      allNonNullStrings = false
      if (!Number.isFinite(val)) allFiniteNumbers = false
    } else if (t === 'string') {
      allFiniteNumbers = false
    } else {
      allFiniteNumbers = false
      allNonNullStrings = false
      if (val === null || val === undefined) hasNullish = true
    }
  }

  // Fast path 1: pure finite numeric column -> O(N) LSD Radix Sort (for n >= 256) or TypedArray index sort
  if (allFiniteNumbers) {
    if (n >= 256) {
      const nums = new Float64Array(n)
      for (let i = 0; i < n; i += 1) nums[i] = rawValues[i] as number
      const sortedIdx = radixSortFiniteNumericIndices(nums, n, ascending)
      const out = new Array<Record<string, any>>(n)
      for (let i = 0; i < n; i += 1) out[i] = data[sortedIdx[i]!]!
      return out
    }
    const indices = new Array<number>(n)
    for (let i = 0; i < n; i += 1) indices[i] = i
    indices.sort((a, b) => ((rawValues[a] as number) - (rawValues[b] as number)) * dir)
    const out = new Array<Record<string, any>>(n)
    for (let i = 0; i < n; i += 1) out[i] = data[indices[i]!]!
    return out
  }

  // Fast path 2: pure string column -> Schwartzian + single cached Intl.Collator
  const collator = getDefaultCollator()
  if (allNonNullStrings) {
    const indices = new Array<number>(n)
    for (let i = 0; i < n; i += 1) indices[i] = i
    indices.sort((a, b) => {
      const sa = rawValues[a] as string
      const sb = rawValues[b] as string
      return sa === sb ? 0 : collator.compare(sa, sb) * dir
    })
    const out = new Array<Record<string, any>>(n)
    for (let i = 0; i < n; i += 1) out[i] = data[indices[i]!]!
    return out
  }

  // General mixed / nullable path (exact original semantics with pre-extracted values + cached collator)
  const stringified = hasNullish ? null : new Array<string>(n)
  const indices = new Array<number>(n)
  for (let i = 0; i < n; i += 1) indices[i] = i
  indices.sort((a, b) => {
    const va = rawValues[a]
    const vb = rawValues[b]
    if (va === vb) return 0
    if (va === undefined || va === null) return 1
    if (vb === undefined || vb === null) return -1
    if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir
    const sa = stringified ? (stringified[a] ??= String(va)) : String(va)
    const sb = stringified ? (stringified[b] ??= String(vb)) : String(vb)
    return collator.compare(sa, sb) * dir
  })
  const out = new Array<Record<string, any>>(n)
  for (let i = 0; i < n; i += 1) out[i] = data[indices[i]!]!
  return out
}

export const hasTreeChildren = (rows: Record<string, any>[], childrenKey: string): boolean => {
  for (let i = 0; i < rows.length; i += 1) {
    const kids = rows[i]![childrenKey]
    if (Array.isArray(kids) && kids.length > 0) return true
  }
  return false
}

export const flattenTreeRows = (
  rows: Record<string, any>[],
  rowKey: string,
  childrenKey: string,
  treeExpandedKeys: Set<string | number>,
): TableFlatRow[] => {
  const out: TableFlatRow[] = []
  const walk = (list: Record<string, any>[], depth: number, prefix: string) => {
    for (let idx = 0; idx < list.length; idx += 1) {
      const row = list[idx]!
      const key = row[rowKey] ?? `${prefix}${idx}`
      const kids = row[childrenKey]
      const hasChildren = Array.isArray(kids) && kids.length > 0
      const treeExpanded = hasChildren && treeExpandedKeys.has(key)
      out.push({ row, key, depth, hasChildren, treeExpanded })
      if (treeExpanded) {
        walk(kids, depth + 1, `${key}-`)
      }
    }
  }
  walk(rows, 0, '')
  return out
}

export const isTableVirtualized = (options: {
  height: number | string | undefined
  expandable: boolean
  hasSpanMethod: boolean
  rowCount: number
  virtualThreshold: number
}): boolean =>
  options.height !== undefined &&
  !options.expandable &&
  !options.hasSpanMethod &&
  options.rowCount > options.virtualThreshold

export const computeVisibleSlice = (options: {
  virtualized: boolean
  rowCount: number
  scrollTop: number
  rowHeight: number
  viewportPx: number
}): TableVisibleSlice => {
  if (!options.virtualized) {
    return { start: 0, end: options.rowCount, topPad: 0, bottomPad: 0 }
  }
  const start = Math.max(0, Math.floor(options.scrollTop / options.rowHeight) - 5)
  const count = Math.ceil(options.viewportPx / options.rowHeight) + 10
  const end = Math.min(options.rowCount, start + count)
  return {
    start,
    end,
    topPad: start * options.rowHeight,
    bottomPad: Math.max(0, (options.rowCount - end) * options.rowHeight),
  }
}

export const computeSummaryValues = (options: {
  showSummary: boolean
  leafColumns: FsusTableColumnDef[]
  rows: Record<string, any>[]
  summaryMethod?: FsusTableSummaryMethod
  sumText?: string
  defaultSumText: string
}): Array<string | number | VNode> => {
  if (!options.showSummary) return []
  if (options.summaryMethod) {
    return options.summaryMethod({ columns: options.leafColumns, data: options.rows })
  }
  const cols = options.leafColumns
  const colCount = cols.length
  const rows = options.rows
  const rowCount = rows.length
  const out = new Array<string | number | VNode>(colCount)
  if (colCount === 0) return out
  out[0] = options.sumText ?? options.defaultSumText

  for (let c = 1; c < colCount; c += 1) {
    const col = cols[c]!
    const propKey = col.prop || col.key
    const simple = isSimplePropKey(propKey)
    let sum = 0
    let count = 0
    for (let r = 0; r < rowCount; r += 1) {
      const row = rows[r]!
      const raw = simple ? row[propKey] : getByPath(row, propKey)
      const n = Number(raw)
      if (Number.isFinite(n)) {
        sum += n
        count += 1
      }
    }
    out[c] = count === 0 ? '' : Number.isInteger(sum) ? String(sum) : sum.toFixed(2)
  }
  return out
}
