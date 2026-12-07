import { computed, onBeforeUnmount, onMounted, ref, shallowRef, unref } from 'vue'
import type { MaybeRef } from 'vue'
import {
  createFsusRafRefreshSampler,
  normalizeHardwareMode,
  positive,
  readRenderPipelineNow,
  resolveFsusRenderPipelineConfig,
} from './config'
import type {
  FsusRenderCapabilityProfile,
  FsusRenderComputeProfile,
  FsusRenderHardwareProfile,
  FsusRenderMemoryProfile,
  FsusRenderMotionMode,
  FsusRenderPipelineConfig,
  FsusRenderPipelineDomAttrs,
  FsusRenderPipelineUnitAttrsOptions,
  FsusRenderRefreshProfile,
  FsusResolvedRenderPipelineConfig,
} from './types'

export const canCreateWorker = () =>
  typeof Worker !== 'undefined' && typeof URL !== 'undefined'

const cssSupportsCache = new Map<string, boolean>()
let cachedCssSupportsFn: ((property: string, value: string) => boolean) | undefined

const supportsCssProperty = (property: string, value: string) => {
  if (typeof CSS === 'undefined' || typeof CSS.supports !== 'function') {
    return false
  }
  if (cachedCssSupportsFn !== CSS.supports) {
    cachedCssSupportsFn = CSS.supports
    cssSupportsCache.clear()
  }
  const key = `${property}:${value}`
  let result = cssSupportsCache.get(key)
  if (result === undefined) {
    result = CSS.supports(property, value)
    cssSupportsCache.set(key, result)
  }
  return result
}

const DEFAULT_60HZ_REFRESH_PROFILE: FsusRenderRefreshProfile = {
  framePeriodMs: 16.67,
  hz: 60,
  mainThreadBudgetMs: 7.5,
  rafDriftMs: 0,
  sampleCount: 12,
}

const supportsCompositorTransforms = () =>
  typeof CSS === 'undefined'
    ? true
    : supportsCssProperty('transform', 'translate3d(0, 0, 0)')

const supportsContentVisibility = () =>
  supportsCssProperty('content-visibility', 'auto')

const isReducedMotionPreferred = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches

let renderPipelineLowPower = false
let calibratedMainOpsPerMs: number | null = null

export const isRenderPipelineLowPower = () => renderPipelineLowPower

export const calibrateFsusMainThreadThroughput = () => {
  if (calibratedMainOpsPerMs !== null) return calibratedMainOpsPerMs
  const operations = 50_000
  const startedAt = readRenderPipelineNow()
  let checksum = 0
  for (let index = 0; index < operations; index++) {
    checksum = (checksum * 33 + index) >>> 0
  }
  const elapsedMs = Math.max(0.1, readRenderPipelineNow() - startedAt)
  calibratedMainOpsPerMs = Math.round((operations + (checksum & 1)) / elapsedMs)
  return calibratedMainOpsPerMs
}

const resolveAutoHardwareProfile = (): FsusRenderHardwareProfile => {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return 'cpu-threaded'
  }

  if (!supportsCompositorTransforms()) {
    return 'cpu-threaded'
  }

  const concurrency =
    typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : 0
  if (concurrency > 0 && concurrency <= 2) {
    return 'cpu-threaded'
  }

  return 'gpu-compositor'
}

export const resolveFsusRenderCapabilityProfile = (
  refreshProfile: FsusRenderRefreshProfile = DEFAULT_60HZ_REFRESH_PROFILE,
  overrides: { lowPower?: boolean; mainOpsPerMs?: number } = {},
): FsusRenderCapabilityProfile => {
  const concurrency =
    typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 0 : 0
  const memory =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory
      : undefined
  const mainOpsPerMs =
    overrides.mainOpsPerMs ?? calibrateFsusMainThreadThroughput()
  const computeProfile: FsusRenderComputeProfile =
    mainOpsPerMs < 25_000 ? 'low' : mainOpsPerMs >= 100_000 ? 'high' : 'normal'
  const memoryProfile: FsusRenderMemoryProfile =
    memory !== undefined && memory <= 2
      ? 'low'
      : memory !== undefined && memory >= 8
        ? 'high'
        : 'normal'
  const visibility =
    typeof document !== 'undefined' && document.visibilityState === 'hidden'
      ? 'hidden'
      : 'visible'
  const motionMode: FsusRenderMotionMode = isReducedMotionPreferred()
    ? 'reduced'
    : 'enabled'
  const compositorCapability = supportsCompositorTransforms()
  const contentVisibilityCapability = supportsContentVisibility()
  return {
    compositorCapability,
    computeCalibration: {
      mainOpsPerMs,
      workerConcurrency: Math.max(
        1,
        Math.min(4, Math.floor(concurrency / 2) || 1),
      ),
    },
    computeProfile,
    contentVisibilityCapability,
    lowPower: overrides.lowPower ?? renderPipelineLowPower,
    memoryProfile,
    motionMode,
    refreshProfile,
    version: [
      computeProfile,
      memoryProfile,
      compositorCapability ? 'compositor' : 'no-compositor',
      contentVisibilityCapability ? 'cv' : 'no-cv',
      refreshProfile.hz,
      visibility,
      (overrides.lowPower ?? renderPipelineLowPower) ? 'low-power' : 'power-ok',
    ].join(':'),
    visibility,
  }
}

export const resolveFsusRenderPipelineHardwareProfile = (
  config?: FsusRenderPipelineConfig | FsusResolvedRenderPipelineConfig | null,
): FsusRenderHardwareProfile => {
  const mode = normalizeHardwareMode(config?.acceleration?.mode)
  if (mode === 'gpu') return 'gpu-compositor'
  if (mode === 'cpu') return 'cpu-threaded'
  return resolveAutoHardwareProfile()
}

export const resolveFsusRenderPipelineCompositorEnabled = (
  config: FsusResolvedRenderPipelineConfig,
  _hardwareProfile: FsusRenderHardwareProfile,
) => {
  const mode = config.acceleration.compositor
  if (mode === 'enabled') return true
  if (mode === 'disabled') return false
  if (config.acceleration.mode === 'cpu') return false
  return supportsCompositorTransforms()
}

export const resolveFsusRenderPipelineContentVisibilityEnabled = (
  config: FsusResolvedRenderPipelineConfig,
  _hardwareProfile: FsusRenderHardwareProfile,
) => {
  const mode = config.acceleration.contentVisibility
  if (mode === 'enabled') return supportsContentVisibility()
  if (mode === 'disabled') return false
  return supportsContentVisibility()
}

export const resolveFsusRenderPipelineHardwareAttrs = ({
  compositor,
  contentVisibility,
  layerBudget,
  hardwareProfile,
}: {
  compositor: boolean
  contentVisibility: boolean
  layerBudget?: number
  hardwareProfile: FsusRenderHardwareProfile
}) => ({
  'data-fsus-compositor': compositor ? 'enabled' : 'disabled',
  'data-fsus-content-visibility': contentVisibility ? 'enabled' : 'disabled',
  'data-fsus-render-layer-budget': String(
    Math.max(1, Math.floor(positive(layerBudget, 1))),
  ),
  'data-fsus-render-hardware': hardwareProfile,
})

export const resolveFsusRenderPipelineUnitAttrs = ({
  baseAttrs,
  disableContentVisibilityOnOverflow = false,
  layerBudget,
  renderedCount,
  unitIndex,
}: FsusRenderPipelineUnitAttrsOptions): FsusRenderPipelineDomAttrs => {
  const attrBudget = baseAttrs ? Number(baseAttrs['data-fsus-render-layer-budget']) : Number.NaN
  const normalizedLayerBudget = Math.max(
    1,
    Math.floor(
      positive(layerBudget, Number.isFinite(attrBudget) ? attrBudget : 1),
    ),
  )
  const overRenderedBudget =
    typeof renderedCount === 'number' &&
    Number.isFinite(renderedCount) &&
    renderedCount > normalizedLayerBudget
  const overUnitBudget =
    typeof unitIndex === 'number' &&
    Number.isFinite(unitIndex) &&
    unitIndex >= normalizedLayerBudget

  const budgetStr = String(normalizedLayerBudget)
  if (
    baseAttrs &&
    !overRenderedBudget &&
    !overUnitBudget &&
    baseAttrs['data-fsus-render-layer-budget'] === budgetStr
  ) {
    return baseAttrs
  }

  const attrs: FsusRenderPipelineDomAttrs = { ...(baseAttrs ?? {}) }
  attrs['data-fsus-render-layer-budget'] = budgetStr

  if (overRenderedBudget || overUnitBudget) {
    attrs['data-fsus-compositor'] = 'disabled'
    if (disableContentVisibilityOnOverflow || overRenderedBudget) {
      attrs['data-fsus-content-visibility'] = 'disabled'
    }
  }

  return attrs
}

const sharedRefreshProfile = /*#__PURE__*/ shallowRef(DEFAULT_60HZ_REFRESH_PROFILE)
const sharedVisibilityVersion = /*#__PURE__*/ ref(0)
const sharedLowPower = /*#__PURE__*/ ref(renderPipelineLowPower)
let hardwareMonitorRefCount = 0
let sharedStopSampler: (() => void) | null = null

const startSharedSampler = () => {
  sharedStopSampler?.()
  sharedStopSampler = null
  if (typeof requestAnimationFrame !== 'function') return
  sharedStopSampler = createFsusRafRefreshSampler({
    onSample: (sample) => {
      sharedRefreshProfile.value = sample
    },
  })
}

const onSharedVisibilityChange = () => {
  sharedVisibilityVersion.value += 1
  startSharedSampler()
}

const retainHardwareMonitor = () => {
  hardwareMonitorRefCount += 1
  if (hardwareMonitorRefCount > 1) return
  sharedLowPower.value = renderPipelineLowPower
  startSharedSampler()
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onSharedVisibilityChange)
  }
  if (typeof navigator !== 'undefined') {
    const getBattery = (
      navigator as Navigator & {
        getBattery?: () => Promise<{ charging: boolean; level: number }>
      }
    ).getBattery
    if (typeof getBattery === 'function') {
      void getBattery
        .call(navigator)
        .then((battery) => {
          renderPipelineLowPower = !battery.charging && battery.level <= 0.2
          sharedLowPower.value = renderPipelineLowPower
        })
        .catch(() => undefined)
    }
  }
}

const releaseHardwareMonitor = () => {
  hardwareMonitorRefCount = Math.max(0, hardwareMonitorRefCount - 1)
  if (hardwareMonitorRefCount > 0) return
  sharedStopSampler?.()
  sharedStopSampler = null
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onSharedVisibilityChange)
  }
  sharedRefreshProfile.value = DEFAULT_60HZ_REFRESH_PROFILE
}

export const useFsusRenderPipelineHardwareProfile = (
  config?: MaybeRef<FsusRenderPipelineConfig | null | undefined>,
) => {
  onMounted(retainHardwareMonitor)
  onBeforeUnmount(releaseHardwareMonitor)
  const capabilityProfile = computed(() => {
    const visibilityVersion = sharedVisibilityVersion.value
    return resolveFsusRenderCapabilityProfile(sharedRefreshProfile.value, {
      lowPower: visibilityVersion < 0 ? true : sharedLowPower.value,
    })
  })
  const baseConfig = computed(() => {
    const input = unref(config)
    const resolved = resolveFsusRenderPipelineConfig(input)
    return input?.budget?.dynamicFrameMs === false ||
      (input?.budget?.frameMs !== undefined &&
        input?.budget?.dynamicFrameMs !== true)
      ? resolved
      : {
          ...resolved,
          budget: {
            ...resolved.budget,
            frameMs:
              capabilityProfile.value.visibility === 'hidden' ||
              capabilityProfile.value.lowPower
                ? Math.min(
                    2,
                    capabilityProfile.value.refreshProfile.mainThreadBudgetMs,
                  )
                : capabilityProfile.value.refreshProfile.mainThreadBudgetMs,
          },
        }
  })
  const profile = computed(() =>
    resolveFsusRenderPipelineHardwareProfile(baseConfig.value),
  )
  const resolvedConfig = computed(() =>
    resolveFsusRenderPipelineConfig(baseConfig.value, profile.value),
  )
  const compositor = computed(() =>
    resolveFsusRenderPipelineCompositorEnabled(
      resolvedConfig.value,
      profile.value,
    ),
  )
  const contentVisibility = computed(() =>
    resolveFsusRenderPipelineContentVisibilityEnabled(
      resolvedConfig.value,
      profile.value,
    ),
  )
  const attrs = computed(() =>
    resolveFsusRenderPipelineHardwareAttrs({
      compositor: compositor.value,
      contentVisibility: contentVisibility.value,
      hardwareProfile: profile.value,
      layerBudget: resolvedConfig.value.acceleration.layerBudget,
    }),
  )

  return {
    attrs,
    capabilityProfile,
    compositor,
    config: resolvedConfig,
    contentVisibility,
    profile,
    refreshProfile: sharedRefreshProfile,
  }
}
