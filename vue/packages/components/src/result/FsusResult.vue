<script setup lang="ts">
import type { FsusTone } from '@fsusui/core'
import {
  FsusIconCircleCheckFilled,
  FsusIconCircleCloseFilled,
  FsusIconInfoFilled,
  FsusIconWarningFilled,
} from '@fsusui/icons'

defineOptions({ name: 'FsusResult' })

export interface FsusResultProps {
  tone?: FsusTone
  title?: string
  subTitle?: string
}

const { tone = 'info', title = '', subTitle = '' } = defineProps<FsusResultProps>()
</script>

<template>
  <section class="fsus-result" :data-tone="tone">
    <div class="fsus-result__icon">
      <slot name="icon">
        <FsusIconCircleCheckFilled v-if="tone === 'success'" :size="40" />
        <FsusIconWarningFilled v-else-if="tone === 'warning'" :size="40" />
        <FsusIconCircleCloseFilled v-else-if="tone === 'danger'" :size="40" />
        <FsusIconInfoFilled v-else :size="40" />
      </slot>
    </div>
    <h3 v-if="$slots.title || title" class="fsus-result__title">
      <slot name="title">{{ title }}</slot>
    </h3>
    <p v-if="$slots.subTitle || subTitle" class="fsus-result__subtitle">
      <slot name="subTitle">{{ subTitle }}</slot>
    </p>
    <div v-if="$slots.extra" class="fsus-result__extra">
      <slot name="extra" />
    </div>
  </section>
</template>
