<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import { useFsusLocale } from '@fsusui/core'
import { FsusIconArrowLeft, FsusIconArrowRight } from '@fsusui/icons'
import FsusButton from '../button/button-base.vue'
import { FsusCheckbox } from '../checkbox'

defineOptions({ name: 'FsusTransfer' })

export interface FsusTransferItem {
  key: string | number
  label: string
  disabled?: boolean
}

export interface FsusTransferProps {
  data: FsusTransferItem[]
  titles?: [string, string]
  filterable?: boolean
}

const { data, titles, filterable = false } = defineProps<FsusTransferProps>()

const model = defineModel<Array<string | number>>({ default: () => [] })
const emit = defineEmits<{ change: [value: Array<string | number>] }>()

const { t } = useFsusLocale()
const leftQuery = ref('')
const rightQuery = ref('')
const leftScrollTop = ref(0)
const rightScrollTop = ref(0)
const leftCheckedSet = shallowRef<Set<string | number>>(new Set())
const rightCheckedSet = shallowRef<Set<string | number>>(new Set())

const VIRTUAL_THRESHOLD = 80
const ITEM_HEIGHT = 32
const VIEWPORT_HEIGHT = 240
const OVERSCAN = 6

const targetSet = computed(() => new Set(model.value))

const indexedData = computed(() =>
  filterable
    ? data.map((item) => ({ item, lowerLabel: item.label.toLowerCase() }))
    : null,
)

const partitioned = computed(() => {
  const src: FsusTransferItem[] = []
  const tgt: FsusTransferItem[] = []
  const srcIndexed: Array<{ item: FsusTransferItem; lowerLabel: string }> = []
  const tgtIndexed: Array<{ item: FsusTransferItem; lowerLabel: string }> = []
  const tSet = targetSet.value
  const indexed = indexedData.value
  if (indexed) {
    for (let i = 0; i < indexed.length; i += 1) {
      const entry = indexed[i]!
      if (tSet.has(entry.item.key)) {
        tgt.push(entry.item)
        tgtIndexed.push(entry)
      } else {
        src.push(entry.item)
        srcIndexed.push(entry)
      }
    }
  } else {
    for (let i = 0; i < data.length; i += 1) {
      const item = data[i]!
      if (tSet.has(item.key)) tgt.push(item)
      else src.push(item)
    }
  }
  return { src, tgt, srcIndexed, tgtIndexed }
})

let lastLeftFilter: {
  indexedRef: Array<{ item: FsusTransferItem; lowerLabel: string }>
  query: string
  matches: Array<{ item: FsusTransferItem; lowerLabel: string }>
} | null = null

let lastRightFilter: {
  indexedRef: Array<{ item: FsusTransferItem; lowerLabel: string }>
  query: string
  matches: Array<{ item: FsusTransferItem; lowerLabel: string }>
} | null = null

const sourceItems = computed(() => {
  const q = leftQuery.value.toLowerCase()
  const base = partitioned.value.src
  if (!q) return base
  const indexed = partitioned.value.srcIndexed
  const candidates =
    lastLeftFilter !== null &&
    lastLeftFilter.indexedRef === indexed &&
    q.includes(lastLeftFilter.query)
      ? lastLeftFilter.matches
      : indexed
  const out: FsusTransferItem[] = []
  const matchedEntries: Array<{ item: FsusTransferItem; lowerLabel: string }> = []
  for (let i = 0; i < candidates.length; i += 1) {
    const entry = candidates[i]!
    if (entry.lowerLabel.includes(q)) {
      out.push(entry.item)
      matchedEntries.push(entry)
    }
  }
  lastLeftFilter = { indexedRef: indexed, query: q, matches: matchedEntries }
  return out
})

const targetItems = computed(() => {
  const q = rightQuery.value.toLowerCase()
  const base = partitioned.value.tgt
  if (!q) return base
  const indexed = partitioned.value.tgtIndexed
  const candidates =
    lastRightFilter !== null &&
    lastRightFilter.indexedRef === indexed &&
    q.includes(lastRightFilter.query)
      ? lastRightFilter.matches
      : indexed
  const out: FsusTransferItem[] = []
  const matchedEntries: Array<{ item: FsusTransferItem; lowerLabel: string }> = []
  for (let i = 0; i < candidates.length; i += 1) {
    const entry = candidates[i]!
    if (entry.lowerLabel.includes(q)) {
      out.push(entry.item)
      matchedEntries.push(entry)
    }
  }
  lastRightFilter = { indexedRef: indexed, query: q, matches: matchedEntries }
  return out
})

const leftVirtualized = computed(() => sourceItems.value.length > VIRTUAL_THRESHOLD)
const rightVirtualized = computed(() => targetItems.value.length > VIRTUAL_THRESHOLD)

const computeWindow = (items: FsusTransferItem[], scrollTop: number) => {
  const total = items.length
  const start = Math.max(0, Math.floor(scrollTop / ITEM_HEIGHT) - OVERSCAN)
  const visibleCount = Math.ceil(VIEWPORT_HEIGHT / ITEM_HEIGHT) + OVERSCAN * 2
  const end = Math.min(total, start + visibleCount)
  return {
    totalHeight: total * ITEM_HEIGHT,
    topOffset: start * ITEM_HEIGHT,
    items: items.slice(start, end),
  }
}

const leftWindow = computed(() =>
  leftVirtualized.value ? computeWindow(sourceItems.value, leftScrollTop.value) : null,
)
const rightWindow = computed(() =>
  rightVirtualized.value ? computeWindow(targetItems.value, rightScrollTop.value) : null,
)

const onLeftScroll = (e: Event) => {
  leftScrollTop.value = (e.target as HTMLElement).scrollTop
}
const onRightScroll = (e: Event) => {
  rightScrollTop.value = (e.target as HTMLElement).scrollTop
}

const toggleKey = (side: 'left' | 'right', key: string | number) => {
  const bucket = side === 'left' ? leftCheckedSet : rightCheckedSet
  const next = new Set(bucket.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  bucket.value = next
}

const moveRight = () => {
  if (leftCheckedSet.value.size === 0) return
  const nextSet = new Set(model.value)
  for (const key of leftCheckedSet.value) nextSet.add(key)
  const next = Array.from(nextSet)
  leftCheckedSet.value = new Set()
  model.value = next
  emit('change', next)
}

const moveLeft = () => {
  if (rightCheckedSet.value.size === 0) return
  const removeSet = rightCheckedSet.value
  const next = model.value.filter((k) => !removeSet.has(k))
  rightCheckedSet.value = new Set()
  model.value = next
  emit('change', next)
}
</script>

<template>
  <div class="fsus-transfer">
    <section class="fsus-transfer__panel">
      <header class="fsus-transfer__header">
        <span>{{ titles?.[0] ?? t('transfer.sourceTitle') }}</span>
        <span class="fsus-transfer__count">{{ leftCheckedSet.size }}/{{ sourceItems.length }}</span>
      </header>
      <div v-if="filterable" class="fsus-transfer__filter">
        <input
          v-model="leftQuery"
          type="search"
          class="fsus-input__native"
          :placeholder="t('transfer.filterPlaceholder')"
        />
      </div>
      <div class="fsus-transfer__list" @scroll.passive="onLeftScroll">
        <div v-if="sourceItems.length === 0" class="fsus-transfer__empty">{{ t('transfer.noData') }}</div>
        <div
          v-else-if="leftWindow"
          :style="{ height: `${leftWindow.totalHeight}px`, position: 'relative' }"
        >
          <div :style="{ transform: `translateY(${leftWindow.topOffset}px)`, display: 'flex', flexDirection: 'column', gap: 'var(--fsus-space-1)' }">
            <FsusCheckbox
              v-for="item in leftWindow.items"
              :key="String(item.key)"
              v-memo="[item.key, leftCheckedSet.has(item.key), item.disabled, item.label]"
              :model-value="leftCheckedSet.has(item.key)"
              :disabled="item.disabled"
              :label="item.label"
              @update:model-value="toggleKey('left', item.key)"
            />
          </div>
        </div>
        <template v-else>
          <FsusCheckbox
            v-for="item in sourceItems"
            :key="String(item.key)"
            v-memo="[item.key, leftCheckedSet.has(item.key), item.disabled, item.label]"
            :model-value="leftCheckedSet.has(item.key)"
            :disabled="item.disabled"
            :label="item.label"
            @update:model-value="toggleKey('left', item.key)"
          />
        </template>
      </div>
    </section>

    <div class="fsus-transfer__actions">
      <FsusButton
        size="sm"
        :icon="FsusIconArrowRight"
        :disabled="leftCheckedSet.size === 0"
        ariaLabel="Move to target"
        @click="moveRight"
      />
      <FsusButton
        size="sm"
        :icon="FsusIconArrowLeft"
        :disabled="rightCheckedSet.size === 0"
        ariaLabel="Move to source"
        @click="moveLeft"
      />
    </div>

    <section class="fsus-transfer__panel">
      <header class="fsus-transfer__header">
        <span>{{ titles?.[1] ?? t('transfer.targetTitle') }}</span>
        <span class="fsus-transfer__count">{{ rightCheckedSet.size }}/{{ targetItems.length }}</span>
      </header>
      <div v-if="filterable" class="fsus-transfer__filter">
        <input
          v-model="rightQuery"
          type="search"
          class="fsus-input__native"
          :placeholder="t('transfer.filterPlaceholder')"
        />
      </div>
      <div class="fsus-transfer__list" @scroll.passive="onRightScroll">
        <div v-if="targetItems.length === 0" class="fsus-transfer__empty">{{ t('transfer.noData') }}</div>
        <div
          v-else-if="rightWindow"
          :style="{ height: `${rightWindow.totalHeight}px`, position: 'relative' }"
        >
          <div :style="{ transform: `translateY(${rightWindow.topOffset}px)`, display: 'flex', flexDirection: 'column', gap: 'var(--fsus-space-1)' }">
            <FsusCheckbox
              v-for="item in rightWindow.items"
              :key="String(item.key)"
              v-memo="[item.key, rightCheckedSet.has(item.key), item.disabled, item.label]"
              :model-value="rightCheckedSet.has(item.key)"
              :disabled="item.disabled"
              :label="item.label"
              @update:model-value="toggleKey('right', item.key)"
            />
          </div>
        </div>
        <template v-else>
          <FsusCheckbox
            v-for="item in targetItems"
            :key="String(item.key)"
            v-memo="[item.key, rightCheckedSet.has(item.key), item.disabled, item.label]"
            :model-value="rightCheckedSet.has(item.key)"
            :disabled="item.disabled"
            :label="item.label"
            @update:model-value="toggleKey('right', item.key)"
          />
        </template>
      </div>
    </section>
  </div>
</template>
