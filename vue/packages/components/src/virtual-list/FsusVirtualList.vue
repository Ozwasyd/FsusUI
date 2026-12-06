<script setup lang="ts" generic="T = unknown">
import { computed, ref } from 'vue'
import { addUnit } from '@fsusui/core'

defineOptions({ name: 'FsusVirtualList' })

const {
  items,
  itemHeight = 40,
  height = 320,
  overscan = 5,
  keyField,
} = defineProps<{
  items: readonly T[]
  itemHeight?: number
  height?: number | string
  overscan?: number
  keyField?: string
}>()

const containerRef = ref<HTMLElement | null>(null)
const scrollTop = ref(0)

const viewportHeight = computed(() => (typeof height === 'number' ? height : 320))
const totalHeight = computed(() => items.length * itemHeight)

const visibleRange = computed<{ start: number; end: number }>((previous) => {
  const start = Math.max(0, Math.floor(scrollTop.value / itemHeight) - overscan)
  const end = Math.min(
    items.length,
    Math.ceil((scrollTop.value + viewportHeight.value) / itemHeight) + overscan,
  )
  if (previous && previous.start === start && previous.end === end) {
    return previous
  }
  return { start, end }
})

const visibleItems = computed(() => {
  const { start, end } = visibleRange.value
  const count = end - start
  const out = new Array<{ item: T; index: number; key: string | number }>(count)
  for (let offset = 0; offset < count; offset += 1) {
    const index = start + offset
    const item = items[index] as T
    out[offset] = {
      item,
      index,
      key:
        keyField && item && typeof item === 'object' && keyField in (item as Record<string, unknown>)
          ? String((item as Record<string, unknown>)[keyField])
          : index,
    }
  }
  return out
})

const onScroll = (event: Event) => {
  const nextTop = (event.target as HTMLElement).scrollTop
  if (scrollTop.value !== nextTop) scrollTop.value = nextTop
}

const scrollToIndex = (index: number) => {
  if (!containerRef.value) return
  containerRef.value.scrollTop = Math.max(0, index * itemHeight)
}

defineExpose({ containerRef, scrollToIndex })
</script>

<template>
  <div
    ref="containerRef"
    class="fsus-virtual-list"
    :style="{ height: addUnit(height) }"
    @scroll.passive="onScroll"
  >
    <div class="fsus-virtual-list__spacer" :style="{ height: `${totalHeight}px` }">
      <div
        v-for="entry in visibleItems"
        :key="entry.key"
        class="fsus-virtual-list__item"
        :style="{ transform: `translateY(${entry.index * itemHeight}px)`, height: `${itemHeight}px` }"
      >
        <slot :item="entry.item" :index="entry.index" />
      </div>
    </div>
  </div>
</template>
