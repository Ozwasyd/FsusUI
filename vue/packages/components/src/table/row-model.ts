import { isReactive, isRef, toRaw, type VNode } from 'vue'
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

const ASCII_CONTRACTION_LANGS = /*#__PURE__*/ new Set([
  'bs',
  'cs',
  'cy',
  'da',
  'hr',
  'hu',
  'lt',
  'lv',
  'nb',
  'nn',
  'no',
  'sk',
  'sq',
  'sr',
  'vi',
])

let cachedAsciiPrimaryTable: Uint8Array | null | undefined

// Calibrate an exact 128-entry UCA primary-weight table from the active Intl.Collator
// once at startup. Printable ASCII (0x20..0x7E) maps to 1..127 (0 = end-of-string).
// Any two strings whose packed 8-byte primary keys differ are guaranteed to compare
// identically to collator.compare(a, b); equal-key buckets refine with collator.compare.
const getAsciiPrimaryTable = (collator: Intl.Collator): Uint8Array | null => {
  if (cachedAsciiPrimaryTable !== undefined) return cachedAsciiPrimaryTable
  const resolved = collator.resolvedOptions()
  const baseLang = (resolved.locale || '').split('-')[0]!.toLowerCase()
  if (
    resolved.usage !== 'sort' ||
    resolved.numeric ||
    resolved.ignorePunctuation ||
    resolved.collation === 'trad' ||
    ASCII_CONTRACTION_LANGS.has(baseLang)
  ) {
    cachedAsciiPrimaryTable = null
    return null
  }
  // Self-verify no ASCII contractions / non-standard multi-char weights
  if (
    collator.compare('ch', 'd') >= 0 ||
    collator.compare('ll', 'm') >= 0 ||
    collator.compare('aa', 'b') >= 0
  ) {
    cachedAsciiPrimaryTable = null
    return null
  }
  const chars: string[] = []
  for (let code = 0x20; code <= 0x7e; code += 1) {
    chars.push(String.fromCharCode(code))
  }
  chars.sort((a, b) => collator.compare(a, b))
  const table = new Uint8Array(128)
  let weight = 1
  for (let i = 0; i < chars.length; i += 1) {
    if (i > 0 && collator.compare(`${chars[i - 1]!}z`, `${chars[i]!}a`) < 0) {
      weight += 1
    }
    if (weight > 255) {
      cachedAsciiPrimaryTable = null
      return null
    }
    table[chars[i]!.charCodeAt(0)] = weight
  }
  // Verify 'a' + char preserves single-char primary weight monotonicity
  if (table[0x20] === 0 || table[0x30] === 0 || table[0x61] === 0) {
    cachedAsciiPrimaryTable = null
    return null
  }
  cachedAsciiPrimaryTable = table
  return table
}

const isSimplePropKey = (key: string) => !key.includes('.') && !key.includes('[')

const f64Scratch = /*#__PURE__*/ new Float64Array(1)
const u32Scratch = /*#__PURE__*/ (() => new Uint32Array(f64Scratch.buffer))()

// Shared 100% stable O(N) 64-bit unsigned LSD Radix Sort over (hi, lo) + indices [0..n-1]
const radixSortU64Indices = (
  loA: Uint32Array,
  hiA: Uint32Array,
  idxA: Uint32Array,
  counts: Uint32Array,
  n: number,
): { idx: Uint32Array; hi: Uint32Array; lo: Uint32Array } => {
  const loB = new Uint32Array(n)
  const hiB = new Uint32Array(n)
  const idxB = new Uint32Array(n)

  let srcLo: Uint32Array = loA
  let dstLo: Uint32Array = loB
  let srcHi: Uint32Array = hiA
  let dstHi: Uint32Array = hiB
  let srcIdx: Uint32Array = idxA
  let dstIdx: Uint32Array = idxB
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
        const bucket = (hi >>> shift) & 0xff
        const pos = offsets[bucket]!
        offsets[bucket] = pos + 1
        dstLo[pos] = srcLo[i]!
        dstHi[pos] = hi
        dstIdx[pos] = srcIdx[i]!
      }
    } else {
      for (let i = 0; i < n; i += 1) {
        const lo = srcLo[i]!
        const bucket = (lo >>> shift) & 0xff
        const pos = offsets[bucket]!
        offsets[bucket] = pos + 1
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

  return { idx: srcIdx, hi: srcHi, lo: srcLo }
}

// 100% stable O(N) Float64 LSD Radix Sort over indices [0..n-1]
const radixSortFiniteNumericIndices = (
  values: Float64Array,
  n: number,
  ascending: boolean,
): Uint32Array => {
  const loA = new Uint32Array(n)
  const hiA = new Uint32Array(n)
  const idxA = new Uint32Array(n)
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

  return radixSortU64Indices(loA, hiA, idxA, counts, n).idx
}

// O(N) UCA-exact printable-ASCII string sort: computes common primary prefix,
// packs next 8 primary weights into a 64-bit unsigned key, runs stable LSD radix sort,
// and refines only colliding key runs with Intl.Collator.
const tryRadixSortAsciiStringIndices = (
  strings: unknown[],
  indices: Uint32Array | null,
  count: number,
  collator: Intl.Collator,
  ascending: boolean,
): Uint32Array | null => {
  const primary = getAsciiPrimaryTable(collator)
  if (!primary) return null

  const first = (indices ? strings[indices[0]!] : strings[0]) as string
  let lcp = first.length > 64 ? 64 : first.length
  // Single pass: verify printable ASCII (0x20..0x7E) across entire strings & compute exact LCP
  for (let i = 0; i < count; i += 1) {
    const s = (indices ? strings[indices[i]!] : strings[i]) as string
    const len = s.length
    if (len < lcp) lcp = len
    let j = 0
    for (; j < lcp; j += 1) {
      const c = s.charCodeAt(j)
      if (c < 0x20 || c > 0x7e) return null
      if (c !== first.charCodeAt(j)) {
        lcp = j
        break
      }
    }
    for (; j < len; j += 1) {
      const c = s.charCodeAt(j)
      if (c < 0x20 || c > 0x7e) return null
    }
  }

  const loA = new Uint32Array(count)
  const hiA = new Uint32Array(count)
  const idxA = new Uint32Array(count)
  const counts = new Uint32Array(8 * 256)

  for (let i = 0; i < count; i += 1) {
    const origIdx = indices ? indices[i]! : i
    const s = strings[origIdx] as string
    const rem = s.length - lcp
    const p0 = rem > 0 ? primary[s.charCodeAt(lcp)]! : 0
    const p1 = rem > 1 ? primary[s.charCodeAt(lcp + 1)]! : 0
    const p2 = rem > 2 ? primary[s.charCodeAt(lcp + 2)]! : 0
    const p3 = rem > 3 ? primary[s.charCodeAt(lcp + 3)]! : 0
    const p4 = rem > 4 ? primary[s.charCodeAt(lcp + 4)]! : 0
    const p5 = rem > 5 ? primary[s.charCodeAt(lcp + 5)]! : 0
    const p6 = rem > 6 ? primary[s.charCodeAt(lcp + 6)]! : 0
    const p7 = rem > 7 ? primary[s.charCodeAt(lcp + 7)]! : 0
    let hi = ((p0 << 24) | (p1 << 16) | (p2 << 8) | p3) >>> 0
    let lo = ((p4 << 24) | (p5 << 16) | (p6 << 8) | p7) >>> 0
    if (!ascending) {
      hi = (~hi) >>> 0
      lo = (~lo) >>> 0
    }
    hiA[i] = hi
    loA[i] = lo
    idxA[i] = origIdx
    counts[lo & 0xff]! += 1
    counts[256 + ((lo >>> 8) & 0xff)]! += 1
    counts[512 + ((lo >>> 16) & 0xff)]! += 1
    counts[768 + (lo >>> 24)]! += 1
    counts[1024 + (hi & 0xff)]! += 1
    counts[1280 + ((hi >>> 8) & 0xff)]! += 1
    counts[1536 + ((hi >>> 16) & 0xff)]! += 1
    counts[1792 + (hi >>> 24)]! += 1
  }

  const { idx, hi, lo } = radixSortU64Indices(loA, hiA, idxA, counts, count)
  const dir = ascending ? 1 : -1

  // Refine only equal-key collision runs (typically 0..1% of rows) with exact Intl.Collator
  let i = 0
  while (i < count) {
    let end = i + 1
    const h0 = hi[i]!
    const l0 = lo[i]!
    while (end < count && hi[end] === h0 && lo[end] === l0) {
      end += 1
    }
    const runLen = end - i
    if (runLen > 1) {
      if (runLen === 2) {
        const ia = idx[i]!
        const ib = idx[i + 1]!
        const sa = strings[ia] as string
        const sb = strings[ib] as string
        if (sa !== sb && collator.compare(sa, sb) * dir > 0) {
          idx[i] = ib
          idx[i + 1] = ia
        }
      } else {
        const sub = new Array<number>(runLen)
        for (let k = 0; k < runLen; k += 1) sub[k] = idx[i + k]!
        sub.sort((a, b) => {
          const sa = strings[a] as string
          const sb = strings[b] as string
          return sa === sb ? 0 : collator.compare(sa, sb) * dir
        })
        for (let k = 0; k < runLen; k += 1) idx[i + k] = sub[k]!
      }
    }
    i = end
  }

  return idx
}

// Vue tracks an iterated array as a whole. An array index preserves a ref
// row's identity, while iteration can return a proxy around that ref.
const iteratedRow = (item: Record<string, any>, index: number, rows: Record<string, any>[]) =>
  isRef(item) ? rows[index]! : item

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
    readonly rawValues: readonly unknown[]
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
    // The empty check already tracked length. Read the current length without
    // tracking it again for every row. Keep element lookups on the proxy.
    const rawValues = toRaw(vals)
    compiled.push({
      col,
      values: vals,
      rawValues,
      valueSet: !col.filterMethod && rawValues.length > 3 ? new Set(vals) : null,
      singleValue: vals[0],
      propKey,
      simpleProp: isSimplePropKey(propKey),
    })
  }
  if (compiled.length === 0) return data

  const filterCount = compiled.length
  const out: Record<string, any>[] = []
  const reactiveRows = isReactive(data)
  let index = 0
  for (const item of data) {
    const row = reactiveRows ? iteratedRow(item, index, data) : item
    index += 1
    let matchesAll = true
    for (let f = 0; f < filterCount; f += 1) {
      const entry = compiled[f]!
      if (entry.col.filterMethod) {
        let matched = false
        for (let v = 0; v < entry.rawValues.length; v += 1) {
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
        } else if (entry.rawValues.length === 1) {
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
  rows: Record<string, any>[],
  sortKey: string,
  sortOrder: FsusSortOrder,
): Record<string, any>[] => {
  if (!sortKey || !sortOrder) return rows
  const n = rows.length
  if (n <= 1) return [...rows]
  // Key extraction and the final permutation both read these rows.
  const data = isReactive(rows) ? rows.map(iteratedRow) : rows

  const ascending = sortOrder === 'asc'
  const dir = ascending ? 1 : -1
  const simple = isSimplePropKey(sortKey)

  // Single-pass Schwartzian extraction + type classification
  const rawValues = new Array<unknown>(n)
  let allFiniteNumbersOrNullish = true
  let allStringsOrNullish = true
  let finiteCount = 0
  let stringCount = 0
  let nullCount = 0
  let undefCount = 0

  for (let i = 0; i < n; i += 1) {
    const row = data[i]!
    const val = simple ? row[sortKey] : getByPath(row, sortKey)
    rawValues[i] = val
    const t = typeof val
    if (t === 'number') {
      allStringsOrNullish = false
      if (Number.isFinite(val)) {
        finiteCount += 1
      } else {
        allFiniteNumbersOrNullish = false
      }
    } else if (t === 'string') {
      allFiniteNumbersOrNullish = false
      stringCount += 1
    } else if (val === null) {
      nullCount += 1
    } else if (val === undefined) {
      undefCount += 1
    } else {
      allFiniteNumbersOrNullish = false
      allStringsOrNullish = false
    }
  }

  const nullishCount = nullCount + undefCount
  const uniformNullish = nullCount === 0 || undefCount === 0

  // Fast path 1: finite numeric column (pure or with uniform null/undefined -> O(N) LSD Radix Sort)
  if (allFiniteNumbersOrNullish && uniformNullish && finiteCount > 0) {
    if (nullishCount === 0) {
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
    const out = new Array<Record<string, any>>(n)
    const nums = new Float64Array(finiteCount)
    const origIdx = new Uint32Array(finiteCount)
    let fi = 0
    let ni = finiteCount
    for (let i = 0; i < n; i += 1) {
      const val = rawValues[i]
      if (val === null || val === undefined) {
        out[ni++] = data[i]!
      } else {
        nums[fi] = val as number
        origIdx[fi] = i
        fi += 1
      }
    }
    if (finiteCount >= 256) {
      const sortedIdx = radixSortFiniteNumericIndices(nums, finiteCount, ascending)
      for (let i = 0; i < finiteCount; i += 1) {
        out[i] = data[origIdx[sortedIdx[i]!]!]!
      }
    } else {
      const indices = new Array<number>(finiteCount)
      for (let i = 0; i < finiteCount; i += 1) indices[i] = i
      indices.sort((a, b) => (nums[a]! - nums[b]!) * dir)
      for (let i = 0; i < finiteCount; i += 1) {
        out[i] = data[origIdx[indices[i]!]!]!
      }
    }
    return out
  }

  // Fast path 2: string column (pure or with uniform null/undefined)
  const collator = getDefaultCollator()
  if (allStringsOrNullish && uniformNullish && stringCount > 0) {
    // Low-cardinality O(N + K log K) counting sort: avoids O(N log N) Intl.Collator calls!
    const maxDistinct = Math.min(512, Math.max(32, stringCount >>> 3))
    if (stringCount >= 64) {
      const uniqueMap = new Map<string, number>()
      const uniqueStrings: string[] = []
      const rowBucketIds = new Uint16Array(n)
      let lowCard = true
      for (let i = 0; i < n; i += 1) {
        const val = rawValues[i]
        if (val === null || val === undefined) continue
        const s = val as string
        let id = uniqueMap.get(s)
        if (id === undefined) {
          id = uniqueStrings.length
          if (id >= maxDistinct) {
            lowCard = false
            break
          }
          uniqueMap.set(s, id)
          uniqueStrings.push(s)
        }
        rowBucketIds[i] = id
      }
      if (lowCard) {
        const k = uniqueStrings.length
        const uniqueOrder = new Array<number>(k)
        for (let i = 0; i < k; i += 1) uniqueOrder[i] = i
        uniqueOrder.sort(
          (a, b) => collator.compare(uniqueStrings[a]!, uniqueStrings[b]!) * dir,
        )
        const rankOfId = new Uint16Array(k)
        for (let r = 0; r < k; r += 1) rankOfId[uniqueOrder[r]!] = r

        const counts = new Uint32Array(k)
        for (let i = 0; i < n; i += 1) {
          const val = rawValues[i]
          if (val === null || val === undefined) continue
          counts[rankOfId[rowBucketIds[i]!]!]! += 1
        }
        const offsets = new Uint32Array(k)
        let sum = 0
        for (let r = 0; r < k; r += 1) {
          offsets[r] = sum
          sum += counts[r]!
        }
        const out = new Array<Record<string, any>>(n)
        let ni = stringCount
        for (let i = 0; i < n; i += 1) {
          const val = rawValues[i]
          if (val === null || val === undefined) {
            out[ni++] = data[i]!
          } else {
            const rank = rankOfId[rowBucketIds[i]!]!
            const pos = offsets[rank]!
            offsets[rank] = pos + 1
            out[pos] = data[i]!
          }
        }
        return out
      }
    }

    if (nullishCount === 0) {
      if (n >= 256) {
        const radixIdx = tryRadixSortAsciiStringIndices(
          rawValues,
          null,
          n,
          collator,
          ascending,
        )
        if (radixIdx !== null) {
          const out = new Array<Record<string, any>>(n)
          for (let i = 0; i < n; i += 1) out[i] = data[radixIdx[i]!]!
          return out
        }
      }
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
    const out = new Array<Record<string, any>>(n)
    const strIndicesU32 = stringCount >= 256 ? new Uint32Array(stringCount) : null
    const strIndices = strIndicesU32 ? null : new Array<number>(stringCount)
    let si = 0
    let ni = stringCount
    for (let i = 0; i < n; i += 1) {
      const val = rawValues[i]
      if (val === null || val === undefined) {
        out[ni++] = data[i]!
      } else if (strIndicesU32) {
        strIndicesU32[si++] = i
      } else {
        strIndices![si++] = i
      }
    }
    if (strIndicesU32) {
      const radixIdx = tryRadixSortAsciiStringIndices(
        rawValues,
        strIndicesU32,
        stringCount,
        collator,
        ascending,
      )
      if (radixIdx !== null) {
        for (let i = 0; i < stringCount; i += 1) out[i] = data[radixIdx[i]!]!
        return out
      }
      const fallback = Array.from(strIndicesU32)
      fallback.sort((a, b) => {
        const sa = rawValues[a] as string
        const sb = rawValues[b] as string
        return sa === sb ? 0 : collator.compare(sa, sb) * dir
      })
      for (let i = 0; i < stringCount; i += 1) out[i] = data[fallback[i]!]!
      return out
    }
    strIndices!.sort((a, b) => {
      const sa = rawValues[a] as string
      const sb = rawValues[b] as string
      return sa === sb ? 0 : collator.compare(sa, sb) * dir
    })
    for (let i = 0; i < stringCount; i += 1) out[i] = data[strIndices![i]!]!
    return out
  }

  // General mixed / nullable path (exact original semantics with pre-extracted values + cached collator)
  const stringified = nullishCount > 0 ? null : new Array<string>(n)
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
  if (!isReactive(rows)) {
    for (let i = 0; i < rows.length; i += 1) {
      const kids = rows[i]![childrenKey]
      if (Array.isArray(kids) && kids.length > 0) return true
    }
    return false
  }
  let index = 0
  for (const item of rows) {
    const kids = iteratedRow(item, index, rows)[childrenKey]
    index += 1
    if (Array.isArray(kids) && kids.length > 0) return true
  }
  return false
}

export const flattenTreeRows = (
  rows: Record<string, any>[],
  rowKey: string,
  childrenKey: string,
  treeExpandedKeys: Set<string | number>,
  hasTree = true,
): TableFlatRow[] => {
  if (!hasTree) {
    const len = rows.length
    const out = new Array<TableFlatRow>(len)
    for (let idx = 0; idx < len; idx += 1) {
      const row = rows[idx]!
      out[idx] = {
        row,
        key: row[rowKey] ?? String(idx),
        depth: 0,
        hasChildren: false,
        treeExpanded: false,
      }
    }
    return out
  }
  const out: TableFlatRow[] = []
  const walk = (list: Record<string, any>[], depth: number, prefix: string) => {
    let idx = 0
    for (const row of list) {
      const key = row[rowKey] ?? `${prefix}${idx}`
      const kids = row[childrenKey]
      const hasChildren = Array.isArray(kids) && kids.length > 0
      const treeExpanded = hasChildren && treeExpandedKeys.has(key)
      out.push({ row, key, depth, hasChildren, treeExpanded })
      if (treeExpanded) {
        walk(kids, depth + 1, `${key}-`)
      }
      idx += 1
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
