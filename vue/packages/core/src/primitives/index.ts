import { onBeforeUnmount, onMounted, ref, shallowRef, unref, watch } from 'vue'
import {
  arrow as floatingArrow,
  autoUpdate,
  computePosition,
  flip,
  offset,
  shift,
  size,
  type Middleware,
  type Placement,
  type Strategy,
} from '@floating-ui/dom'
import { FSUS_KEY } from '../constants'
import { getFocusableElements, isClient } from '../utils'
import type { Directive, MaybeRef, Ref } from 'vue'

export type { Placement as FsusPlacement, Strategy as FsusFloatingStrategy }

export interface UseFloatingOptions {
  placement?: MaybeRef<Placement>
  strategy?: MaybeRef<Strategy>
  offsetPx?: MaybeRef<number>
  open?: MaybeRef<boolean>
  matchWidth?: MaybeRef<boolean>
  arrowEl?: Ref<HTMLElement | null | undefined>
  padding?: number
}

export const useFloating = (
  referenceEl: Ref<HTMLElement | null | undefined>,
  floatingEl: Ref<HTMLElement | null | undefined>,
  options: UseFloatingOptions = {},
) => {
  const x = ref(0)
  const y = ref(0)
  const placement = ref<Placement>(unref(options.placement) ?? 'bottom')
  const strategy = ref<Strategy>(unref(options.strategy) ?? 'fixed')
  const arrowX = ref<number | undefined>()
  const arrowY = ref<number | undefined>()
  const floatingStyle = shallowRef<Record<string, string>>({
    position: strategy.value,
    top: '0px',
    left: '0px',
  })

  let cleanupAutoUpdate: (() => void) | undefined
  let updateRunId = 0
  let cachedMiddleware: Middleware[] | null = null
  let cachedOffsetPx: number | undefined
  let cachedPad = -1
  let cachedMatchWidth: boolean | undefined
  let cachedArrowNode: HTMLElement | null | undefined

  const getMiddleware = (): Middleware[] => {
    const pad = options.padding ?? 8
    const offsetVal = unref(options.offsetPx) ?? 8
    const matchWidthVal = Boolean(unref(options.matchWidth))
    const arrowNode = options.arrowEl?.value
    if (
      cachedMiddleware !== null &&
      cachedOffsetPx === offsetVal &&
      cachedPad === pad &&
      cachedMatchWidth === matchWidthVal &&
      cachedArrowNode === arrowNode
    ) {
      return cachedMiddleware
    }
    const middleware: Middleware[] = [
      offset(offsetVal),
      flip({ padding: pad }),
      shift({ padding: pad }),
    ]
    if (matchWidthVal) {
      middleware.push(
        size({
          apply({ rects, elements }) {
            const nextMinWidth = `${rects.reference.width}px`
            if (elements.floating.style.minWidth !== nextMinWidth) {
              elements.floating.style.minWidth = nextMinWidth
            }
          },
        }),
      )
    }
    if (arrowNode) {
      middleware.push(floatingArrow({ element: arrowNode, padding: 6 }))
    }
    cachedMiddleware = middleware
    cachedOffsetPx = offsetVal
    cachedPad = pad
    cachedMatchWidth = matchWidthVal
    cachedArrowNode = arrowNode
    return middleware
  }

  const update = async () => {
    const refNode = referenceEl.value
    const floatNode = floatingEl.value
    if (!refNode || !floatNode) return
    const runId = ++updateRunId

    const pos = await computePosition(refNode, floatNode, {
      placement: unref(options.placement) ?? 'bottom',
      strategy: unref(options.strategy) ?? 'fixed',
      middleware: getMiddleware(),
    })

    if (runId !== updateRunId) return

    if (x.value !== pos.x) x.value = pos.x
    if (y.value !== pos.y) y.value = pos.y
    if (placement.value !== pos.placement) placement.value = pos.placement
    if (strategy.value !== pos.strategy) strategy.value = pos.strategy
    const nextArrowX = pos.middlewareData.arrow?.x
    const nextArrowY = pos.middlewareData.arrow?.y
    if (arrowX.value !== nextArrowX) arrowX.value = nextArrowX
    if (arrowY.value !== nextArrowY) arrowY.value = nextArrowY

    const nextLeft = `${Math.round(pos.x)}px`
    const nextTop = `${Math.round(pos.y)}px`
    const prevStyle = floatingStyle.value
    if (
      prevStyle.position !== pos.strategy ||
      prevStyle.left !== nextLeft ||
      prevStyle.top !== nextTop
    ) {
      floatingStyle.value = {
        position: pos.strategy,
        left: nextLeft,
        top: nextTop,
      }
    }
  }

  const stop = () => {
    cleanupAutoUpdate?.()
    cleanupAutoUpdate = undefined
  }

  const start = () => {
    stop()
    const refNode = referenceEl.value
    const floatNode = floatingEl.value
    if (!refNode || !floatNode) return
    cleanupAutoUpdate = autoUpdate(refNode, floatNode, update)
  }

  watch(
    [referenceEl, floatingEl, () => unref(options.open), () => unref(options.placement)],
    ([refNode, floatNode, open]) => {
      if (refNode && floatNode && (open === undefined || open)) {
        start()
      } else {
        stop()
      }
    },
    { flush: 'post', immediate: unref(options.open) !== false },
  )

  onBeforeUnmount(stop)

  return {
    x,
    y,
    placement,
    strategy,
    arrowX,
    arrowY,
    floatingStyle,
    update,
  }
}

interface ClickOutsideSubscriber {
  readonly check: (
    event: PointerEvent,
    path: EventTarget[],
    pathSet: Set<EventTarget> | null,
  ) => void
}

const clickOutsideSubscribers = new Set<ClickOutsideSubscriber>()
let clickOutsideListenerAttached = false

const dispatchClickOutside = (event: PointerEvent) => {
  if (clickOutsideSubscribers.size === 0) return
  const path = event.composedPath()
  const pathSet = clickOutsideSubscribers.size > 1 ? new Set(path) : null
  // Set iteration in JS handles deletes safely
  for (const subscriber of clickOutsideSubscribers) {
    subscriber.check(event, path, pathSet)
  }
}

const syncClickOutsideListener = () => {
  if (!isClient) return
  if (clickOutsideSubscribers.size > 0 && !clickOutsideListenerAttached) {
    document.addEventListener('pointerdown', dispatchClickOutside, true)
    clickOutsideListenerAttached = true
  } else if (clickOutsideSubscribers.size === 0 && clickOutsideListenerAttached) {
    document.removeEventListener('pointerdown', dispatchClickOutside, true)
    clickOutsideListenerAttached = false
  }
}

export const useClickOutside = (
  targets: MaybeRef<Array<HTMLElement | null | undefined>>,
  handler: (event: PointerEvent) => void,
  enabled: MaybeRef<boolean> = true,
) => {
  if (!isClient) return
  const subscriber: ClickOutsideSubscriber = {
    check(event, path, pathSet) {
      if (!unref(enabled)) return
      const nodes = unref(targets)
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i]
        if (
          node &&
          (node === event.target || (pathSet ? pathSet.has(node) : path.includes(node)))
        ) {
          return
        }
      }
      handler(event)
    },
  }
  let mounted = false
  let subscribed = false
  const sync = () => {
    const shouldSubscribe = mounted && Boolean(unref(enabled))
    if (shouldSubscribe === subscribed) return
    subscribed = shouldSubscribe
    if (shouldSubscribe) {
      clickOutsideSubscribers.add(subscriber)
    } else {
      clickOutsideSubscribers.delete(subscriber)
    }
    syncClickOutsideListener()
  }
  onMounted(() => {
    mounted = true
    sync()
  })
  watch(() => Boolean(unref(enabled)), sync)
  onBeforeUnmount(() => {
    mounted = false
    if (subscribed) {
      subscribed = false
      clickOutsideSubscribers.delete(subscriber)
      syncClickOutsideListener()
    }
  })
}

interface EscapeStackEntry {
  readonly handler: (event: KeyboardEvent) => void
}

const escapeStack: EscapeStackEntry[] = []
const consumedEscapeEvents = new WeakSet<KeyboardEvent>()
let escapeListenerAttached = false

const dispatchTopEscape = (event: KeyboardEvent) => {
  if (
    event.key !== FSUS_KEY.ESCAPE ||
    event.defaultPrevented ||
    consumedEscapeEvents.has(event) ||
    escapeStack.length === 0
  ) {
    return
  }
  const top = escapeStack[escapeStack.length - 1]
  if (!top) return
  consumedEscapeEvents.add(event)
  top.handler(event)
}

const syncEscapeDocumentListener = () => {
  if (!isClient) return
  if (escapeStack.length > 0 && !escapeListenerAttached) {
    document.addEventListener('keydown', dispatchTopEscape)
    escapeListenerAttached = true
  } else if (escapeStack.length === 0 && escapeListenerAttached) {
    document.removeEventListener('keydown', dispatchTopEscape)
    escapeListenerAttached = false
  }
}

export const useEscapeKeydown = (
  handler: (event: KeyboardEvent) => void,
  enabled: MaybeRef<boolean> = true,
) => {
  if (!isClient) return
  const entry: EscapeStackEntry = { handler }
  let active = false
  const activate = () => {
    if (active) {
      const existing = escapeStack.indexOf(entry)
      if (existing !== -1) escapeStack.splice(existing, 1)
    }
    active = true
    escapeStack.push(entry)
    syncEscapeDocumentListener()
  }
  const deactivate = () => {
    if (!active) return
    active = false
    const idx = escapeStack.indexOf(entry)
    if (idx !== -1) {
      escapeStack.splice(idx, 1)
      syncEscapeDocumentListener()
    }
  }
  watch(
    () => Boolean(unref(enabled)),
    (isEnabled) => {
      if (isEnabled) activate()
      else deactivate()
    },
    { immediate: Boolean(unref(enabled)) },
  )
  onBeforeUnmount(deactivate)
}

let scrollLockCount = 0
let savedBodyOverflow = ''
let savedBodyPaddingRight = ''

export const useScrollLock = (locked: MaybeRef<boolean>) => {
  let active = false
  const lock = () => {
    if (!isClient || active) return
    active = true
    if (scrollLockCount === 0) {
      savedBodyOverflow = document.body.style.overflow
      savedBodyPaddingRight = document.body.style.paddingRight
      const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth
      document.body.style.overflow = 'hidden'
      if (scrollbarWidth > 0) {
        document.body.style.paddingRight = `${scrollbarWidth}px`
      }
    }
    scrollLockCount += 1
  }
  const unlock = () => {
    if (!isClient || !active) return
    active = false
    scrollLockCount = Math.max(0, scrollLockCount - 1)
    if (scrollLockCount === 0) {
      document.body.style.overflow = savedBodyOverflow
      document.body.style.paddingRight = savedBodyPaddingRight
    }
  }
  watch(() => unref(locked), (val) => (val ? lock() : unlock()), {
    immediate: Boolean(unref(locked)),
  })
  onBeforeUnmount(unlock)
  return { lock, unlock }
}

interface FocusTrapEntry {
  readonly container: Ref<HTMLElement | null | undefined>
  readonly onKeydown: (event: KeyboardEvent) => void
}

const focusTrapStack: FocusTrapEntry[] = []
let focusTrapListenerAttached = false

const dispatchTopFocusTrap = (event: KeyboardEvent) => {
  if (event.key !== FSUS_KEY.TAB || focusTrapStack.length === 0) return
  focusTrapStack[focusTrapStack.length - 1]?.onKeydown(event)
}

const syncFocusTrapListener = () => {
  if (!isClient) return
  if (focusTrapStack.length > 0 && !focusTrapListenerAttached) {
    document.addEventListener('keydown', dispatchTopFocusTrap)
    focusTrapListenerAttached = true
  } else if (focusTrapStack.length === 0 && focusTrapListenerAttached) {
    document.removeEventListener('keydown', dispatchTopFocusTrap)
    focusTrapListenerAttached = false
  }
}

export const useFocusTrap = (
  container: Ref<HTMLElement | null | undefined>,
  active: MaybeRef<boolean>,
) => {
  let previousFocused: HTMLElement | null = null

  const onKeydown = (event: KeyboardEvent) => {
    if (!unref(active) || event.key !== FSUS_KEY.TAB || !container.value) return
    const focusables = getFocusableElements(container.value)
    if (focusables.length === 0) {
      event.preventDefault()
      container.value.focus()
      return
    }
    const first = focusables[0]!
    const last = focusables[focusables.length - 1]!
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  const entry: FocusTrapEntry = { container, onKeydown }
  let inStack = false

  const removeFromStack = () => {
    if (!inStack) return
    inStack = false
    const idx = focusTrapStack.indexOf(entry)
    if (idx !== -1) {
      focusTrapStack.splice(idx, 1)
      syncFocusTrapListener()
    }
  }

  watch(
    () => unref(active),
    (isActive) => {
      if (!isClient) return
      if (isActive) {
        previousFocused = document.activeElement as HTMLElement | null
        if (inStack) {
          const idx = focusTrapStack.indexOf(entry)
          if (idx !== -1) focusTrapStack.splice(idx, 1)
        }
        inStack = true
        focusTrapStack.push(entry)
        syncFocusTrapListener()
        queueMicrotask(() => {
          if (focusTrapStack[focusTrapStack.length - 1] !== entry) return
          const el = container.value
          if (!el) return
          const focusables = getFocusableElements(el)
          ;(focusables[0] ?? el).focus({ preventScroll: true })
        })
      } else {
        removeFromStack()
        if (previousFocused?.isConnected) {
          previousFocused.focus?.({ preventScroll: true })
        }
        previousFocused = null
      }
    },
    { immediate: Boolean(unref(active)) },
  )

  onBeforeUnmount(() => {
    if (!isClient) return
    removeFromStack()
  })
}

export const useDelayedToggle = (options: {
  open: () => void
  close: () => void
  showAfter?: MaybeRef<number>
  hideAfter?: MaybeRef<number>
}) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const clear = () => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }
  const onOpen = () => {
    clear()
    const delay = unref(options.showAfter) ?? 0
    if (delay <= 0) options.open()
    else timer = setTimeout(options.open, delay)
  }
  const onClose = () => {
    clear()
    const delay = unref(options.hideAfter) ?? 100
    if (delay <= 0) options.close()
    else timer = setTimeout(options.close, delay)
  }
  onBeforeUnmount(clear)
  return { onOpen, onClose, clear }
}

let sharedResizeObserver: ResizeObserver | null = null
const resizeCallbacks = new WeakMap<Element, Set<(entry: ResizeObserverEntry) => void>>()
let observedResizeElements = 0

const getSharedResizeObserver = (): ResizeObserver | null => {
  if (typeof ResizeObserver === 'undefined') return null
  if (!sharedResizeObserver) {
    sharedResizeObserver = new ResizeObserver((entries) => {
      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i]!
        const set = resizeCallbacks.get(entry.target)
        if (!set) continue
        for (const cb of set) cb(entry)
      }
    })
  }
  return sharedResizeObserver
}

export const useResizeObserver = (
  target: Ref<HTMLElement | null | undefined>,
  callback: (entry: ResizeObserverEntry) => void,
) => {
  let observedEl: HTMLElement | null = null
  const stop = () => {
    if (!observedEl) return
    const set = resizeCallbacks.get(observedEl)
    if (set) {
      set.delete(callback)
      if (set.size === 0) {
        resizeCallbacks.delete(observedEl)
        sharedResizeObserver?.unobserve(observedEl)
        observedResizeElements = Math.max(0, observedResizeElements - 1)
        if (observedResizeElements === 0 && sharedResizeObserver) {
          sharedResizeObserver.disconnect()
          sharedResizeObserver = null
        }
      }
    }
    observedEl = null
  }
  watch(
    target,
    (el) => {
      stop()
      if (!el) return
      const observer = getSharedResizeObserver()
      if (!observer) return
      let set = resizeCallbacks.get(el)
      if (!set) {
        set = new Set()
        resizeCallbacks.set(el, set)
        observer.observe(el)
        observedResizeElements += 1
      }
      set.add(callback)
      observedEl = el
    },
    { immediate: true },
  )
  onBeforeUnmount(stop)
  return { stop }
}

export const useRovingFocus = (
  container: Ref<HTMLElement | null | undefined>,
  selector: string,
  orientation: MaybeRef<'horizontal' | 'vertical' | 'both'> = 'vertical',
) => {
  const onKeydown = (event: KeyboardEvent) => {
    const key = event.key
    const dir = unref(orientation)
    const isNext =
      dir === 'horizontal'
        ? key === FSUS_KEY.ARROW_RIGHT
        : dir === 'vertical'
          ? key === FSUS_KEY.ARROW_DOWN
          : key === FSUS_KEY.ARROW_DOWN || key === FSUS_KEY.ARROW_RIGHT
    const isPrev =
      !isNext &&
      (dir === 'horizontal'
        ? key === FSUS_KEY.ARROW_LEFT
        : dir === 'vertical'
          ? key === FSUS_KEY.ARROW_UP
          : key === FSUS_KEY.ARROW_UP || key === FSUS_KEY.ARROW_LEFT)
    const isHome = !isNext && !isPrev && key === FSUS_KEY.HOME
    const isEnd = !isNext && !isPrev && !isHome && key === FSUS_KEY.END
    // Shortest path: bail out before touching DOM querySelectorAll on unrelated keys!
    if (!isNext && !isPrev && !isHome && !isEnd) return

    const el = container.value
    if (!el) return
    const rawItems = el.querySelectorAll<HTMLElement>(selector)
    const items: HTMLElement[] = []
    for (let i = 0; i < rawItems.length; i += 1) {
      const item = rawItems[i]!
      if (!item.hasAttribute('disabled') && item.getAttribute('aria-disabled') !== 'true') {
        items.push(item)
      }
    }
    if (items.length === 0) return

    let nextIdx: number
    if (isHome) {
      nextIdx = 0
    } else if (isEnd) {
      nextIdx = items.length - 1
    } else {
      const idx = items.indexOf(document.activeElement as HTMLElement)
      nextIdx = isNext
        ? idx < 0
          ? 0
          : (idx + 1) % items.length
        : idx <= 0
          ? items.length - 1
          : idx - 1
    }
    event.preventDefault()
    items[nextIdx]!.focus()
  }
  return { onKeydown }
}

const directiveClickOutsideSubscribers = new WeakMap<
  HTMLElement,
  { subscriber: ClickOutsideSubscriber; handler: (e: PointerEvent) => void }
>()

export const vClickOutside: Directive<HTMLElement, (e: PointerEvent) => void> = {
  mounted(el, binding) {
    const entry = {
      handler: binding.value,
      subscriber: {
        check(event: PointerEvent, path: EventTarget[], pathSet: Set<EventTarget> | null) {
          if (el !== event.target && !(pathSet ? pathSet.has(el) : path.includes(el))) {
            entry.handler?.(event)
          }
        },
      },
    }
    directiveClickOutsideSubscribers.set(el, entry)
    clickOutsideSubscribers.add(entry.subscriber)
    syncClickOutsideListener()
  },
  updated(el, binding) {
    const entry = directiveClickOutsideSubscribers.get(el)
    if (entry) entry.handler = binding.value
  },
  unmounted(el) {
    const entry = directiveClickOutsideSubscribers.get(el)
    if (entry) {
      clickOutsideSubscribers.delete(entry.subscriber)
      directiveClickOutsideSubscribers.delete(el)
      syncClickOutsideListener()
    }
  },
}
