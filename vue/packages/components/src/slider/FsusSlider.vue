<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref, type CSSProperties } from 'vue'
import { addUnit, clamp } from '@fsusui/core'
import { FSUS_FORM_ITEM_KEY } from '../form/context'

defineOptions({ name: 'FsusSlider' })

export interface FsusSliderMarkObject {
  label: string
  style?: CSSProperties
}

export type FsusSliderMark = string | FsusSliderMarkObject

export interface FsusSliderProps {
  min?: number
  max?: number
  step?: number
  disabled?: boolean
  range?: boolean
  vertical?: boolean
  height?: string | number
  showStops?: boolean
  showTooltip?: boolean
  formatTooltip?: (value: number) => string
  marks?: Record<number, FsusSliderMark>
}

const props = withDefaults(defineProps<FsusSliderProps>(), {
  min: 0,
  max: 100,
  step: 1,
  disabled: false,
  range: false,
  vertical: false,
  height: '200px',
  showStops: false,
  showTooltip: true,
})

const model = defineModel<number | [number, number]>({ default: 0 })
const emit = defineEmits<{ change: [value: number | [number, number]] }>()

const formItem = inject(FSUS_FORM_ITEM_KEY, undefined)
const isDisabled = computed(() => props.disabled || Boolean(formItem?.value.disabled))
const trackRef = ref<HTMLElement | null>(null)
const activeThumb = ref<0 | 1 | null>(null)

const span = computed(() => Math.max(props.max - props.min, 1))
const snap = (v: number) =>
  clamp(Math.round((v - props.min) / props.step) * props.step + props.min, props.min, props.max)

const values = computed<[number, number]>(() => {
  if (props.range) {
    const arr = Array.isArray(model.value) ? model.value : [props.min, Number(model.value) || props.min]
    return [snap(Math.min(arr[0], arr[1])), snap(Math.max(arr[0], arr[1]))]
  }
  const single = Array.isArray(model.value) ? model.value[0] : model.value
  return [props.min, snap(single)]
})

const startPct = computed(() => ((values.value[0] - props.min) / span.value) * 100)
const endPct = computed(() => ((values.value[1] - props.min) / span.value) * 100)

const stopStyles = computed<CSSProperties[]>(() => {
  if (!props.showStops || props.step <= 0) return []
  const count = Math.floor(span.value / props.step)
  if (count <= 1 || count > 100) return []
  const out = new Array<CSSProperties>(count - 1)
  const isVert = props.vertical
  const step = props.step
  const totalSpan = span.value
  for (let i = 1; i < count; i += 1) {
    const pct = `${((i * step) / totalSpan) * 100}%`
    out[i - 1] = isVert ? { bottom: pct } : { left: pct }
  }
  return out
})

const normalizedMarks = computed(() => {
  if (!props.marks) return []
  const isVert = props.vertical
  const minVal = props.min
  const totalSpan = span.value
  return Object.entries(props.marks).map(([posStr, raw]) => {
    const pos = Number(posStr)
    const pct = `${clamp(((pos - minVal) / totalSpan) * 100, 0, 100)}%`
    const posCss: CSSProperties = isVert ? { bottom: pct } : { left: pct }
    if (typeof raw === 'string') return { pos, label: raw, computedStyle: posCss }
    return {
      pos,
      label: raw.label,
      computedStyle: raw.style ? [posCss, raw.style] : posCss,
    }
  })
})

const formatTip = (val: number) => (props.formatTooltip ? props.formatTooltip(val) : String(val))

const updateAtIndex = (idx: 0 | 1, nextVal: number) => {
  const snapped = snap(nextVal)
  if (props.range) {
    const cur = values.value
    const next0 = idx === 0 ? Math.min(snapped, cur[1]) : cur[0]
    const next1 = idx === 0 ? cur[1] : Math.max(snapped, cur[0])
    if (next0 === cur[0] && next1 === cur[1]) return
    const next: [number, number] = [next0, next1]
    model.value = next
    emit('change', next)
  } else {
    if (snapped === values.value[1]) return
    model.value = snapped
    emit('change', snapped)
  }
  formItem?.value.notifyTrigger('change')
}

const valueFromRect = (rect: DOMRect | undefined, clientX: number, clientY: number) => {
  if (!rect) return props.min
  if (props.vertical) {
    if (rect.height <= 0) return props.min
    const ratio = clamp(1 - (clientY - rect.top) / rect.height, 0, 1)
    return snap(props.min + ratio * span.value)
  }
  if (rect.width <= 0) return props.min
  const ratio = clamp((clientX - rect.left) / rect.width, 0, 1)
  return snap(props.min + ratio * span.value)
}

const valueFromPointer = (clientX: number, clientY: number) =>
  valueFromRect(trackRef.value?.getBoundingClientRect(), clientX, clientY)

const onTrackClick = (event: MouseEvent) => {
  if (isDisabled.value) return
  const clicked = valueFromPointer(event.clientX, event.clientY)
  if (!props.range) {
    updateAtIndex(1, clicked)
    return
  }
  const dist0 = Math.abs(clicked - values.value[0])
  const dist1 = Math.abs(clicked - values.value[1])
  updateAtIndex(dist0 <= dist1 ? 0 : 1, clicked)
}

let stopActiveDrag: (() => void) | null = null
onBeforeUnmount(() => {
  stopActiveDrag?.()
  stopActiveDrag = null
})

const startDrag = (idx: 0 | 1, event: PointerEvent) => {
  if (isDisabled.value) return
  event.preventDefault()
  stopActiveDrag?.()
  activeThumb.value = idx
  // Cache track geometry once on pointerdown to avoid forced layout on every pointermove
  const cachedRect = trackRef.value?.getBoundingClientRect()
  let rafId = 0
  let pendingX = event.clientX
  let pendingY = event.clientY
  let hasPending = false
  const flushDrag = () => {
    rafId = 0
    if (!hasPending) return
    hasPending = false
    updateAtIndex(idx, valueFromRect(cachedRect, pendingX, pendingY))
  }
  const onMove = (e: PointerEvent) => {
    pendingX = e.clientX
    pendingY = e.clientY
    hasPending = true
    if (typeof requestAnimationFrame === 'function') {
      if (rafId === 0) rafId = requestAnimationFrame(flushDrag)
    } else {
      flushDrag()
    }
  }
  const onUp = () => {
    if (rafId !== 0 && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
    flushDrag()
    activeThumb.value = null
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    if (stopActiveDrag === onUp) stopActiveDrag = null
  }
  stopActiveDrag = onUp
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
}

const fillStyle = computed<CSSProperties>(() =>
  props.vertical
    ? {
        bottom: `${props.range ? startPct.value : 0}%`,
        height: `${props.range ? endPct.value - startPct.value : endPct.value}%`,
      }
    : {
        left: `${props.range ? startPct.value : 0}%`,
        width: `${props.range ? endPct.value - startPct.value : endPct.value}%`,
      },
)

const posStyle = (pct: number): CSSProperties =>
  props.vertical ? { bottom: `${pct}%` } : { left: `${pct}%` }
</script>

<template>
  <div
    class="fsus-slider"
    :data-vertical="vertical ? '' : undefined"
    :data-disabled="isDisabled ? '' : undefined"
    :style="vertical ? { height: addUnit(height) } : undefined"
  >
    <div ref="trackRef" class="fsus-slider__track" @click="onTrackClick">
      <div class="fsus-slider__fill" :style="fillStyle" />

      <span
        v-for="(stopStyle, idx) in stopStyles"
        :key="`stop-${idx}`"
        class="fsus-slider__stop"
        :style="stopStyle"
      />

      <button
        v-if="range"
        type="button"
        role="slider"
        class="fsus-slider__thumb"
        :style="posStyle(startPct)"
        :disabled="isDisabled"
        :aria-orientation="vertical ? 'vertical' : 'horizontal'"
        :aria-valuemin="min"
        :aria-valuemax="max"
        :aria-valuenow="values[0]"
        @pointerdown="startDrag(0, $event)"
        @focus="activeThumb = 0"
        @blur="activeThumb = null"
        @mouseenter="activeThumb = 0"
        @mouseleave="activeThumb = null"
        @keydown.left.prevent="updateAtIndex(0, values[0] - step)"
        @keydown.down.prevent="updateAtIndex(0, values[0] - step)"
        @keydown.right.prevent="updateAtIndex(0, values[0] + step)"
        @keydown.up.prevent="updateAtIndex(0, values[0] + step)"
        @keydown.home.prevent="updateAtIndex(0, min)"
        @keydown.end.prevent="updateAtIndex(0, max)"
      >
        <span
          v-if="showTooltip"
          class="fsus-slider__tooltip"
          :data-visible="activeThumb === 0 ? '' : undefined"
        >
          {{ formatTip(values[0]) }}
        </span>
      </button>

      <button
        type="button"
        role="slider"
        class="fsus-slider__thumb"
        :style="posStyle(endPct)"
        :disabled="isDisabled"
        :aria-orientation="vertical ? 'vertical' : 'horizontal'"
        :aria-valuemin="min"
        :aria-valuemax="max"
        :aria-valuenow="values[1]"
        @pointerdown="startDrag(1, $event)"
        @focus="activeThumb = 1"
        @blur="activeThumb = null"
        @mouseenter="activeThumb = 1"
        @mouseleave="activeThumb = null"
        @keydown.left.prevent="updateAtIndex(1, values[1] - step)"
        @keydown.down.prevent="updateAtIndex(1, values[1] - step)"
        @keydown.right.prevent="updateAtIndex(1, values[1] + step)"
        @keydown.up.prevent="updateAtIndex(1, values[1] + step)"
        @keydown.home.prevent="updateAtIndex(1, min)"
        @keydown.end.prevent="updateAtIndex(1, max)"
      >
        <span
          v-if="showTooltip"
          class="fsus-slider__tooltip"
          :data-visible="activeThumb === 1 ? '' : undefined"
        >
          {{ formatTip(values[1]) }}
        </span>
      </button>
    </div>

    <div v-if="normalizedMarks.length > 0" class="fsus-slider__marks">
      <span
        v-for="m in normalizedMarks"
        :key="m.pos"
        class="fsus-slider__mark"
        :style="m.computedStyle"
      >
        {{ m.label }}
      </span>
    </div>
  </div>
</template>
