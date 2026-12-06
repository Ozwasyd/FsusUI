import {
  computed,
  effectScope,
  inject,
  provide,
  ref,
  shallowRef,
  toValue,
  unref,
  useId as vueUseId,
} from 'vue'
import { zhCN, formatLocaleText, type FsusLocale } from '../locale'
import { getByPath } from '../utils'
import type {
  App,
  ComputedRef,
  InjectionKey,
  MaybeRef,
  MaybeRefOrGetter,
} from 'vue'
import type { FsusSize } from '../constants'
import type { ThemeMode } from '../theme/theme-mode'

export interface FsusMotionConfig {
  mode?: 'enabled' | 'reduced' | 'disabled'
  preset?: 'standard' | 'smooth' | 'expressive'
  budget?: {
    maxStaggerItems?: number
    maxAnimatedNodesPerViewport?: number
  }
}

export interface FsusConfigContext {
  locale?: FsusLocale
  size?: FsusSize
  zIndex?: number
  themeMode?: ThemeMode
  motion?: FsusMotionConfig
}

export const FSUS_CONFIG_KEY: InjectionKey<ComputedRef<FsusConfigContext>> =
  Symbol.for('fsus-config')

const globalConfig = /*#__PURE__*/ shallowRef<FsusConfigContext>({})
const fallbackGlobalConfig = /*#__PURE__*/ computed<FsusConfigContext>(
  () => globalConfig.value,
)
const localeLookupCache = /*#__PURE__*/ new WeakMap<
  FsusLocale,
  Map<string, string>
>()
const sharedLocaleScopeCache = /*#__PURE__*/ new WeakMap<
  ComputedRef<FsusConfigContext>,
  {
    readonly locale: ComputedRef<FsusLocale>
    readonly t: (
      path: string,
      params?: Record<string, string | number>,
    ) => string
  }
>()

const compactConfig = (config: FsusConfigContext): FsusConfigContext => {
  const next: FsusConfigContext = {}
  if (config.locale !== undefined) next.locale = config.locale
  if (config.size !== undefined) next.size = config.size
  if (config.zIndex !== undefined) next.zIndex = config.zIndex
  if (config.themeMode !== undefined) next.themeMode = config.themeMode
  if (config.motion !== undefined) next.motion = config.motion
  return next
}

/**
 * Explicit module-level fallback configuration used only by components outside
 * an app installed with `createFsusUI()` or an ancestor `FsusConfigProvider`.
 * Plugin installations create an app-owned scope via `installFsusConfig()` and
 * never mutate this fallback.
 */
export const setFsusGlobalConfig = (config: FsusConfigContext): void => {
  globalConfig.value = compactConfig({ ...globalConfig.value, ...config })
}

export const getFsusGlobalConfig = (): FsusConfigContext => globalConfig.value

/**
 * Installs an application-owned FsusUI configuration scope onto a Vue `App`
 * instance via `app.provide(FSUS_CONFIG_KEY, ...)`.
 */
export const installFsusConfig = (
  app: App,
  config: FsusConfigContext = {},
): ComputedRef<FsusConfigContext> => {
  const appState = shallowRef<FsusConfigContext>(compactConfig(config))
  const appConfig = computed<FsusConfigContext>(() => appState.value)
  app.provide(FSUS_CONFIG_KEY, appConfig)
  return appConfig
}

export const provideFsusConfig = (
  config: MaybeRef<FsusConfigContext>,
): ComputedRef<FsusConfigContext> => {
  const parent = inject(FSUS_CONFIG_KEY, undefined)
  const merged = computed<FsusConfigContext>(() => ({
    ...(parent ? parent.value : globalConfig.value),
    ...unref(config),
  }))
  provide(FSUS_CONFIG_KEY, merged)
  return merged
}

export const useFsusConfig = (): ComputedRef<FsusConfigContext> =>
  inject(FSUS_CONFIG_KEY, fallbackGlobalConfig)

export const useFsusSize = (
  explicit?: MaybeRefOrGetter<FsusSize | undefined>,
  fallback?: MaybeRefOrGetter<FsusSize | undefined>,
): ComputedRef<FsusSize> => {
  const config = useFsusConfig()
  return computed<FsusSize>(
    () => toValue(explicit) ?? toValue(fallback) ?? config.value.size ?? 'md',
  )
}

const translateFromLocale = (
  currentLocale: FsusLocale,
  path: string,
  params?: Record<string, string | number>,
): string => {
  let cache = localeLookupCache.get(currentLocale)
  if (!cache) {
    cache = new Map()
    localeLookupCache.set(currentLocale, cache)
  }
  let resolved = cache.get(path)
  if (resolved === undefined) {
    const raw = getByPath<string>(currentLocale, path)
    resolved = raw === undefined ? path : String(raw)
    cache.set(path, resolved)
  }
  return params ? formatLocaleText(resolved, params) : resolved
}

export const useFsusLocale = (
  override?: MaybeRefOrGetter<FsusLocale | undefined>,
) => {
  const config = useFsusConfig()
  if (override === undefined) {
    const cached = sharedLocaleScopeCache.get(config)
    if (cached) return cached
    const detached = effectScope(true)
    const locale = detached.run(() =>
      computed<FsusLocale>(() => config.value.locale ?? zhCN),
    )!
    const t = (path: string, params?: Record<string, string | number>): string =>
      translateFromLocale(locale.value, path, params)
    const scope = { locale, t }
    sharedLocaleScopeCache.set(config, scope)
    return scope
  }
  const locale = computed<FsusLocale>(
    () => toValue(override) ?? config.value.locale ?? zhCN,
  )
  const t = (path: string, params?: Record<string, string | number>): string =>
    translateFromLocale(locale.value, path, params)
  return { locale, t }
}

let zIndexCounter = 0

export const useFsusZIndex = (
  initialOverride?: MaybeRefOrGetter<number | undefined>,
) => {
  const config = useFsusConfig()
  const initialZIndex = computed(
    () => toValue(initialOverride) ?? config.value.zIndex ?? 2000,
  )
  const currentZIndex = ref(initialZIndex.value + zIndexCounter)
  const nextZIndex = (): number => {
    zIndexCounter += 1
    currentZIndex.value = initialZIndex.value + zIndexCounter
    return currentZIndex.value
  }
  return {
    initialZIndex,
    currentZIndex,
    nextZIndex,
  }
}

export const resetFsusZIndex = (): void => {
  zIndexCounter = 0
}

export const useFsusId = (prefix = 'fsus'): string => {
  const nativeId = vueUseId()
  return `${prefix}-${nativeId}`
}
