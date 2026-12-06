import { inject, provide } from 'vue'

import type { InjectionKey } from 'vue'

export const MARKDOWN_HEAVY_FEATURE_KINDS = Object.freeze([
  'code-highlight',
  'latex',
  'mermaid',
] as const)

export type MarkdownHeavyFeatureKind =
  (typeof MARKDOWN_HEAVY_FEATURE_KINDS)[number]

export type MarkdownHeavyFeatureState =
  | 'active-work'
  | 'static-mounted'
  | 'unmounted'

export const MARKDOWN_HEAVY_FEATURE_CACHE_BUDGET = Object.freeze({
  maxBytes: 4 * 1024 * 1024,
  maxEntries: 128,
  version: 'markdown-heavy-feature-cache@1',
})

export interface MarkdownHeavyFeatureIdentity {
  readonly config: string
  readonly documentEpoch: number | string
  readonly documentKey: string
  readonly featureKind: MarkdownHeavyFeatureKind
  readonly gatewayVersion: string
  readonly locale: string
  readonly nodeId: string
  readonly rendererVersion: string
  readonly revision: number | string
  readonly sourceIdentity: string
  readonly theme: string
}

export interface MarkdownHeavyFeatureLifecycleMetrics {
  readonly aborts: number
  readonly activations: number
  readonly activeNodes: number
  readonly cacheBytes: number
  readonly cacheEntries: number
  readonly evictions: number
  readonly reuses: number
  readonly retainedListeners: number
  readonly retainedObservers: number
  readonly retainedResources: number
  readonly retainedRuntimes: number
  readonly retainedTasks: number
  readonly staleCommits: number
  readonly staticNodes: number
  readonly teardowns: number
  readonly unmountedNodes: number
}

export interface MarkdownHeavyFeatureResources {
  readonly listeners: number
  readonly observers: number
  readonly runtimes: number
  readonly subscribe?: (listener: () => void) => () => void
  readonly tasks: number
}

export interface MarkdownHeavyFeatureActivation<T> {
  readonly commit: (
    value: T,
    signal: AbortSignal,
  ) => HTMLElement | void | Promise<HTMLElement | void>
  readonly element: HTMLElement
  readonly estimateBytes: (value: T) => number
  readonly identity: MarkdownHeavyFeatureIdentity
  readonly render: (signal: AbortSignal) => Promise<T>
  readonly resources?: Partial<MarkdownHeavyFeatureResources>
  readonly signal?: AbortSignal
  readonly teardown?: () => void
}

export interface MarkdownHeavyFeatureLifecycle {
  activate: <T>(input: MarkdownHeavyFeatureActivation<T>) => Promise<boolean>
  dispose: () => void
  metrics: () => MarkdownHeavyFeatureLifecycleMetrics
  mountStatic: (input: {
    readonly element: HTMLElement
    readonly identity: MarkdownHeavyFeatureIdentity
  }) => boolean
  resetDocument: (documentKey: string, documentEpoch: number | string) => void
  unmountRoot: (root: ParentNode) => void
}

export interface MarkdownHeavyFeatureLifecycleOptions {
  readonly maxBytes?: number
  readonly maxEntries?: number
  readonly onMetricsChange?: (
    metrics: MarkdownHeavyFeatureLifecycleMetrics,
  ) => void
}

interface CacheEntry {
  readonly bytes: number
  readonly key: string
  readonly value: unknown
  used: number
}

interface NodeRecord {
  controller: AbortController | null
  documentEpoch: number | string
  documentKey: string
  element: HTMLElement
  identityKey: string
  removeExternalAbort?: () => void
  removeResourceChange?: () => void
  resources: Partial<MarkdownHeavyFeatureResources>
  state: Exclude<MarkdownHeavyFeatureState, 'unmounted'>
  teardown?: () => void
  unitRoot?: HTMLElement | null
}

const identityParts = (identity: MarkdownHeavyFeatureIdentity) => [
  identity.documentKey,
  identity.documentEpoch,
  identity.revision,
  identity.nodeId,
  identity.featureKind,
  identity.sourceIdentity,
  identity.config,
  identity.theme,
  identity.locale,
  identity.rendererVersion,
  identity.gatewayVersion,
]

const isValidIdentityPart = (part: string | number) =>
  (typeof part === 'string' && part.length > 0) ||
  (typeof part === 'number' && Number.isFinite(part))

const validIdentity = (identity: MarkdownHeavyFeatureIdentity) =>
  isValidIdentityPart(identity.documentKey) &&
  isValidIdentityPart(identity.documentEpoch) &&
  isValidIdentityPart(identity.revision) &&
  isValidIdentityPart(identity.nodeId) &&
  isValidIdentityPart(identity.featureKind) &&
  isValidIdentityPart(identity.sourceIdentity) &&
  isValidIdentityPart(identity.config) &&
  isValidIdentityPart(identity.theme) &&
  isValidIdentityPart(identity.locale) &&
  isValidIdentityPart(identity.rendererVersion) &&
  isValidIdentityPart(identity.gatewayVersion)

const cacheKeyOf = (identity: MarkdownHeavyFeatureIdentity) =>
  JSON.stringify(identityParts(identity))

const nodeKeyOf = (identity: MarkdownHeavyFeatureIdentity) =>
  JSON.stringify([
    identity.documentKey,
    identity.documentEpoch,
    identity.nodeId,
    identity.featureKind,
  ])

const normalizeResourceCount = (value: number | undefined) =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : 0

const normalizeResources = (
  resources: Partial<MarkdownHeavyFeatureResources> | undefined,
): MarkdownHeavyFeatureResources => ({
  listeners: normalizeResourceCount(resources?.listeners),
  observers: normalizeResourceCount(resources?.observers),
  runtimes: normalizeResourceCount(resources?.runtimes),
  tasks: normalizeResourceCount(resources?.tasks),
})

const EMPTY_RESOURCES: MarkdownHeavyFeatureResources = Object.freeze({
  listeners: 0,
  observers: 0,
  runtimes: 0,
  tasks: 0,
})

const isDeeplyFrozen = (
  value: unknown,
  seen = new WeakSet<object>(),
): boolean => {
  if (Object(value) !== value) return true
  const object = value as object
  if (seen.has(object)) return true
  if (!Object.isFrozen(object)) return false
  seen.add(object)
  return Reflect.ownKeys(object).every((key) =>
    isDeeplyFrozen((object as Record<PropertyKey, unknown>)[key], seen),
  )
}

export const createMarkdownHeavyFeatureLifecycle = (
  options: MarkdownHeavyFeatureLifecycleOptions = {},
): MarkdownHeavyFeatureLifecycle => {
  const normalizeBudget = (value: number | undefined, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value)
      ? Math.max(0, Math.floor(value))
      : fallback
  const maxBytes = normalizeBudget(
    options.maxBytes,
    MARKDOWN_HEAVY_FEATURE_CACHE_BUDGET.maxBytes,
  )
  const maxEntries = normalizeBudget(
    options.maxEntries,
    MARKDOWN_HEAVY_FEATURE_CACHE_BUDGET.maxEntries,
  )
  const cache = new Map<string, CacheEntry>()
  const nodes = new Map<string, NodeRecord>()
  const activeRecords = new Set<NodeRecord>()
  const unitRootIndex = new WeakMap<HTMLElement, Set<string>>()
  let staticNodesCount = 0

  const resolveUnitRoot = (element: HTMLElement): HTMLElement | null =>
    typeof element.closest === 'function'
      ? element.closest<HTMLElement>('[data-fsus-render-unit-key]')
      : null

  const attachUnitRoot = (nodeKey: string, record: NodeRecord) => {
    const unitRoot = resolveUnitRoot(record.element)
    record.unitRoot = unitRoot
    if (!unitRoot) return
    let bucket = unitRootIndex.get(unitRoot)
    if (!bucket) {
      bucket = new Set<string>()
      unitRootIndex.set(unitRoot, bucket)
    }
    bucket.add(nodeKey)
  }

  const detachUnitRoot = (nodeKey: string, record: NodeRecord) => {
    const unitRoot = record.unitRoot
    if (!unitRoot) return
    record.unitRoot = null
    const bucket = unitRootIndex.get(unitRoot)
    if (bucket) {
      bucket.delete(nodeKey)
      if (bucket.size === 0) unitRootIndex.delete(unitRoot)
    }
  }

  const reindexUnitRoot = (nodeKey: string, record: NodeRecord, nextEl: HTMLElement) => {
    if (record.element === nextEl) return
    detachUnitRoot(nodeKey, record)
    record.element = nextEl
    attachUnitRoot(nodeKey, record)
  }
  let cacheBytes = 0
  let clock = 0
  let aborts = 0
  let activations = 0
  let evictions = 0
  let reuses = 0
  let staleCommits = 0
  let teardowns = 0
  let unmountedNodes = 0
  let disposed = false

  const notifyMetricsChange = () => options.onMetricsChange?.(metrics())

  const removeRecordTracking = (record: NodeRecord) => {
    if (record.state === 'active-work') {
      activeRecords.delete(record)
    } else {
      staticNodesCount = Math.max(0, staticNodesCount - 1)
    }
  }

  const transitionToStatic = (record: NodeRecord) => {
    if (record.state === 'active-work') {
      activeRecords.delete(record)
      record.state = 'static-mounted'
      staticNodesCount += 1
    }
  }

  const releaseActiveResource = (record: NodeRecord) => {
    record.removeResourceChange?.()
    record.removeResourceChange = undefined
    record.resources = EMPTY_RESOURCES
    record.removeExternalAbort?.()
    record.removeExternalAbort = undefined
    const teardown = record.teardown
    record.teardown = undefined
    teardown?.()
  }

  const teardownRecord = (record: NodeRecord) => {
    if (record.controller && !record.controller.signal.aborted) {
      record.controller.abort()
      aborts += 1
    }
    record.controller = null
    releaseActiveResource(record)
    teardowns += 1
  }

  const evict = () => {
    while (cache.size > maxEntries || cacheBytes > maxBytes) {
      const oldest = cache.values().next().value
      if (!oldest) break
      cache.delete(oldest.key)
      cacheBytes -= oldest.bytes
      evictions += 1
    }
  }

  const activate = async <T>(input: MarkdownHeavyFeatureActivation<T>) => {
    if (disposed || !validIdentity(input.identity)) return false
    const resources = input.resources ?? EMPTY_RESOURCES
    if (input.resources && !input.teardown) {
      throw new Error('markdown_heavy_feature_teardown_required')
    }
    const nodeKey = nodeKeyOf(input.identity)
    const identityKey = cacheKeyOf(input.identity)
    const previous = nodes.get(nodeKey)
    if (previous) {
      detachUnitRoot(nodeKey, previous)
      removeRecordTracking(previous)
      teardownRecord(previous)
      nodes.delete(nodeKey)
    }

    const controller = new AbortController()
    const record: NodeRecord = {
      controller,
      documentEpoch: input.identity.documentEpoch,
      documentKey: input.identity.documentKey,
      element: input.element,
      identityKey,
      resources,
      state: 'active-work',
      teardown: input.teardown,
    }
    nodes.set(nodeKey, record)
    attachUnitRoot(nodeKey, record)
    activeRecords.add(record)
    record.removeResourceChange = resources.subscribe?.(notifyMetricsChange)
    notifyMetricsChange()
    const discardIfCurrent = () => {
      if (nodes.get(nodeKey) !== record) return
      detachUnitRoot(nodeKey, record)
      removeRecordTracking(record)
      teardownRecord(record)
      nodes.delete(nodeKey)
      unmountedNodes += 1
      notifyMetricsChange()
    }
    const abort = () => discardIfCurrent()
    input.signal?.addEventListener('abort', abort, { once: true })
    if (input.signal) {
      record.removeExternalAbort = () =>
        input.signal?.removeEventListener('abort', abort)
    }
    if (input.signal?.aborted) {
      discardIfCurrent()
      input.signal.removeEventListener('abort', abort)
      return false
    }

    try {
      const cached = cache.get(identityKey)
      if (cached) {
        cached.used = ++clock
        cache.delete(identityKey)
        cache.set(identityKey, cached)
        const committed = await input.commit(
          cached.value as T,
          controller.signal,
        )
        if (controller.signal.aborted || nodes.get(nodeKey) !== record) {
          discardIfCurrent()
          staleCommits += 1
          return false
        }
        if (committed) reindexUnitRoot(nodeKey, record, committed)
        releaseActiveResource(record)
        record.controller = null
        transitionToStatic(record)
        reuses += 1
        notifyMetricsChange()
        return false
      }

      activations += 1
      const value = await input.render(controller.signal)
      const current = nodes.get(nodeKey)
      if (
        controller.signal.aborted ||
        current !== record ||
        current.identityKey !== identityKey
      ) {
        discardIfCurrent()
        staleCommits += 1
        return false
      }
      if (!isDeeplyFrozen(value)) {
        discardIfCurrent()
        staleCommits += 1
        return false
      }
      const committed = await input.commit(value, controller.signal)
      if (controller.signal.aborted || nodes.get(nodeKey) !== record) {
        discardIfCurrent()
        staleCommits += 1
        return false
      }
      if (committed) reindexUnitRoot(nodeKey, current, committed)
      releaseActiveResource(current)
      current.controller = null
      transitionToStatic(current)
      const estimate = input.estimateBytes(value)
      const bytes =
        Number.isFinite(estimate) && estimate >= 0
          ? Math.floor(estimate)
          : maxBytes + 1
      if (bytes <= maxBytes) {
        const old = cache.get(identityKey)
        if (old) cacheBytes -= old.bytes
        cache.set(identityKey, {
          bytes,
          key: identityKey,
          used: ++clock,
          value,
        })
        cacheBytes += bytes
        evict()
      }
      notifyMetricsChange()
      return true
    } catch (error) {
      if (controller.signal.aborted) {
        discardIfCurrent()
        staleCommits += 1
        return false
      }
      discardIfCurrent()
      throw error
    } finally {
      record.removeExternalAbort?.()
      record.removeExternalAbort = undefined
      if (record.controller === controller) record.controller = null
    }
  }

  const unmountRoot = (root: ParentNode) => {
    if (nodes.size === 0) return
    const rootNode = root as Node
    if (
      typeof HTMLElement !== 'undefined' &&
      rootNode instanceof HTMLElement &&
      rootNode.hasAttribute('data-fsus-render-unit-key')
    ) {
      const bucket = unitRootIndex.get(rootNode)
      if (!bucket || bucket.size === 0) return
      let changed = false
      for (const key of Array.from(bucket)) {
        const record = nodes.get(key)
        if (!record) continue
        detachUnitRoot(key, record)
        removeRecordTracking(record)
        teardownRecord(record)
        nodes.delete(key)
        unmountedNodes += 1
        changed = true
      }
      if (changed) notifyMetricsChange()
      return
    }
    let changed = false
    for (const [key, record] of nodes) {
      if (rootNode === record.element || rootNode.contains(record.element)) {
        detachUnitRoot(key, record)
        removeRecordTracking(record)
        teardownRecord(record)
        nodes.delete(key)
        unmountedNodes += 1
        changed = true
      }
    }
    if (changed) notifyMetricsChange()
  }

  const mountStatic: MarkdownHeavyFeatureLifecycle['mountStatic'] = (input) => {
    if (disposed || !validIdentity(input.identity)) return false
    const nodeKey = nodeKeyOf(input.identity)
    const previous = nodes.get(nodeKey)
    if (previous) {
      detachUnitRoot(nodeKey, previous)
      removeRecordTracking(previous)
      teardownRecord(previous)
    }
    const record: NodeRecord = {
      controller: null,
      documentEpoch: input.identity.documentEpoch,
      documentKey: input.identity.documentKey,
      element: input.element,
      identityKey: cacheKeyOf(input.identity),
      resources: EMPTY_RESOURCES,
      state: 'static-mounted',
    }
    nodes.set(nodeKey, record)
    attachUnitRoot(nodeKey, record)
    staticNodesCount += 1
    notifyMetricsChange()
    return true
  }

  const resetDocument = (
    documentKey: string,
    documentEpoch: number | string,
  ) => {
    if (nodes.size === 0) return
    let changed = false
    for (const [key, record] of nodes) {
      if (
        record.documentKey !== documentKey ||
        record.documentEpoch !== documentEpoch
      ) {
        detachUnitRoot(key, record)
        removeRecordTracking(record)
        teardownRecord(record)
        nodes.delete(key)
        unmountedNodes += 1
        changed = true
      }
    }
    if (changed) notifyMetricsChange()
  }

  function metrics(): MarkdownHeavyFeatureLifecycleMetrics {
    let retainedListeners = 0
    let retainedObservers = 0
    let retainedRuntimes = 0
    let retainedTasks = 0
    for (const record of activeRecords) {
      const resources = normalizeResources(record.resources)
      retainedListeners +=
        resources.listeners + (record.removeExternalAbort ? 1 : 0)
      retainedObservers += resources.observers
      retainedRuntimes += resources.runtimes
      retainedTasks += resources.tasks
    }
    return Object.freeze({
      aborts,
      activations,
      activeNodes: activeRecords.size,
      cacheBytes,
      cacheEntries: cache.size,
      evictions,
      reuses,
      retainedListeners,
      retainedObservers,
      retainedResources:
        retainedListeners +
        retainedObservers +
        retainedRuntimes +
        retainedTasks,
      retainedRuntimes,
      retainedTasks,
      staleCommits,
      staticNodes: staticNodesCount,
      teardowns,
      unmountedNodes,
    })
  }

  const dispose = () => {
    disposed = true
    for (const record of nodes.values()) teardownRecord(record)
    nodes.clear()
    activeRecords.clear()
    staticNodesCount = 0
    cache.clear()
    cacheBytes = 0
    notifyMetricsChange()
  }

  return Object.freeze({
    activate,
    dispose,
    metrics,
    mountStatic,
    resetDocument,
    unmountRoot,
  })
}

export interface MarkdownHeavyFeatureDocumentContext {
  readonly documentEpoch: () => number | string
  readonly documentKey: () => string
  readonly revision: () => number | string
}

export const MARKDOWN_HEAVY_FEATURE_DOCUMENT_CONTEXT: InjectionKey<MarkdownHeavyFeatureDocumentContext> =
  Symbol.for('fsus-markdown-heavy-feature-document-context')

export const provideMarkdownHeavyFeatureDocumentContext = (
  context: MarkdownHeavyFeatureDocumentContext,
) => provide(MARKDOWN_HEAVY_FEATURE_DOCUMENT_CONTEXT, context)

export const useMarkdownHeavyFeatureDocumentContext = () =>
  inject(MARKDOWN_HEAVY_FEATURE_DOCUMENT_CONTEXT, null)
