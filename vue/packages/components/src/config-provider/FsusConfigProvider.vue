<script setup lang="ts">
import { computed, watch } from 'vue'
import {
  provideFsusConfig,
  syncThemeMode,
  type FsusLocale,
  type FsusMotionConfig,
  type FsusSize,
  type ThemeMode,
} from '@fsusui/core'

defineOptions({ name: 'FsusConfigProvider' })

export interface FsusConfigProviderProps {
  locale?: FsusLocale
  size?: FsusSize
  zIndex?: number
  themeMode?: ThemeMode
  motion?: FsusMotionConfig
}

const { locale, size, zIndex, themeMode, motion } = defineProps<FsusConfigProviderProps>()

provideFsusConfig(
  computed(() => ({
    ...(locale !== undefined ? { locale } : {}),
    ...(size !== undefined ? { size } : {}),
    ...(zIndex !== undefined ? { zIndex } : {}),
    ...(themeMode !== undefined ? { themeMode } : {}),
    ...(motion !== undefined ? { motion } : {}),
  })),
)

watch(
  () => themeMode,
  (mode) => {
    if (mode) syncThemeMode(mode)
  },
  { immediate: true },
)

watch(
  () => [motion?.mode, motion?.preset] as const,
  ([mode, preset]) => {
    if (typeof document === 'undefined') return
    if (mode && document.documentElement.dataset.fsusMotion !== mode) {
      document.documentElement.dataset.fsusMotion = mode
    }
    if (preset && document.documentElement.dataset.fsusMotionPreset !== preset) {
      document.documentElement.dataset.fsusMotionPreset = preset
    }
  },
  { immediate: true },
)
</script>

<template>
  <slot />
</template>
