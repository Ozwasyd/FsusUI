<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import {
  FSUS_KEY,
  useClickOutside,
  useEscapeKeydown,
  useFloating,
  useFsusConfig,
  useFsusLocale,
  useFsusZIndex,
  type FsusSize,
} from '@fsusui/core'

defineOptions({ name: 'FsusAutocomplete' })

export interface FsusAutocompleteItem {
  value: string
  [key: string]: unknown
}

export interface FsusAutocompleteProps {
  fetchSuggestions: (query: string) => FsusAutocompleteItem[] | Promise<FsusAutocompleteItem[]>
  placeholder?: string
  disabled?: boolean
  size?: FsusSize
  debounceMs?: number
  teleported?: boolean
}

const {
  fetchSuggestions,
  placeholder,
  disabled = false,
  size = 'md',
  debounceMs = 200,
  teleported = true,
} = defineProps<FsusAutocompleteProps>()

const model = defineModel<string>({ default: '' })
const emit = defineEmits<{ select: [item: FsusAutocompleteItem] }>()

const { t } = useFsusLocale()
const config = useFsusConfig()
const motionAttr = computed(() =>
  config.value.motion?.mode === 'reduced' || config.value.motion?.mode === 'disabled'
    ? config.value.motion.mode
    : undefined,
)
const open = ref(false)
const loading = ref(false)
const suggestions = shallowRef<FsusAutocompleteItem[]>([])
const activeIndex = ref(-1)
const scrollTop = ref(0)
const refEl = ref<HTMLElement | null>(null)
const floatEl = ref<HTMLElement | null>(null)
const VIRTUAL_THRESHOLD = 80
const ITEM_HEIGHT = 36
const VIEWPORT_HEIGHT = 256
const OVERSCAN = 5

const virtualWindow = computed(() => {
  const list = suggestions.value
  if (list.length <= VIRTUAL_THRESHOLD) return null
  const start = Math.max(0, Math.floor(scrollTop.value / ITEM_HEIGHT) - OVERSCAN)
  const visibleCount = Math.ceil(VIEWPORT_HEIGHT / ITEM_HEIGHT) + OVERSCAN * 2
  const end = Math.min(list.length, start + visibleCount)
  return {
    totalHeight: list.length * ITEM_HEIGHT,
    start,
    items: list.slice(start, end),
  }
})

const onDropdownScroll = (e: Event) => {
  scrollTop.value = (e.target as HTMLElement).scrollTop
}
const { currentZIndex, nextZIndex } = useFsusZIndex()
const showPopup = computed(
  () => open.value && !disabled && (loading.value || suggestions.value.length > 0),
)
const portalMounted = ref(false)

watch(
  showPopup,
  (visible) => {
    if (visible) portalMounted.value = true
  },
  { flush: 'sync' },
)

const onAfterLeave = () => {
  if (!showPopup.value) portalMounted.value = false
}

let debounceTimer: ReturnType<typeof setTimeout> | null = null
let requestSeq = 0

onBeforeUnmount(() => {
  requestSeq += 1
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
})

const runQuery = async (q: string) => {
  const seq = ++requestSeq
  loading.value = true
  try {
    const result = await fetchSuggestions(q)
    if (seq !== requestSeq) return
    suggestions.value = result
    activeIndex.value = result.length > 0 ? 0 : -1
  } finally {
    if (seq === requestSeq) {
      loading.value = false
    }
  }
}

const querySuggestions = (q: string) => {
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  if (debounceMs <= 0) {
    void runQuery(q)
  } else {
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      void runQuery(q)
    }, debounceMs)
  }
}

const openPopup = () => {
  if (!open.value) nextZIndex()
  open.value = true
}

const onInput = (event: Event) => {
  const val = (event.target as HTMLInputElement).value
  model.value = val
  openPopup()
  querySuggestions(val)
}

const onFocus = () => {
  openPopup()
  querySuggestions(model.value)
}

const choose = (item: FsusAutocompleteItem) => {
  model.value = item.value
  open.value = false
  emit('select', item)
}

const onKeydown = (event: KeyboardEvent) => {
  if (!open.value || suggestions.value.length === 0) return
  if (event.key === FSUS_KEY.ARROW_DOWN) {
    event.preventDefault()
    activeIndex.value = (activeIndex.value + 1) % suggestions.value.length
  } else if (event.key === FSUS_KEY.ARROW_UP) {
    event.preventDefault()
    activeIndex.value = (activeIndex.value - 1 + suggestions.value.length) % suggestions.value.length
  } else if (event.key === FSUS_KEY.ENTER && activeIndex.value >= 0) {
    event.preventDefault()
    choose(suggestions.value[activeIndex.value]!)
  } else if (event.key === FSUS_KEY.ESCAPE) {
    open.value = false
  }
}

const { floatingStyle, placement: actualPlacement } = useFloating(refEl, floatEl, {
  placement: 'bottom-start',
  offsetPx: 6,
  matchWidth: true,
  open: showPopup,
})

useClickOutside(
  computed(() => [refEl.value, floatEl.value]),
  () => (open.value = false),
  open,
)
useEscapeKeydown(() => (open.value = false), open)
</script>

<template>
  <div ref="refEl" class="fsus-autocomplete" :data-size="size" :data-open="showPopup ? '' : undefined">
    <input
      type="text"
      role="combobox"
      class="fsus-input__native fsus-autocomplete__input"
      :value="model"
      :placeholder="placeholder ?? t('common.inputPlaceholder')"
      :disabled="disabled"
      :aria-expanded="showPopup ? 'true' : 'false'"
      @input="onInput"
      @focus="onFocus"
      @keydown="onKeydown"
    />
  </div>
  <Teleport v-if="portalMounted" to="body" :disabled="!teleported">
    <Transition name="fsus-floating" appear @after-leave="onAfterLeave">
      <div
        v-if="showPopup"
        ref="floatEl"
        class="fsus-select__dropdown"
        role="listbox"
        :data-placement="actualPlacement"
        :data-fsus-motion="motionAttr"
        :style="{ ...floatingStyle, zIndex: currentZIndex }"
        @scroll.passive="onDropdownScroll"
      >
        <div v-if="loading" class="fsus-select__empty">{{ t('common.loading') }}</div>
        <div
          v-else-if="virtualWindow"
          :style="{ height: `${virtualWindow.totalHeight}px`, position: 'relative' }"
        >
          <button
            v-for="(item, offset) in virtualWindow.items"
            :key="item.value"
            v-memo="[item.value, virtualWindow.start + offset === activeIndex, virtualWindow.start + offset]"
            type="button"
            role="option"
            class="fsus-select__option"
            :data-active="virtualWindow.start + offset === activeIndex ? '' : undefined"
            :style="{
              position: 'absolute',
              top: `${(virtualWindow.start + offset) * ITEM_HEIGHT}px`,
              left: '0',
              right: '0',
              height: `${ITEM_HEIGHT}px`,
            }"
            @click="choose(item)"
          >
            <slot :item="item">{{ item.value }}</slot>
          </button>
        </div>
        <template v-else>
          <button
            v-for="(item, idx) in suggestions"
            :key="item.value"
            v-memo="[item.value, idx === activeIndex]"
            type="button"
            role="option"
            class="fsus-select__option"
            :data-active="idx === activeIndex ? '' : undefined"
            @click="choose(item)"
          >
            <slot :item="item">{{ item.value }}</slot>
          </button>
        </template>
      </div>
    </Transition>
  </Teleport>
</template>
