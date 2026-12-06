export const isClient = typeof window !== 'undefined' && typeof document !== 'undefined'

export const isObject = (val: unknown): val is Record<string, any> =>
  val !== null && typeof val === 'object'

export const isPlainObject = (val: unknown): val is Record<string, unknown> => {
  if (!isObject(val)) return false
  const proto = Object.getPrototypeOf(val)
  return proto === null || proto === Object.prototype
}

export const isFunction = (val: unknown): val is (...args: any[]) => any =>
  typeof val === 'function'

export const isString = (val: unknown): val is string => typeof val === 'string'
export const isNumber = (val: unknown): val is number =>
  typeof val === 'number' && !Number.isNaN(val)
export const isBoolean = (val: unknown): val is boolean => typeof val === 'boolean'
export const isUndefined = (val: unknown): val is undefined => val === undefined
export const isNil = (val: unknown): val is null | undefined => val === null || val === undefined
export const isArray = Array.isArray
export const isPromise = <T = unknown>(val: unknown): val is Promise<T> =>
  isObject(val) && isFunction((val as PromiseLike<T>).then)
export const isElement = (val: unknown): val is Element =>
  typeof Element !== 'undefined' && val instanceof Element

export const hasOwn = (obj: object, key: PropertyKey): boolean =>
  Object.prototype.hasOwnProperty.call(obj, key)

export const clamp = (val: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, val))

export const ensureArray = <T>(val: T | readonly T[] | null | undefined): T[] => {
  if (isNil(val)) return []
  return Array.isArray(val) ? [...val] : [val as T]
}

export const unique = <T>(arr: readonly T[]): T[] => Array.from(new Set(arr))

export const findLastIndex = <T>(
  arr: readonly T[],
  predicate: (item: T, index: number) => boolean,
): number => {
  for (let i = arr.length - 1; i >= 0; i--) {
    if (predicate(arr[i]!, i)) return i
  }
  return -1
}

const PATH_BRACKET_RE = /\[(\d+)\]/g
const DIGITS_ONLY_RE = /^\d+$/
const PATH_SEGMENTS_CACHE = new Map<string, readonly string[]>()
const MAX_PATH_CACHE = 512

const resolvePathSegments = (path: string): readonly string[] => {
  const cached = PATH_SEGMENTS_CACHE.get(path)
  if (cached !== undefined) return cached
  const normalized = path.includes('[')
    ? path.replace(PATH_BRACKET_RE, '.$1')
    : path
  const raw = normalized.split('.')
  const segments: string[] = []
  for (let i = 0; i < raw.length; i += 1) {
    const part = raw[i]!
    if (part.length > 0) segments.push(part)
  }
  if (PATH_SEGMENTS_CACHE.size >= MAX_PATH_CACHE) {
    PATH_SEGMENTS_CACHE.clear()
  }
  PATH_SEGMENTS_CACHE.set(path, segments)
  return segments
}

export const getByPath = <T = unknown>(
  obj: unknown,
  path: string | readonly string[],
  fallback?: T,
): T | undefined => {
  if (!isObject(obj)) return fallback
  if (typeof path === 'string') {
    if (!path.includes('.') && !path.includes('[')) {
      if (path.length === 0) return obj as unknown as T
      const val = (obj as Record<string, unknown>)[path]
      return (val === undefined ? fallback : val) as T | undefined
    }
    const segments = resolvePathSegments(path)
    let cur: any = obj
    for (let i = 0; i < segments.length; i += 1) {
      if (cur == null) return fallback
      cur = cur[segments[i]!]
    }
    return (cur === undefined ? fallback : cur) as T | undefined
  }
  let cur: any = obj
  for (let i = 0; i < path.length; i += 1) {
    if (cur == null) return fallback
    cur = cur[path[i]!]
  }
  return (cur === undefined ? fallback : cur) as T | undefined
}

export const setByPath = (
  obj: Record<string, any>,
  path: string | readonly string[],
  value: unknown,
): void => {
  if (typeof path === 'string' && !path.includes('.') && !path.includes('[')) {
    if (
      path.length === 0 ||
      path === '__proto__' ||
      path === 'constructor' ||
      path === 'prototype'
    ) {
      return
    }
    obj[path] = value
    return
  }
  const segments = typeof path === 'string' ? resolvePathSegments(path) : path
  if (segments.length === 0) return
  let cur: Record<string, any> = obj
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i]!
    if (seg === '__proto__' || seg === 'constructor' || seg === 'prototype') return
    if (!isObject(cur[seg])) {
      cur[seg] = DIGITS_ONLY_RE.test(segments[i + 1]!) ? [] : {}
    }
    cur = cur[seg]
  }
  const last = segments[segments.length - 1]!
  if (last === '__proto__' || last === 'constructor' || last === 'prototype') return
  cur[last] = value
}

export const pick = <T extends Record<string, any>, K extends keyof T>(
  obj: T,
  keys: readonly K[],
): Pick<T, K> => {
  const out = {} as Pick<T, K>
  for (const key of keys) {
    if (key in obj) out[key] = obj[key]
  }
  return out
}

export const omit = <T extends Record<string, any>, K extends keyof T>(
  obj: T,
  keys: readonly K[],
): Omit<T, K> => {
  const excluded = new Set<PropertyKey>(keys)
  const out = {} as Record<string, any>
  for (const key of Object.keys(obj)) {
    if (!excluded.has(key)) out[key] = obj[key]
  }
  return out as Omit<T, K>
}

const unwrapReactiveRaw = (value: unknown): unknown => {
  let cur = value as { __v_raw?: unknown } | null
  while (cur && typeof cur === 'object' && cur.__v_raw !== undefined) {
    cur = cur.__v_raw as { __v_raw?: unknown } | null
  }
  return cur
}

const deepCloneInternal = <T>(
  input: T,
  seen: WeakMap<object, unknown> | null,
): T => {
  if (input === null || typeof input !== 'object') return input
  const value = unwrapReactiveRaw(input) as T
  if (value === null || typeof value !== 'object') return value
  if (seen) {
    const existing = seen.get(value as unknown as object)
    if (existing !== undefined) return existing as T
  }
  if (value instanceof Date) return new Date(value.getTime()) as T
  if (value instanceof RegExp) return new RegExp(value.source, value.flags) as T
  if (Array.isArray(value)) {
    const len = value.length
    const out = new Array(len)
    let map = seen
    if (map) map.set(value as unknown as object, out)
    for (let i = 0; i < len; i += 1) {
      const item = value[i]
      if (item !== null && typeof item === 'object') {
        if (!map) {
          map = new WeakMap<object, unknown>()
          map.set(value as unknown as object, out)
        }
        out[i] = deepCloneInternal(item, map)
      } else {
        out[i] = item
      }
    }
    return out as T
  }
  if (value instanceof Map) {
    const out = new Map()
    const map = seen ?? new WeakMap<object, unknown>()
    map.set(value as unknown as object, out)
    value.forEach((v, k) => {
      out.set(deepCloneInternal(k, map), deepCloneInternal(v, map))
    })
    return out as T
  }
  if (value instanceof Set) {
    const out = new Set()
    const map = seen ?? new WeakMap<object, unknown>()
    map.set(value as unknown as object, out)
    value.forEach((v) => {
      out.add(deepCloneInternal(v, map))
    })
    return out as T
  }
  if (ArrayBuffer.isView(value)) {
    const Ctor = (value as { constructor: new (buf: ArrayBufferLike) => unknown })
      .constructor
    if (value instanceof DataView) {
      return new DataView(
        value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength),
      ) as T
    }
    return new Ctor(
      value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength),
    ) as T
  }
  if (value instanceof ArrayBuffer) {
    return value.slice(0) as T
  }

  const out: Record<string, unknown> = {}
  let map = seen
  if (map) map.set(value as unknown as object, out)
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!
    const item = record[key]
    if (item !== null && typeof item === 'object') {
      if (!map) {
        map = new WeakMap<object, unknown>()
        map.set(value as unknown as object, out)
      }
      out[key] = deepCloneInternal(item, map)
    } else {
      out[key] = item
    }
  }
  return out as T
}

export const deepClone = <T>(value: T): T => {
  if (value === null || typeof value !== 'object') return value
  return deepCloneInternal(value, null)
}

export const deepMerge = <T extends Record<string, any>>(
  target: T,
  ...sources: Array<Record<string, any> | undefined>
): T => {
  const result: Record<string, any> = { ...target }
  for (const source of sources) {
    if (!isPlainObject(source)) continue
    for (const key of Object.keys(source)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
      const next = source[key]
      const prev = result[key]
      result[key] =
        isPlainObject(prev) && isPlainObject(next) ? deepMerge(prev, next) : next
    }
  }
  return result as T
}

export const isEqual = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime()
  if (a instanceof RegExp && b instanceof RegExp)
    return a.source === b.source && a.flags === b.flags
  if (!isObject(a) || !isObject(b)) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      if (!isEqual(a[i], b[i])) return false
    }
    return true
  }
  const objA = a as Record<string, unknown>
  const objB = b as Record<string, unknown>
  const keysA = Object.keys(objA)
  const keysB = Object.keys(objB)
  if (keysA.length !== keysB.length) return false
  for (const key of keysA) {
    if (!hasOwn(objB, key) || !isEqual(objA[key], objB[key])) return false
  }
  return true
}

const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

const HTML_ESCAPE_RE = /[&<>"']/g
const REGEXP_ESCAPE_RE = /[.*+?^${}()|[\]\\]/g
const KEBAB_UPPER_RE = /([a-z0-9])([A-Z])/g
const KEBAB_SEP_RE = /[\s_]+/g
const CAMEL_SEP_RE = /[-_\s]+([a-zA-Z0-9])/g
const NUMERIC_UNIT_RE = /^-?\d+(?:\.\d+)?$/

export const escapeHtml = (input: string): string =>
  input.replace(HTML_ESCAPE_RE, (ch) => HTML_ESCAPE_MAP[ch]!)

export const escapeRegExp = (input: string): string =>
  input.replace(REGEXP_ESCAPE_RE, '\\$&')

export const kebabCase = (str: string): string =>
  str
    .replace(KEBAB_UPPER_RE, '$1-$2')
    .replace(KEBAB_SEP_RE, '-')
    .toLowerCase()

export const camelCase = (str: string): string =>
  str.replace(CAMEL_SEP_RE, (_, ch: string) => ch.toUpperCase())

export const addUnit = (value?: string | number, unit = 'px'): string | undefined => {
  if (isNil(value) || value === '') return undefined
  if (isNumber(value)) return `${value}${unit}`
  const str = String(value)
  if (NUMERIC_UNIT_RE.test(str.trim())) {
    return `${str}${unit}`
  }
  return str
}

export interface DebouncedFn<T extends (...args: any[]) => any> {
  (...args: Parameters<T>): void
  cancel: () => void
  flush: () => void
}

export const debounce = <T extends (...args: any[]) => any>(
  fn: T,
  wait = 150,
): DebouncedFn<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  let lastArgs: Parameters<T> | undefined
  const run = () => {
    if (lastArgs) {
      const args = lastArgs
      lastArgs = undefined
      fn(...args)
    }
  }
  const debounced = ((...args: Parameters<T>) => {
    lastArgs = args
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      run()
    }, wait)
  }) as DebouncedFn<T>
  debounced.cancel = () => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    lastArgs = undefined
  }
  debounced.flush = () => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    run()
  }
  return debounced
}

export interface ThrottledFn<T extends (...args: any[]) => any> {
  (...args: Parameters<T>): void
  cancel: () => void
}

export const throttle = <T extends (...args: any[]) => any>(
  fn: T,
  wait = 100,
): ThrottledFn<T> => {
  let lastTime = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let pendingArgs: Parameters<T> | undefined
  const throttled = ((...args: Parameters<T>) => {
    const now = Date.now()
    const remaining = wait - (now - lastTime)
    if (remaining <= 0) {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      lastTime = now
      fn(...args)
    } else {
      pendingArgs = args
      if (timer === undefined) {
        timer = setTimeout(() => {
          timer = undefined
          lastTime = Date.now()
          if (pendingArgs) {
            const a = pendingArgs
            pendingArgs = undefined
            fn(...a)
          }
        }, remaining)
      }
    }
  }) as ThrottledFn<T>
  throttled.cancel = () => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    pendingArgs = undefined
  }
  return throttled
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(',')

export const getFocusableElements = (container: HTMLElement): HTMLElement[] => {
  const nodes = container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
  const result: HTMLElement[] = []
  for (let i = 0; i < nodes.length; i += 1) {
    const el = nodes[i]!
    if (!el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true') {
      result.push(el)
    }
  }
  return result
}

export const getScrollContainer = (el: HTMLElement | null): HTMLElement | Window => {
  if (!isClient || !el) return window
  let parent = el.parentElement
  while (parent && parent !== document.body && parent !== document.documentElement) {
    const { overflow, overflowY, overflowX } = getComputedStyle(parent)
    if (/(auto|scroll|overlay)/.test(`${overflow}${overflowY}${overflowX}`)) {
      return parent
    }
    parent = parent.parentElement
  }
  return window
}
