/**
 * @fsusui/wasm
 *
 * TypeScript 公共 API — 将 WASM 模块封装为 Promise-based 单例。
 * 组件仅需 import 对应函数，剩余部分 Tree-Shake 掉。
 */
import type { FsusErrorDetail, FsusResult } from '@fsusui/core'
import { resolveEpWasmAsset } from './runtime/assets'
import { loadEmscriptenModule } from './runtime/emscripten'

// ── Emscripten 生成的 JS glue 类型（纯 C ABI，零 embind 开销）──────────
interface EpWasmPublicModule {
  version?: () => string
  _ep_wasm_version_ptr?: () => number
  _ep_wasm_version_len?: () => number
}

interface EpWasmInternalModule {
  _malloc(size: number): number
  _free(ptr: number): void
  _ep_wasm_version_ptr?: () => number
  _ep_wasm_version_len?: () => number
  _sort_numbers_buffer(ptr: number, len: number, ascending: number): void
  _sort_number_indices_buffer(
    valuesPtr: number,
    indicesPtr: number,
    len: number,
    ascending: number,
  ): void
  _sort_ascii_indices_buffer(
    labelsPtr: number,
    offsetsPtr: number,
    lengthsPtr: number,
    indicesPtr: number,
    count: number,
    ascending: number,
  ): void
  _estimate_row_heights_buffer(
    textLengthsPtr: number,
    len: number,
    rowWidth: number,
    charWidth: number,
    lineHeight: number,
    padding: number,
    outPtr: number,
  ): void
  _filter_ascii_indices_buffer(
    labelsPtr: number,
    offsetsPtr: number,
    lengthsPtr: number,
    count: number,
    keywordPtr: number,
    keywordLength: number,
    caseSensitive: number,
    outPtr: number,
  ): number
  _filter_ascii_indices_monotonic_buffer?: (
    labelsPtr: number,
    offsetsPtr: number,
    lengthsPtr: number,
    count: number,
    keywordPtr: number,
    keywordLength: number,
    caseSensitive: number,
    outPtr: number,
  ) => number
  _filter_ascii_candidate_indices_buffer(
    labelsPtr: number,
    offsetsPtr: number,
    lengthsPtr: number,
    candidatesPtr: number,
    candidateCount: number,
    keywordPtr: number,
    keywordLength: number,
    caseSensitive: number,
    outPtr: number,
  ): number
  _search_raw_ascii_buffer?: (
    haystackPtr: number,
    hayLen: number,
    needlePtr: number,
    needleLen: number,
    flags: number,
    maxMatches: number,
    outStartsPtr: number,
  ) => number
  HEAPU8: Uint8Array
  HEAP32: Int32Array
  HEAPU32: Uint32Array
  HEAPF64: Float64Array
}

type EpWasmModule = EpWasmPublicModule & Partial<EpWasmInternalModule>
type LoadedEpWasmModule = EpWasmPublicModule & EpWasmInternalModule
export type WasmReadiness = 'idle' | 'loading' | 'ready' | 'error'
export * from './markdown'
export * from './markdown-runtime'

// ── 单例缓存，只验证/加载一次 ────────────────────────────────
let _module: EpWasmModule | null = null
let _internalModule: LoadedEpWasmModule | null = null
let _scratchSession: WasmDataSession | null = null
let _cachedVersion: string | null = null
let _modulePromise: Promise<EpWasmModule> | null = null
let _moduleError: unknown = null
let _readiness: WasmReadiness = 'idle'

function readModuleVersion(module: EpWasmModule): string {
  if (module === _module && _cachedVersion !== null) {
    return _cachedVersion
  }
  let resolved: string
  if (
    typeof module._ep_wasm_version_ptr === 'function' &&
    typeof module._ep_wasm_version_len === 'function' &&
    module.HEAPU8 instanceof Uint8Array
  ) {
    const ptr = module._ep_wasm_version_ptr()
    const len = module._ep_wasm_version_len()
    const heap = module.HEAPU8
    let str = ''
    for (let i = 0; i < len; i++) {
      str += String.fromCharCode(heap[ptr + i]!)
    }
    resolved = str
  } else if (typeof module.version === 'function') {
    resolved = module.version()
  } else {
    resolved = '1.0.0-es2022'
  }
  if (module === _module) {
    _cachedVersion = resolved
  }
  return resolved
}

const createWasmError = (message: string, error?: unknown) => {
  const suffix =
    error instanceof Error
      ? ` ${error.message}`
      : error
        ? ` ${String(error)}`
        : ''
  return new Error(`${message}${suffix}`)
}

const createWasmResultError = (
  message: string,
  cause?: unknown,
): FsusErrorDetail => ({
  category: 'runtime',
  code: 'infra',
  message,
  ...(cause === undefined ? {} : { cause }),
})

const fsusOk = <T>(value: T): FsusResult<T> => ({ ok: true, value })

const fsusErr = <T = never>(error: FsusErrorDetail): FsusResult<T> => ({
  ok: false,
  error,
})

const wasmTryAsync = async <T>(
  fn: () => Promise<T> | T,
  message: string,
): Promise<FsusResult<T>> => {
  try {
    return fsusOk(await fn())
  } catch (error) {
    return fsusErr(
      error instanceof Error
        ? createWasmResultError(error.message || message, error)
        : createWasmResultError(message, error),
    )
  }
}

function validateInternalModule(module: EpWasmModule): LoadedEpWasmModule {
  if (
    typeof module._malloc !== 'function' ||
    typeof module._free !== 'function' ||
    typeof module._sort_numbers_buffer !== 'function' ||
    typeof module._sort_number_indices_buffer !== 'function' ||
    typeof module._sort_ascii_indices_buffer !== 'function' ||
    typeof module._estimate_row_heights_buffer !== 'function' ||
    typeof module._filter_ascii_indices_buffer !== 'function' ||
    typeof module._filter_ascii_candidate_indices_buffer !== 'function' ||
    !(module.HEAPU8 instanceof Uint8Array) ||
    !(module.HEAP32 instanceof Int32Array) ||
    !(module.HEAPU32 instanceof Uint32Array) ||
    !(module.HEAPF64 instanceof Float64Array)
  ) {
    throw new Error(
      '@fsusui/wasm internal buffer helpers are unavailable. Rebuild vue/packages/wasm with `pnpm --filter @fsusui/wasm build:wasm`.',
    )
  }

  return module as LoadedEpWasmModule
}

/**
 * 惰性加载并返回已初始化的 WASM 模块实例。
 * 所有操作函数内部均调用此函数，确保幂等。
 */
async function getModule(): Promise<EpWasmModule> {
  if (_module !== null) {
    return _module
  }
  if (!_modulePromise) {
    _readiness = 'loading'
    _moduleError = null
    _modulePromise = (async () => {
      const asset = resolveEpWasmAsset()
      const module = await loadEmscriptenModule<EpWasmModule>(
        asset.moduleUrl,
        'createEpWasm',
        asset.wasmUrl,
      )
      if (!module) {
        throw createWasmError('@fsusui/wasm factory missing.')
      }
      _module = module
      _internalModule = null
      _scratchSession = null
      _cachedVersion = null
      _readiness = 'ready'
      return _module
    })().catch((error) => {
      _module = null
      _internalModule = null
      _scratchSession = null
      _cachedVersion = null
      _moduleError = error
      _readiness = 'error'
      throw createWasmError('@fsusui/wasm failed to initialize.', error)
    })
  }
  return _modulePromise
}

function getRequiredModule(): EpWasmModule {
  if (_module !== null) {
    return _module
  }

  if (_readiness === 'error') {
    throw createWasmError('@fsusui/wasm is unavailable.', _moduleError)
  }

  throw new Error(
    '@fsusui/wasm is not ready. Call ensureWasmReady() before using sync APIs.',
  )
}

function getInternalModule(module: EpWasmModule): LoadedEpWasmModule {
  if (module === _module && _internalModule !== null) {
    return _internalModule
  }
  const validated = validateInternalModule(module)
  if (module === _module) {
    _internalModule = validated
  }
  return validated
}

function getScratchSession(module: EpWasmModule): WasmDataSession {
  const internal = getInternalModule(module)
  if (_scratchSession === null) {
    _scratchSession = new WasmDataSession(internal)
  }
  return _scratchSession
}

function sortNumbersWithModule(
  module: EpWasmModule,
  data: number[],
  ascending: boolean,
): number[] {
  const len = data.length
  if (len === 0) return []
  if (len === 1) return [data[0]!]

  const session = getScratchSession(module)
  const internal = getInternalModule(module)
  const ptr = session.ensureScratch('scratch-numbers', len * 8)
  const heap = internal.HEAPF64
  const offset = ptr >>> 3
  for (let i = 0; i < len; i++) {
    heap[offset + i] = data[i]!
  }
  internal._sort_numbers_buffer(ptr, len, ascending ? 1 : 0)

  const sortedHeap = internal.HEAPF64
  const out = new Array<number>(len)
  for (let i = 0; i < len; i++) {
    out[i] = sortedHeap[offset + i]!
  }
  return out
}

function estimateRowHeightsFast(
  textLengths: number[],
  rowWidth: number,
  charWidth: number,
  lineHeight: number,
  padding: number,
): number[] {
  const len = textLengths.length
  if (len === 0) return []
  const charsPerLine = Math.max(1, Math.floor(rowWidth / charWidth))
  const out = new Array<number>(len)
  if (charsPerLine <= 0x3fffffff) {
    const cpl = charsPerLine | 0
    const cplM1 = cpl - 1
    for (let i = 0; i < len; i++) {
      const n = textLengths[i]!
      const lines =
        n >= 0 && n <= 0x3fffffff
          ? ((n + cplM1) / cpl) | 0
          : Math.ceil(n / charsPerLine)
      out[i] = lines * lineHeight + padding
    }
    return out
  }
  for (let i = 0; i < len; i++) {
    out[i] = Math.ceil(textLengths[i]! / charsPerLine) * lineHeight + padding
  }
  return out
}

function estimateRowHeightsWithModule(
  _module: EpWasmModule,
  textLengths: number[],
  rowWidth: number,
  charWidth: number,
  lineHeight: number,
  padding: number,
): number[] {
  return estimateRowHeightsFast(
    textLengths,
    rowWidth,
    charWidth,
    lineHeight,
    padding,
  )
}

export interface WasmAsciiFilterIndex {
  bytes: Uint8Array
  offsets: Int32Array
  lengths: Int32Array
}

export function createAsciiFilterIndex(labels: string[]): WasmAsciiFilterIndex {
  const count = labels.length
  const offsets = new Int32Array(count)
  const lengths = new Int32Array(count)
  let totalLength = 0

  for (let i = 0; i < count; i++) {
    const label = labels[i]!
    const labelLen = label.length
    offsets[i] = totalLength
    lengths[i] = labelLen
    totalLength += labelLen
  }

  const bytes = new Uint8Array(totalLength)
  let writePos = 0
  for (let i = 0; i < count; i++) {
    const label = labels[i]!
    const labelLen = label.length
    let orMask = 0
    for (let j = 0; j < labelLen; j++) {
      const code = label.charCodeAt(j)
      orMask |= code
      bytes[writePos++] = code
    }
    if ((orMask & ~0x7f) !== 0) {
      throw new Error(`labels[${i}] contains non-ASCII data.`)
    }
  }

  return {
    bytes,
    offsets,
    lengths,
  }
}

const encodeAsciiKeyword = (keyword: string): Uint8Array => {
  const len = keyword.length
  const bytes = new Uint8Array(len)
  let orMask = 0
  for (let i = 0; i < len; i++) {
    const code = keyword.charCodeAt(i)
    orMask |= code
    bytes[i] = code
  }
  if ((orMask & ~0x7f) !== 0) {
    throw new Error('keyword contains non-ASCII data.')
  }
  return bytes
}

const writeAsciiKeywordToHeap = (
  heap: Uint8Array,
  ptr: number,
  keyword: string,
): number => {
  const len = keyword.length
  let orMask = 0
  for (let i = 0; i < len; i++) {
    const code = keyword.charCodeAt(i)
    orMask |= code
    heap[ptr + i] = code
  }
  if ((orMask & ~0x7f) !== 0) {
    throw new Error('keyword contains non-ASCII data.')
  }
  return len
}

type PersistentBuffer = { capacity: number; ptr: number }

export type WasmDataSessionStats = {
  allocatedBytes: number
  allocationCount: number
  memoryGeneration: number
  reusedAllocationCount: number
}

export type WasmAsciiIndexUpdate = {
  byteStart: number
  labelStart: number
}

/**
 * Worker-lifetime WASM buffers. Pointers remain stable while capacity is
 * sufficient; heap views are always re-read after `_malloc`, because
 * ALLOW_MEMORY_GROWTH replaces the backing ArrayBuffer.
 */
export class WasmDataSession {
  private readonly buffers = new Map<string, PersistentBuffer>()
  private heapBuffer: ArrayBuffer
  private allocationCount = 0
  private memoryGeneration = 0
  private reusedAllocationCount = 0
  private disposed = false
  private asciiCount = 0
  private asciiMonotonic = false

  constructor(private readonly module: LoadedEpWasmModule) {
    this.heapBuffer = module.HEAPU8.buffer as ArrayBuffer
  }

  private assertActive() {
    if (this.disposed) throw new Error('@fsusui/wasm session disposed.')
  }

  private refreshHeapGeneration() {
    const next = this.module.HEAPU8.buffer as ArrayBuffer
    if (next !== this.heapBuffer) {
      this.heapBuffer = next
      this.memoryGeneration += 1
    }
  }

  private ensureBuffer(
    name: string,
    byteLength: number,
    preserveBytes = 0,
  ): number {
    this.assertActive()
    const required = byteLength > 1 ? byteLength : 1
    const current = this.buffers.get(name)
    if (current && current.capacity >= required) {
      this.reusedAllocationCount += 1
      this.refreshHeapGeneration()
      return current.ptr
    }

    let capacity = 64
    while (capacity < required) capacity *= 2
    const ptr = this.module._malloc(capacity)
    this.allocationCount += 1
    if (current) {
      if (preserveBytes > 0) {
        const copyLen = Math.min(preserveBytes, current.capacity)
        this.module.HEAPU8.copyWithin(ptr, current.ptr, current.ptr + copyLen)
      }
      this.module._free(current.ptr)
    }
    this.buffers.set(name, { capacity, ptr })
    this.refreshHeapGeneration()
    return ptr
  }

  /** @internal */
  ensureScratch(name: string, byteLength: number): number {
    return this.ensureBuffer(name, byteLength, 0)
  }

  setNumbers(values: Float64Array, changedStart = 0) {
    const start =
      changedStart <= 0
        ? 0
        : changedStart >= values.length
          ? values.length
          : changedStart
    const ptr = this.ensureBuffer(
      'numbers',
      values.byteLength,
      start * Float64Array.BYTES_PER_ELEMENT,
    )
    const slice = start === 0 ? values : values.subarray(start)
    this.module.HEAPF64.set(slice, (ptr >>> 3) + start)
    return ptr
  }

  setAsciiIndex(index: WasmAsciiFilterIndex, update?: WasmAsciiIndexUpdate) {
    const rawByteStart = update?.byteStart ?? 0
    const byteStart =
      rawByteStart <= 0
        ? 0
        : rawByteStart >= index.bytes.length
          ? index.bytes.length
          : rawByteStart
    const rawLabelStart = update?.labelStart ?? 0
    const labelStart =
      rawLabelStart <= 0
        ? 0
        : rawLabelStart >= index.lengths.length
          ? index.lengths.length
          : rawLabelStart

    const labelsPtr = this.ensureBuffer(
      'labels',
      index.bytes.byteLength,
      byteStart,
    )
    const offsetsPtr = this.ensureBuffer(
      'offsets',
      index.offsets.byteLength,
      labelStart * 4,
    )
    const lengthsPtr = this.ensureBuffer(
      'lengths',
      index.lengths.byteLength,
      labelStart * 4,
    )
    this.module.HEAPU8.set(
      byteStart === 0 ? index.bytes : index.bytes.subarray(byteStart),
      labelsPtr + byteStart,
    )
    this.module.HEAP32.set(
      labelStart === 0 ? index.offsets : index.offsets.subarray(labelStart),
      (offsetsPtr >>> 2) + labelStart,
    )
    this.module.HEAP32.set(
      labelStart === 0 ? index.lengths : index.lengths.subarray(labelStart),
      (lengthsPtr >>> 2) + labelStart,
    )
    const count = index.lengths.length
    this.asciiCount = count
    let monotonic = true
    if (count > 1) {
      const offs = index.offsets
      const lens = index.lengths
      if (offs[0]! < 0 || lens[0]! < 0) {
        monotonic = false
      } else {
        for (let i = 1; i < count; i++) {
          if (offs[i]! < offs[i - 1]! + lens[i - 1]! || lens[i]! < 0) {
            monotonic = false
            break
          }
        }
      }
    }
    this.asciiMonotonic = monotonic
    return { labelsPtr, lengthsPtr, offsetsPtr }
  }

  /**
   * Loads ASCII labels directly into persistent WASM linear memory in one pass,
   * avoiding intermediate JS Uint8Array / Int32Array allocations and extra memcpy.
   * Returns false without throwing if any label contains non-ASCII characters.
   */
  setAsciiLabels(labels: readonly string[]): boolean {
    const count = labels.length
    if (count === 0) {
      this.asciiCount = 0
      this.asciiMonotonic = true
      return true
    }
    let totalLength = 0
    for (let i = 0; i < count; i++) {
      totalLength += labels[i]!.length
    }
    const labelsPtr = this.ensureBuffer('labels', totalLength, 0)
    const offsetsPtr = this.ensureBuffer('offsets', count * 4, 0)
    const lengthsPtr = this.ensureBuffer('lengths', count * 4, 0)

    const heapU8 = this.module.HEAPU8
    const heap32 = this.module.HEAP32
    const offBase = offsetsPtr >>> 2
    const lenBase = lengthsPtr >>> 2
    let writePos = labelsPtr
    let offset = 0
    for (let i = 0; i < count; i++) {
      const label = labels[i]!
      const labelLen = label.length
      heap32[offBase + i] = offset
      heap32[lenBase + i] = labelLen
      offset += labelLen
      let orMask = 0
      for (let j = 0; j < labelLen; j++) {
        const code = label.charCodeAt(j)
        orMask |= code
        heapU8[writePos++] = code
      }
      if ((orMask & ~0x7f) !== 0) {
        this.asciiCount = 0
        this.asciiMonotonic = false
        return false
      }
    }
    this.asciiCount = count
    this.asciiMonotonic = true
    return true
  }

  private loadedAsciiPointers() {
    this.assertActive()
    const labelsPtr = this.buffers.get('labels')?.ptr
    const offsetsPtr = this.buffers.get('offsets')?.ptr
    const lengthsPtr = this.buffers.get('lengths')?.ptr
    if (
      labelsPtr === undefined ||
      offsetsPtr === undefined ||
      lengthsPtr === undefined
    ) {
      throw new Error('@fsusui/wasm ASCII index is not loaded.')
    }
    this.refreshHeapGeneration()
    return { labelsPtr, lengthsPtr, offsetsPtr }
  }

  sortNumberIndices(values: Float64Array, ascending = true, changedStart = 0) {
    const len = values.length
    if (len === 0) return new Uint32Array()
    const valuesPtr = this.setNumbers(values, changedStart)
    const outPtr = this.ensureBuffer('indices-output', len * 4)
    this.module._sort_number_indices_buffer(
      valuesPtr,
      outPtr,
      len,
      ascending ? 1 : 0,
    )
    const outOff = outPtr >>> 2
    return this.module.HEAPU32.slice(outOff, outOff + len)
  }

  sortAsciiIndices(index: WasmAsciiFilterIndex, ascending = true) {
    if (index.lengths.length === 0) return new Uint32Array()
    this.setAsciiIndex(index)
    return this.sortLoadedAsciiIndices(ascending)
  }

  sortLoadedAsciiIndices(ascending = true) {
    const count = this.asciiCount
    if (count === 0) return new Uint32Array()
    const { labelsPtr, offsetsPtr, lengthsPtr } = this.loadedAsciiPointers()
    const outPtr = this.ensureBuffer('indices-output', count * 4)
    this.module._sort_ascii_indices_buffer(
      labelsPtr,
      offsetsPtr,
      lengthsPtr,
      outPtr,
      count,
      ascending ? 1 : 0,
    )
    const outOff = outPtr >>> 2
    return this.module.HEAPU32.slice(outOff, outOff + count)
  }

  filterAsciiIndices(
    index: WasmAsciiFilterIndex,
    keyword: string,
    caseSensitive = false,
    candidates?: Uint32Array,
  ) {
    if (index.lengths.length === 0) return new Uint32Array()
    this.setAsciiIndex(index)
    return this.filterLoadedAsciiIndices(keyword, caseSensitive, candidates)
  }

  filterLoadedAsciiIndices(
    keyword: string,
    caseSensitive = false,
    candidates?: Uint32Array,
  ) {
    const count = this.asciiCount
    if (count === 0) return new Uint32Array()
    const { labelsPtr, offsetsPtr, lengthsPtr } = this.loadedAsciiPointers()
    const kwLen = keyword.length
    const keywordPtr = this.ensureBuffer('keyword', kwLen)
    writeAsciiKeywordToHeap(this.module.HEAPU8, keywordPtr, keyword)
    const outPtr = this.ensureBuffer('indices-output', count * 4)
    let matchedCount: number
    if (candidates) {
      const candidatesPtr = this.ensureBuffer(
        'indices-candidates',
        candidates.byteLength,
      )
      this.module.HEAPU32.set(candidates, candidatesPtr >>> 2)
      matchedCount = this.module._filter_ascii_candidate_indices_buffer(
        labelsPtr,
        offsetsPtr,
        lengthsPtr,
        candidatesPtr,
        candidates.length,
        keywordPtr,
        kwLen,
        caseSensitive ? 1 : 0,
        outPtr,
      )
    } else if (
      this.asciiMonotonic &&
      typeof this.module._filter_ascii_indices_monotonic_buffer === 'function'
    ) {
      matchedCount = this.module._filter_ascii_indices_monotonic_buffer(
        labelsPtr,
        offsetsPtr,
        lengthsPtr,
        count,
        keywordPtr,
        kwLen,
        caseSensitive ? 1 : 0,
        outPtr,
      )
    } else {
      matchedCount = this.module._filter_ascii_indices_buffer(
        labelsPtr,
        offsetsPtr,
        lengthsPtr,
        count,
        keywordPtr,
        kwLen,
        caseSensitive ? 1 : 0,
        outPtr,
      )
    }
    const outOff = outPtr >>> 2
    return this.module.HEAPU32.slice(outOff, outOff + matchedCount)
  }

  stats(): WasmDataSessionStats {
    let allocatedBytes = 0
    for (const buffer of this.buffers.values()) {
      allocatedBytes += buffer.capacity
    }
    return {
      allocatedBytes,
      allocationCount: this.allocationCount,
      memoryGeneration: this.memoryGeneration,
      reusedAllocationCount: this.reusedAllocationCount,
    }
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    for (const buffer of this.buffers.values()) this.module._free(buffer.ptr)
    this.buffers.clear()
  }
}

export async function createWasmDataSession(): Promise<
  FsusResult<WasmDataSession>
> {
  if (_module !== null) {
    return fsusOk(new WasmDataSession(getInternalModule(_module)))
  }
  return await wasmTryAsync(async () => {
    return new WasmDataSession(getInternalModule(await getModule()))
  }, '@fsusui/wasm createWasmDataSession failed.')
}

export function createWasmDataSessionSync(): WasmDataSession {
  return new WasmDataSession(getInternalModule(getRequiredModule()))
}

function filterAsciiIndicesWithModule(
  module: EpWasmModule,
  index: WasmAsciiFilterIndex,
  keyword: string,
  caseSensitive: boolean,
): number[] {
  const count = index.lengths.length
  if (count === 0) return []

  const session = getScratchSession(module)
  const internal = getInternalModule(module)
  const { labelsPtr, offsetsPtr, lengthsPtr } = session.setAsciiIndex(index)
  const kwLen = keyword.length
  const keywordPtr = session.ensureScratch('scratch-keyword', kwLen)
  writeAsciiKeywordToHeap(internal.HEAPU8, keywordPtr, keyword)
  const outPtr = session.ensureScratch('scratch-filter-out', count * 4)

  const matchedCount = internal._filter_ascii_indices_buffer(
    labelsPtr,
    offsetsPtr,
    lengthsPtr,
    count,
    keywordPtr,
    kwLen,
    caseSensitive ? 1 : 0,
    outPtr,
  )
  const heap32 = internal.HEAP32
  const outOff = outPtr >>> 2
  const out = new Array<number>(matchedCount)
  for (let i = 0; i < matchedCount; i++) {
    out[i] = heap32[outOff + i]!
  }
  return out
}

/** 预热：提前触发 WASM 加载，可在 App 启动时调用 */
export function warmupWasm(): void {
  void ensureWasmReady()
}

export async function ensureWasmReady(): Promise<FsusResult<void>> {
  if (_module !== null) return fsusOk(undefined)
  return await wasmTryAsync(async () => {
    await getModule()
  }, '@fsusui/wasm failed to initialize.')
}

export function isWasmReady(): boolean {
  return _readiness === 'ready' && _module !== null
}

export function getWasmReadiness(): WasmReadiness {
  return _readiness
}

// ─────────────────────────────────
// § 1  排序
// ─────────────────────────────────

export async function sortNumbers(
  data: number[],
  ascending = true,
): Promise<FsusResult<number[]>> {
  if (_module !== null) {
    return fsusOk(sortNumbersWithModule(_module, data, ascending))
  }
  return await wasmTryAsync(async () => {
    const m = await getModule()
    return sortNumbersWithModule(m, data, ascending)
  }, '@fsusui/wasm sortNumbers failed.')
}

export function sortNumbersSync(data: number[], ascending = true): number[] {
  return sortNumbersWithModule(getRequiredModule(), data, ascending)
}

export async function sortNumberIndices(
  data: Float64Array,
  ascending = true,
): Promise<FsusResult<Uint32Array>> {
  if (_module !== null) {
    return fsusOk(getScratchSession(_module).sortNumberIndices(data, ascending))
  }
  return await wasmTryAsync(async () => {
    return getScratchSession(await getModule()).sortNumberIndices(
      data,
      ascending,
    )
  }, '@fsusui/wasm sortNumberIndices failed.')
}

export function sortNumberIndicesSync(
  data: Float64Array,
  ascending = true,
): Uint32Array {
  return getScratchSession(getRequiredModule()).sortNumberIndices(
    data,
    ascending,
  )
}

let _strRadixKeys = new Uint32Array(0)
let _strRadixIdxA = new Uint32Array(0)
let _strRadixIdxB = new Uint32Array(0)
const _strRadixCounts = new Uint32Array(256)

function ensureStringRadixScratch(len: number): void {
  if (_strRadixKeys.length < len) {
    let cap = _strRadixKeys.length || 1024
    while (cap < len) cap <<= 1
    _strRadixKeys = new Uint32Array(cap)
    _strRadixIdxA = new Uint32Array(cap)
    _strRadixIdxB = new Uint32Array(cap)
  }
}

function sortStringsRadix(data: string[], ascending: boolean): string[] {
  const len = data.length
  ensureStringRadixScratch(len)
  const keys = _strRadixKeys
  let src = _strRadixIdxA
  let dst = _strRadixIdxB

  // Detect common Latin-1 prefix in O(1) sample + verified during single O(N) pack
  const s0 = data[0]!
  const sMid = data[len >>> 1]!
  const sLast = data[len - 1]!
  let depth = 0
  const maxSample = Math.min(s0.length, sMid.length, sLast.length, 64)
  while (
    depth < maxSample &&
    s0.charCodeAt(depth) === sMid.charCodeAt(depth) &&
    s0.charCodeAt(depth) === sLast.charCodeAt(depth)
  ) {
    depth++
  }
  if (depth > 0) {
    const prefix = s0.slice(0, depth)
    for (let i = 1; i < len; i++) {
      if (!data[i]!.startsWith(prefix)) {
        depth = 0
        break
      }
    }
  }

  let firstKey = 0
  let diffMask = 0
  let allLatin1 = true
  for (let i = 0; i < len; i++) {
    src[i] = i
    const s = data[i]!
    const sLen = s.length
    let k = 0
    if (depth < sLen) {
      const c0 = s.charCodeAt(depth)
      if (c0 >= 255) {
        allLatin1 = false
        break
      }
      k = ((c0 + 1) << 24) >>> 0
      if (depth + 1 < sLen) {
        const c1 = s.charCodeAt(depth + 1)
        if (c1 >= 255) {
          allLatin1 = false
          break
        }
        k = (k | ((c1 + 1) << 16)) >>> 0
        if (depth + 2 < sLen) {
          const c2 = s.charCodeAt(depth + 2)
          if (c2 >= 255) {
            allLatin1 = false
            break
          }
          k = (k | ((c2 + 1) << 8)) >>> 0
          if (depth + 3 < sLen) {
            const c3 = s.charCodeAt(depth + 3)
            if (c3 >= 255) {
              allLatin1 = false
              break
            }
            k = (k | (c3 + 1)) >>> 0
          }
        }
      }
    }
    keys[i] = k
    if (i === 0) {
      firstKey = k
    } else {
      diffMask = (diffMask | (k ^ firstKey)) >>> 0
    }
  }

  if (!allLatin1) {
    const copy = data.slice()
    copy.sort()
    if (!ascending) copy.reverse()
    return copy
  }

  // LSD radix sort over differing byte lanes (keys indexed by original string index idx!)
  for (let shift = 0; shift < 32; shift += 8) {
    if (((diffMask >>> shift) & 0xff) === 0) continue
    _strRadixCounts.fill(0)
    for (let i = 0; i < len; i++) {
      const b = (keys[src[i]!]! >>> shift) & 0xff
      _strRadixCounts[b] = _strRadixCounts[b]! + 1
    }
    let sum = 0
    for (let b = 0; b < 256; b++) {
      const c = _strRadixCounts[b]!
      _strRadixCounts[b] = sum
      sum += c
    }
    for (let i = 0; i < len; i++) {
      const idx = src[i]!
      const b = (keys[idx]! >>> shift) & 0xff
      const pos = _strRadixCounts[b]!
      _strRadixCounts[b] = pos + 1
      dst[pos] = idx
    }
    const tmp = src
    src = dst
    dst = tmp
  }

  // Refine contiguous equal-key buckets (strings sharing the same 4 bytes at depth..depth+3)
  let bStart = 0
  while (bStart < len) {
    const k = keys[src[bStart]!]!
    let bEnd = bStart + 1
    while (bEnd < len && keys[src[bEnd]!]! === k) {
      bEnd++
    }
    const bCount = bEnd - bStart
    if (bCount > 1 && (k & 0xff) !== 0) {
      if (bCount <= 24) {
        for (let i = bStart + 1; i < bEnd; i++) {
          const idx = src[i]!
          const val = data[idx]!
          let j = i - 1
          while (j >= bStart && data[src[j]!]! > val) {
            src[j + 1] = src[j]!
            j--
          }
          src[j + 1] = idx
        }
      } else {
        const subIdx = new Array<number>(bCount)
        for (let i = 0; i < bCount; i++) subIdx[i] = src[bStart + i]!
        subIdx.sort((a, b) => {
          const sa = data[a]!
          const sb = data[b]!
          return sa < sb ? -1 : sa > sb ? 1 : 0
        })
        for (let i = 0; i < bCount; i++) src[bStart + i] = subIdx[i]!
      }
    }
    bStart = bEnd
  }

  const out = new Array<string>(len)
  if (ascending) {
    for (let i = 0; i < len; i++) {
      out[i] = data[src[i]!]!
    }
  } else {
    for (let i = 0; i < len; i++) {
      out[i] = data[src[len - 1 - i]!]!
    }
  }
  return out
}

function sortStringsFast(data: string[], ascending: boolean): string[] {
  const len = data.length
  if (len <= 1) return len === 0 ? [] : [data[0]!]
  if (len >= 256) {
    return sortStringsRadix(data, ascending)
  }
  const copy = data.slice()
  copy.sort()
  if (!ascending) {
    copy.reverse()
  }
  return copy
}

export async function sortStrings(
  data: string[],
  ascending = true,
  locale = 'zh-CN',
): Promise<FsusResult<string[]>> {
  void locale
  if (_module !== null) {
    return fsusOk(sortStringsFast(data, ascending))
  }
  return await wasmTryAsync(async () => {
    await getModule()
    return sortStringsFast(data, ascending)
  }, '@fsusui/wasm sortStrings failed.')
}

export function sortStringsSync(
  data: string[],
  ascending = true,
  locale = 'zh-CN',
): string[] {
  void locale
  getRequiredModule()
  return sortStringsFast(data, ascending)
}

export async function sortAsciiIndices(
  index: WasmAsciiFilterIndex,
  ascending = true,
): Promise<FsusResult<Uint32Array>> {
  if (_module !== null) {
    return fsusOk(getScratchSession(_module).sortAsciiIndices(index, ascending))
  }
  return await wasmTryAsync(async () => {
    return getScratchSession(await getModule()).sortAsciiIndices(
      index,
      ascending,
    )
  }, '@fsusui/wasm sortAsciiIndices failed.')
}

export function sortAsciiIndicesSync(
  index: WasmAsciiFilterIndex,
  ascending = true,
): Uint32Array {
  return getScratchSession(getRequiredModule()).sortAsciiIndices(
    index,
    ascending,
  )
}

// ─────────────────────────────────
// § 2  过滤
// ─────────────────────────────────

function containsAsciiCaseInsensitive(
  haystack: string,
  lowerCodes: Uint8Array,
  firstLower: number,
  firstUpper: number,
): boolean {
  const hLen = haystack.length
  const kLen = lowerCodes.length
  if (hLen < kLen) return false
  const limit = hLen - kLen
  if (kLen === 1) {
    for (let i = 0; i <= limit; i += 1) {
      const c = haystack.charCodeAt(i)
      if (c === firstLower || c === firstUpper) return true
    }
    return false
  }
  const lastIdx = kLen - 1
  const lastLower = lowerCodes[lastIdx]!
  const lastUpper =
    lastLower >= 97 && lastLower <= 122 ? lastLower - 32 : lastLower
  for (let i = 0; i <= limit; i += 1) {
    const c0 = haystack.charCodeAt(i)
    if (c0 !== firstLower && c0 !== firstUpper) continue
    const cl = haystack.charCodeAt(i + lastIdx)
    if (cl !== lastLower && cl !== lastUpper) continue
    let match = true
    for (let j = 1; j < lastIdx; j += 1) {
      let cj = haystack.charCodeAt(i + j)
      if (cj >= 65 && cj <= 90) cj += 32
      if (cj !== lowerCodes[j]!) {
        match = false
        break
      }
    }
    if (match) return true
  }
  return false
}

function filterIndicesFast(
  data: string[],
  keyword: string,
  caseSensitive: boolean,
): number[] {
  const len = data.length
  if (len === 0) return []
  const kLen = keyword.length
  if (kLen === 0) {
    const out = new Array<number>(len)
    for (let i = 0; i < len; i++) out[i] = i
    return out
  }
  const out: number[] = []
  if (caseSensitive) {
    for (let i = 0; i < len; i++) {
      if (data[i]!.includes(keyword)) out.push(i)
    }
    return out
  }
  let asciiKeyword = true
  for (let i = 0; i < kLen; i += 1) {
    if (keyword.charCodeAt(i) > 0x7f) {
      asciiKeyword = false
      break
    }
  }
  if (asciiKeyword) {
    const lowerCodes = new Uint8Array(kLen)
    for (let i = 0; i < kLen; i += 1) {
      let c = keyword.charCodeAt(i)
      if (c >= 65 && c <= 90) c += 32
      lowerCodes[i] = c
    }
    const firstLower = lowerCodes[0]!
    const firstUpper =
      firstLower >= 97 && firstLower <= 122 ? firstLower - 32 : firstLower
    for (let i = 0; i < len; i += 1) {
      if (
        containsAsciiCaseInsensitive(
          data[i]!,
          lowerCodes,
          firstLower,
          firstUpper,
        )
      ) {
        out.push(i)
      }
    }
    return out
  }
  const lower = keyword.toLowerCase()
  for (let i = 0; i < len; i++) {
    if (data[i]!.toLowerCase().includes(lower)) out.push(i)
  }
  return out
}

export async function filterIndices(
  data: string[],
  keyword: string,
  caseSensitive = false,
): Promise<FsusResult<number[]>> {
  if (_module !== null) {
    return fsusOk(filterIndicesFast(data, keyword, caseSensitive))
  }
  return await wasmTryAsync(async () => {
    await getModule()
    return filterIndicesFast(data, keyword, caseSensitive)
  }, '@fsusui/wasm filterIndices failed.')
}

export function filterIndicesSync(
  data: string[],
  keyword: string,
  caseSensitive = false,
): number[] {
  getRequiredModule()
  return filterIndicesFast(data, keyword, caseSensitive)
}

export async function filterAsciiIndices(
  index: WasmAsciiFilterIndex,
  keyword: string,
  caseSensitive = false,
): Promise<FsusResult<number[]>> {
  if (_module !== null) {
    try {
      return fsusOk(
        filterAsciiIndicesWithModule(_module, index, keyword, caseSensitive),
      )
    } catch (error) {
      return fsusErr(
        error instanceof Error
          ? createWasmResultError(
              error.message || '@fsusui/wasm filterAsciiIndices failed.',
              error,
            )
          : createWasmResultError(
              '@fsusui/wasm filterAsciiIndices failed.',
              error,
            ),
      )
    }
  }
  return await wasmTryAsync(async () => {
    const m = await getModule()
    return filterAsciiIndicesWithModule(m, index, keyword, caseSensitive)
  }, '@fsusui/wasm filterAsciiIndices failed.')
}

export function filterAsciiIndicesSync(
  index: WasmAsciiFilterIndex,
  keyword: string,
  caseSensitive = false,
): number[] {
  return filterAsciiIndicesWithModule(
    getRequiredModule(),
    index,
    keyword,
    caseSensitive,
  )
}

// ─────────────────────────────────
// § 3  颜色转换（ColorPicker — 零 FFI 标量直通）
// ─────────────────────────────────

const HEX_UPPER = '0123456789ABCDEF'

const hexDigitVal = (code: number): number => {
  if (code >= 48 && code <= 57) return code - 48
  if (code >= 97 && code <= 102) return code - 87
  if (code >= 65 && code <= 70) return code - 55
  return -1
}

const cppRound = (x: number): number =>
  x < 0 ? -Math.floor(-x + 0.5) : Math.floor(x + 0.5)

const hue2rgbFast = (p: number, q: number, t: number): number => {
  if (t < 0) t += 1
  if (t > 1) t -= 1
  if (t < 1 / 6) return p + (q - p) * 6 * t
  if (t < 1 / 2) return q
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
  return p
}

function hexToHslFast(hex: string): FsusResult<string> {
  if (hex.length !== 7 || hex.charCodeAt(0) !== 35) {
    return fsusOk('')
  }
  let rgb = 0
  for (let i = 1; i < 7; i++) {
    const d = hexDigitVal(hex.charCodeAt(i))
    if (d < 0) {
      return fsusErr(createWasmResultError('invalid hex color'))
    }
    rgb = (rgb << 4) | d
  }
  const r = ((rgb >>> 16) & 0xff) / 255
  const g = ((rgb >>> 8) & 0xff) / 255
  const b = (rgb & 0xff) / 255
  const max = r >= g ? (r >= b ? r : b) : g >= b ? g : b
  const min = r <= g ? (r <= b ? r : b) : g <= b ? g : b
  let h = 0
  let s = 0
  const l = (max + min) * 0.5
  if (max !== min) {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0)
    else if (max === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
    h /= 6
  }
  return fsusOk(
    `hsl(${(h * 360).toFixed(1)},${(s * 100).toFixed(1)}%,${(l * 100).toFixed(1)}%)`,
  )
}

function hslToHexFast(h: number, s: number, l: number): string {
  const hn = h / 360
  const sn = s / 100
  const ln = l / 100
  let r: number
  let g: number
  let b: number
  if (sn === 0) {
    r = g = b = ln
  } else {
    const q = ln < 0.5 ? ln * (1 + sn) : ln + sn - ln * sn
    const p = 2 * ln - q
    r = hue2rgbFast(p, q, hn + 1 / 3)
    g = hue2rgbFast(p, q, hn)
    b = hue2rgbFast(p, q, hn - 1 / 3)
  }
  const ri = cppRound(r * 255) & 0xff
  const gi = cppRound(g * 255) & 0xff
  const bi = cppRound(b * 255) & 0xff
  return `#${HEX_UPPER[ri >>> 4]!}${HEX_UPPER[ri & 0xf]!}${HEX_UPPER[gi >>> 4]!}${HEX_UPPER[gi & 0xf]!}${HEX_UPPER[bi >>> 4]!}${HEX_UPPER[bi & 0xf]!}`
}

/** HEX (#RRGGBB) → CSS hsl(...) 字符串 */
export async function hexToHsl(hex: string): Promise<FsusResult<string>> {
  if (_module !== null) return hexToHslFast(hex)
  const ready = await wasmTryAsync(
    () => getModule(),
    '@fsusui/wasm hexToHsl failed.',
  )
  if ('error' in ready) return fsusErr(ready.error)
  return hexToHslFast(hex)
}

/** HSL 分量 → HEX (#RRGGBB) */
export async function hslToHex(
  h: number,
  s: number,
  l: number,
): Promise<FsusResult<string>> {
  if (_module !== null) return fsusOk(hslToHexFast(h, s, l))
  return await wasmTryAsync(async () => {
    await getModule()
    return hslToHexFast(h, s, l)
  }, '@fsusui/wasm hslToHex failed.')
}

// ─────────────────────────────────
// § 4  数字精度（InputNumber）
// ─────────────────────────────────

function roundToPrecisionFast(value: number, precision: number): number {
  const factor = Math.pow(10, precision)
  return cppRound(value * factor) / factor
}

/** 将 value 舍入到 precision 位小数 */
export async function roundToPrecision(
  value: number,
  precision: number,
): Promise<FsusResult<number>> {
  if (_module !== null) return fsusOk(roundToPrecisionFast(value, precision))
  return await wasmTryAsync(async () => {
    await getModule()
    return roundToPrecisionFast(value, precision)
  }, '@fsusui/wasm roundToPrecision failed.')
}

/** 钳位并舍入 */
export async function clampAndRound(
  value: number,
  min: number,
  max: number,
  precision: number,
): Promise<FsusResult<number>> {
  const clamped = value < min ? min : value > max ? max : value
  if (_module !== null) return fsusOk(roundToPrecisionFast(clamped, precision))
  return await wasmTryAsync(async () => {
    await getModule()
    return roundToPrecisionFast(clamped, precision)
  }, '@fsusui/wasm clampAndRound failed.')
}

// ─────────────────────────────────
// § 5  VirtualList 行高估算
// ─────────────────────────────────

export async function estimateRowHeights(
  textLengths: number[],
  rowWidth: number,
  charWidth = 14,
  lineHeight = 22,
  padding = 16,
): Promise<FsusResult<number[]>> {
  if (_module !== null) {
    return fsusOk(
      estimateRowHeightsWithModule(
        _module,
        textLengths,
        rowWidth,
        charWidth,
        lineHeight,
        padding,
      ),
    )
  }
  return await wasmTryAsync(async () => {
    const m = await getModule()
    return estimateRowHeightsWithModule(
      m,
      textLengths,
      rowWidth,
      charWidth,
      lineHeight,
      padding,
    )
  }, '@fsusui/wasm estimateRowHeights failed.')
}

// ─────────────────────────────────
// § 6  版本
// ─────────────────────────────────
export async function wasmVersion(): Promise<FsusResult<string>> {
  if (_module !== null) return fsusOk(readModuleVersion(_module))
  return await wasmTryAsync(async () => {
    const m = await getModule()
    return readModuleVersion(m)
  }, '@fsusui/wasm wasmVersion failed.')
}

void encodeAsciiKeyword
