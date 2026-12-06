import type { Directive } from 'vue'
import { cancelMotion, normalizeMotionOptions, runMotion } from './runtime'
import type { MotionDirectiveValue, MotionPresetName } from './types'

export const vFsusMotion: Directive<HTMLElement, MotionDirectiveValue> = {
  mounted(el, binding) {
    const options = normalizeMotionOptions(binding.value)
    if (options.disabled) return
    runMotion(el, options)
  },
  updated(el, binding) {
    if (binding.value === binding.oldValue) return
    const options = normalizeMotionOptions(binding.value)
    if (options.disabled) {
      cancelMotion(el)
      return
    }
    runMotion(el, options)
  },
  beforeUnmount(el) {
    cancelMotion(el)
  },
}

interface ScrollRevealRegistration {
  readonly opts: ReturnType<typeof normalizeMotionOptions>
  readonly once: boolean
  readonly threshold: number
}

interface PooledRevealObserver {
  readonly observer: IntersectionObserver
  readonly targets: WeakMap<Element, ScrollRevealRegistration>
  count: number
}

const pooledRevealObservers = new Map<number, PooledRevealObserver>()
const elementRevealThreshold = new WeakMap<HTMLElement, number>()

const unobserveReveal = (el: HTMLElement) => {
  const threshold = elementRevealThreshold.get(el)
  if (threshold === undefined) return
  elementRevealThreshold.delete(el)
  const pool = pooledRevealObservers.get(threshold)
  if (!pool) return
  pool.observer.unobserve(el)
  pool.targets.delete(el)
  pool.count -= 1
  if (pool.count <= 0) {
    pool.observer.disconnect()
    pooledRevealObservers.delete(threshold)
  }
}

const getPooledRevealObserver = (threshold: number): PooledRevealObserver => {
  let pool = pooledRevealObservers.get(threshold)
  if (!pool) {
    const targets = new WeakMap<Element, ScrollRevealRegistration>()
    const observer = new IntersectionObserver(
      (entries) => {
        for (let i = 0; i < entries.length; i += 1) {
          const entry = entries[i]!
          if (!entry.isIntersecting) continue
          const target = entry.target as HTMLElement
          const reg = targets.get(target)
          if (!reg) continue
          runMotion(target, reg.opts)
          if (reg.once) unobserveReveal(target)
        }
      },
      { threshold },
    )
    pool = { observer, targets, count: 0 }
    pooledRevealObservers.set(threshold, pool)
  }
  return pool
}

export const vFsusScrollReveal: Directive<
  HTMLElement,
  MotionDirectiveValue | { name?: MotionPresetName; threshold?: number; once?: boolean }
> = {
  mounted(el, binding) {
    const raw = binding.value
    const opts = normalizeMotionOptions(raw as MotionDirectiveValue, 'surface-settle')
    if (opts.disabled || typeof IntersectionObserver === 'undefined') {
      if (!opts.disabled) runMotion(el, opts)
      return
    }
    const threshold =
      raw && typeof raw === 'object' && 'threshold' in raw ? (raw.threshold ?? 0.1) : 0.1
    const once = raw && typeof raw === 'object' && 'once' in raw ? raw.once !== false : true
    const pool = getPooledRevealObserver(threshold)
    pool.targets.set(el, { opts, once, threshold })
    pool.count += 1
    elementRevealThreshold.set(el, threshold)
    pool.observer.observe(el)
  },
  beforeUnmount(el) {
    unobserveReveal(el)
    cancelMotion(el)
  },
}
