<script setup lang="ts">
import { computed, ref } from 'vue'
import { addUnit, type FsusSize } from '@fsusui/core'

defineOptions({ name: 'FsusAvatar' })

export interface FsusAvatarProps {
  src?: string
  alt?: string
  size?: FsusSize | number
  shape?: 'circle' | 'square'
  fit?: 'cover' | 'contain' | 'fill'
}

const {
  src,
  alt = '',
  size,
  shape = 'circle',
  fit = 'cover',
} = defineProps<FsusAvatarProps>()

const failed = ref(false)
const sizePx = computed(() =>
  typeof size === 'number' ? addUnit(size) : size === 'sm' ? '32px' : size === 'lg' ? '48px' : '40px',
)
</script>

<template>
  <span
    class="fsus-avatar"
    :data-shape="shape"
    :style="{ width: sizePx, height: sizePx }"
  >
    <img
      v-if="src && !failed"
      class="fsus-avatar__img"
      :src="src"
      :alt="alt"
      :style="{ objectFit: fit }"
      @error="failed = true"
    />
    <span v-else class="fsus-avatar__fallback">
      <slot>{{ alt.slice(0, 2).toUpperCase() }}</slot>
    </span>
  </span>
</template>
