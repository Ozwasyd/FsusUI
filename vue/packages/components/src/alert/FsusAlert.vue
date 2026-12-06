<script setup lang="ts">
import { ref } from 'vue'
import type { FsusTone } from '@fsusui/core'
import {
  FsusIconCircleCheckFilled,
  FsusIconCircleCloseFilled,
  FsusIconClose,
  FsusIconInfoFilled,
  FsusIconWarningFilled,
} from '@fsusui/icons'

defineOptions({ name: 'FsusAlert' })

export interface FsusAlertProps {
  title?: string
  description?: string
  tone?: FsusTone
  closable?: boolean
  showIcon?: boolean
}

const {
  title = '',
  description = '',
  tone = 'info',
  closable = false,
  showIcon = true,
} = defineProps<FsusAlertProps>()

const emit = defineEmits<{ close: [] }>()
const visible = ref(true)

const handleClose = () => {
  visible.value = false
  emit('close')
}
</script>

<template>
  <div v-if="visible" class="fsus-alert" role="alert" :data-tone="tone">
    <template v-if="showIcon">
      <FsusIconCircleCheckFilled v-if="tone === 'success'" class="fsus-alert__icon" />
      <FsusIconWarningFilled v-else-if="tone === 'warning'" class="fsus-alert__icon" />
      <FsusIconCircleCloseFilled v-else-if="tone === 'danger'" class="fsus-alert__icon" />
      <FsusIconInfoFilled v-else class="fsus-alert__icon" />
    </template>
    <div class="fsus-alert__body">
      <div v-if="$slots.title || title" class="fsus-alert__title">
        <slot name="title">{{ title }}</slot>
      </div>
      <div v-if="$slots.default || description" class="fsus-alert__description">
        <slot>{{ description }}</slot>
      </div>
    </div>
    <button
      v-if="closable"
      type="button"
      class="fsus-alert__close"
      aria-label="Close alert"
      @click="handleClose"
    >
      <FsusIconClose :size="14" />
    </button>
  </div>
</template>
