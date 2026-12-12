import {
  computed,
  defineComponent,
  Fragment,
  h,
  inject,
  onBeforeUnmount,
  provide,
  ref,
  shallowRef,
  Teleport,
  Transition,
  type InjectionKey,
  type PropType,
  type VNode,
} from 'vue'
import {
  formatLocaleText,
  FSUS_KEY,
  useClickOutside,
  useEscapeKeydown,
  useFloating,
  useFsusConfig,
  useFsusLocale,
  useFsusSize,
  useFsusZIndex,
  type FsusSize,
} from '@fsusui/core'
import {
  FsusIconArrowDown,
  FsusIconCheck,
  FsusIconCircleClose,
  FsusIconClose,
} from '@fsusui/icons'
import { FSUS_FORM_ITEM_KEY } from '../form/context'
import { FsusSelectSlotList } from './slot-list'

const stopEventPropagation = (e: MouseEvent) => e.stopPropagation()

export type FsusSelectPrimitive = string | number | boolean

export interface FsusSelectOption {
  value: FsusSelectPrimitive
  label: string
  disabled?: boolean
  group?: string
  created?: boolean
}

interface SearchableOption {
  opt: FsusSelectOption
  lowerLabel: string
}

interface SelectSlotContext {
  registerOption: (opt: FsusSelectOption) => void
  isSelected: (val: FsusSelectPrimitive) => boolean
  selectOption: (opt: FsusSelectOption) => void
}

const SELECT_KEY: InjectionKey<SelectSlotContext> = Symbol('fsus-select')

const extractVNodeText = (children: unknown): string => {
  if (typeof children === 'string') return children
  if (typeof children === 'number') return String(children)
  if (!children || typeof children !== 'object') return ''
  let out = ''
  const stack: unknown[] = [children]
  while (stack.length > 0) {
    const cur = stack.pop()
    if (typeof cur === 'string') {
      out += cur
    } else if (typeof cur === 'number') {
      out += String(cur)
    } else if (Array.isArray(cur)) {
      for (let i = cur.length - 1; i >= 0; i -= 1) {
        stack.push(cur[i])
      }
    } else if (cur && typeof cur === 'object') {
      const vnode = cur as VNode
      if (typeof vnode.children === 'string') {
        out += vnode.children
      } else if (Array.isArray(vnode.children)) {
        for (let i = vnode.children.length - 1; i >= 0; i -= 1) {
          stack.push(vnode.children[i])
        }
      } else if (vnode.children && typeof vnode.children === 'object' && 'default' in vnode.children) {
        const def = (vnode.children as { default?: () => unknown }).default
        if (typeof def === 'function') stack.push(def())
      }
    }
  }
  return out
}

const extractSlotOptions = (nodes: VNode[] | undefined, groupLabel?: string): FsusSelectOption[] => {
  if (!nodes) return []
  const out: FsusSelectOption[] = []
  for (const vnode of nodes) {
    if (!vnode) continue
    if (vnode.type === Fragment && Array.isArray(vnode.children)) {
      out.push(...extractSlotOptions(vnode.children as VNode[], groupLabel))
      continue
    }
    const vType = vnode.type as { name?: string } | undefined
    if (vType?.name === 'FsusOption' && vnode.props && vnode.props.value !== undefined) {
      const value = vnode.props.value as FsusSelectPrimitive
      const explicitLabel = vnode.props.label as string | undefined
      let slotText = ''
      if (
        explicitLabel === undefined &&
        vnode.children &&
        typeof vnode.children === 'object' &&
        'default' in vnode.children
      ) {
        const def = (vnode.children as { default?: () => unknown }).default
        if (typeof def === 'function') slotText = extractVNodeText(def()).trim()
      }
      out.push({
        value,
        label: explicitLabel ?? (slotText || String(value)),
        disabled: vnode.props.disabled === '' || Boolean(vnode.props.disabled),
        ...(groupLabel ? { group: groupLabel } : {}),
      })
      continue
    }
    if (vType?.name === 'FsusOptionGroup') {
      const nextGroup = (vnode.props?.label as string | undefined) ?? groupLabel
      if (vnode.children && typeof vnode.children === 'object' && 'default' in vnode.children) {
        const def = (vnode.children as { default?: () => unknown }).default
        if (typeof def === 'function') {
          out.push(...extractSlotOptions(def() as VNode[], nextGroup))
        }
      }
    }
  }
  return out
}

export const FsusOption = defineComponent({
  name: 'FsusOption',
  props: {
    value: { type: [String, Number, Boolean] as PropType<FsusSelectPrimitive>, required: true },
    label: { type: String, default: undefined },
    disabled: { type: Boolean, default: false },
  },
  setup(props, { slots }) {
    const ctx = inject(SELECT_KEY, undefined)
    const isSelected = computed(() => (ctx ? ctx.isSelected(props.value) : false))
    return () => {
      const slotNodes = slots.default?.()
      const slotText = props.label === undefined ? extractVNodeText(slotNodes).trim() : ''
      const opt: FsusSelectOption = {
        value: props.value,
        label: props.label ?? (slotText || String(props.value)),
        disabled: props.disabled,
      }
      ctx?.registerOption(opt)
      const selected = isSelected.value
      return h(
        'button',
        {
          type: 'button',
          role: 'option',
          class: 'fsus-select__option',
          'aria-selected': selected ? 'true' : 'false',
          'data-selected': selected ? '' : undefined,
          disabled: props.disabled,
          onClick: () => !props.disabled && ctx?.selectOption(opt),
        },
        [
          h(
            'span',
            { class: 'fsus-select__option-label' },
            slotNodes ?? opt.label,
          ),
          selected ? h(FsusIconCheck, { size: 14 }) : null,
        ],
      )
    }
  },
})

export const FsusOptionGroup = defineComponent({
  name: 'FsusOptionGroup',
  props: { label: { type: String, required: true } },
  setup(props, { slots }) {
    return () =>
      h('div', { class: 'fsus-select__group', role: 'group', 'aria-label': props.label }, [
        h('div', { class: 'fsus-select__group-label' }, props.label),
        slots.default?.(),
      ])
  },
})

/**
 * Unified FsusSelect — merges legacy Element Plus Select + SelectV2 into ONE
 * high-performance component with automatic list virtualization, allowCreate,
 * remote search with debounce + stale-request cancellation, and tag collapsing.
 */
export const FsusSelect = defineComponent({
  name: 'FsusSelect',
  inheritAttrs: false,
  props: {
    modelValue: {
      type: [String, Number, Boolean, Array] as PropType<
        FsusSelectPrimitive | FsusSelectPrimitive[] | null
      >,
      default: null,
    },
    options: { type: Array as PropType<FsusSelectOption[]>, default: () => [] },
    multiple: { type: Boolean, default: false },
    collapseTags: { type: Boolean, default: false },
    maxCollapseTags: { type: Number, default: 1 },
    filterable: { type: Boolean, default: false },
    allowCreate: { type: Boolean, default: false },
    remote: { type: Boolean, default: false },
    remoteMethod: {
      type: Function as PropType<(query: string) => void | Promise<void>>,
      default: undefined,
    },
    remoteDebounce: { type: Number, default: 200 },
    clearable: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false },
    loading: { type: Boolean, default: false },
    placeholder: { type: String, default: undefined },
    size: { type: String as PropType<FsusSize>, default: undefined },
    virtualThreshold: { type: Number, default: 80 },
    itemHeight: { type: Number, default: 36 },
    maxDropdownHeight: { type: Number, default: 256 },
    teleported: { type: Boolean, default: true },
  },
  emits: ['update:modelValue', 'change', 'clear', 'visibleChange', 'create', 'removeTag'],
  setup(props, { attrs, emit, slots }) {
    const formItem = inject(FSUS_FORM_ITEM_KEY, undefined)
    const { t } = useFsusLocale()
    const resolvedSize = useFsusSize(
      () => props.size,
      () => formItem?.value.size,
    )
    const isDisabled = computed(() => props.disabled || Boolean(formItem?.value.disabled))

    const open = ref(false)
    const query = ref('')
    const activeIndex = ref(0)
    const scrollTop = ref(0)
    const slotOptionMap = new Map<FsusSelectPrimitive, FsusSelectOption>()
    const slotOptionsVersion = ref(0)
    const createdOptions = shallowRef<FsusSelectOption[]>([])
    const internalLoading = ref(false)
    const triggerRef = ref<HTMLElement | null>(null)
    const dropdownRef = ref<HTMLElement | null>(null)
    const { currentZIndex, nextZIndex } = useFsusZIndex()

    let debounceTimer: ReturnType<typeof setTimeout> | null = null
    let remoteRequestSeq = 0

    onBeforeUnmount(() => {
      if (debounceTimer) clearTimeout(debounceTimer)
    })

    const isLoading = computed(() => props.loading || internalLoading.value)
    const showSearch = computed(() => props.filterable || props.allowCreate || props.remote)

    const allOptions = computed(() => {
      const base =
        props.options.length > 0
          ? props.options
          : slotOptionsVersion.value < 0
            ? []
            : Array.from(slotOptionMap.values())
      if (createdOptions.value.length === 0) return base
      const seen = new Set(base.map((o) => o.value))
      return [...base, ...createdOptions.value.filter((o) => !seen.has(o.value))]
    })

    const windowSize = computed(() => Math.ceil(props.maxDropdownHeight / props.itemHeight) + 4)

    // Resolve selections in the first window without reading the whole list.
    // Keep option references so a label change only invalidates its consumers.
    const indexOptions = (limit: number) => {
      const map = new Map<FsusSelectPrimitive, FsusSelectOption>()
      let count = 0
      for (const option of allOptions.value) {
        const key = option.value
        if (!map.has(key)) map.set(key, option)
        if (++count >= limit) break
      }
      return map
    }
    const firstOptions = computed(() => indexOptions(windowSize.value))
    const optionIndex = computed(() => indexOptions(Infinity))

    const searchableOptions = computed(() => {
      const allowCreate = props.allowCreate
      if (props.remote || !(props.filterable || allowCreate)) return null
      const all = allOptions.value
      const indexed = new Array<SearchableOption>(all.length)
      const exactValues = allowCreate ? new Set<string>() : null
      for (let i = 0; i < all.length; i += 1) {
        const opt = all[i]!
        indexed[i] = { opt, lowerLabel: opt.label.toLowerCase() }
        if (exactValues) exactValues.add(String(opt.value).toLowerCase())
      }
      return {
        indexed,
        exactValues,
        previous: null as { query: string; matches: SearchableOption[] } | null,
      }
    })

    const filteredOptions = computed<FsusSelectOption[]>(() => {
      const rawQuery = query.value.trim()
      const q = rawQuery.toLowerCase()
      const all = allOptions.value
      if (props.remote || !q) {
        if (props.allowCreate && rawQuery) {
          let hasExact = false
          for (let i = 0; i < all.length; i += 1) {
            const o = all[i]!
            if (o.label.toLowerCase() === q || String(o.value).toLowerCase() === q) {
              hasExact = true
              break
            }
          }
          if (!hasExact) {
            return [{ value: rawQuery, label: rawQuery, created: true }, ...all]
          }
        }
        return all
      }

      const index = searchableOptions.value
      const matched: FsusSelectOption[] = []
      let hasExact = index?.exactValues?.has(q) ?? false
      if (index) {
        // A substring refinement can only match labels from the previous result.
        const previous = index.previous
        const candidates = previous && q.includes(previous.query) ? previous.matches : index.indexed
        // Keep a second list only when it makes the next scan substantially smaller.
        const matchLimit = Math.floor(index.indexed.length / 8)
        let matches: SearchableOption[] | null = matchLimit > 0 ? [] : null
        for (let i = 0; i < candidates.length; i += 1) {
          const entry = candidates[i]!
          if (entry.lowerLabel.includes(q)) {
            matched.push(entry.opt)
            if (matches) {
              if (matches.length < matchLimit) matches.push(entry)
              else matches = null
            }
            if (!hasExact && index.exactValues && entry.lowerLabel === q) hasExact = true
          }
        }
        index.previous = matches ? { query: q, matches } : null
      }
      if (props.allowCreate && !hasExact) {
        matched.unshift({ value: rawQuery, label: rawQuery, created: true })
      }
      return matched
    })

    const isVirtualized = computed(
      () =>
        (props.options.length > 0 || props.allowCreate) &&
        filteredOptions.value.length > props.virtualThreshold,
    )
    const visibleRange = computed<{ start: number; end: number }>((previous) => {
      const len = filteredOptions.value.length
      if (!isVirtualized.value) {
        if (previous && previous.start === 0 && previous.end === len) return previous
        return { start: 0, end: len }
      }
      const visibleCount = windowSize.value
      const start = Math.max(0, Math.floor(scrollTop.value / props.itemHeight) - 2)
      const end = Math.min(len, start + visibleCount)
      if (previous && previous.start === start && previous.end === end) return previous
      return { start, end }
    })

    const selectedValues = computed<FsusSelectPrimitive[]>(() => {
      if (props.multiple) return Array.isArray(props.modelValue) ? props.modelValue : []
      return props.modelValue !== null && props.modelValue !== undefined
        ? [props.modelValue as FsusSelectPrimitive]
        : []
    })

    const selectedSet = computed(() =>
      selectedValues.value.length > 1 ? new Set(selectedValues.value) : null,
    )

    const isSelected = (val: FsusSelectPrimitive) => {
      const set = selectedSet.value
      if (set !== null) return set.has(val)
      return selectedValues.value.length === 1 && selectedValues.value[0] === val
    }

    const triggerRemoteQuery = (val: string) => {
      if (!props.remote || !props.remoteMethod) return
      if (debounceTimer) clearTimeout(debounceTimer)

      const run = async () => {
        const seq = ++remoteRequestSeq
        internalLoading.value = true
        try {
          await props.remoteMethod!(val)
        } finally {
          if (seq === remoteRequestSeq) {
            internalLoading.value = false
          }
        }
      }

      if (props.remoteDebounce <= 0) {
        void run()
      } else {
        debounceTimer = setTimeout(() => {
          void run()
        }, props.remoteDebounce)
      }
    }

    const config = useFsusConfig()
    const motionAttr = computed(() =>
      config.value.motion?.mode === 'reduced' || config.value.motion?.mode === 'disabled'
        ? config.value.motion.mode
        : undefined,
    )
    const portalMounted = ref(false)

    const setOpen = (next: boolean) => {
      if (isDisabled.value && next) return
      if (open.value === next) return
      if (next) {
        portalMounted.value = true
        nextZIndex()
      }
      open.value = next
      if (!next) {
        query.value = ''
        if (debounceTimer) clearTimeout(debounceTimer)
      }
      emit('visibleChange', next)
    }

    const selectOption = (opt: FsusSelectOption) => {
      if (opt.disabled) return
      if (opt.created) {
        const materialized: FsusSelectOption = { value: opt.value, label: opt.label }
        if (!createdOptions.value.some((o) => o.value === opt.value)) {
          createdOptions.value = [...createdOptions.value, materialized]
        }
        emit('create', opt.value)
        query.value = ''
      }
      if (props.multiple) {
        const removing = isSelected(opt.value)
        const next = removing
          ? selectedValues.value.filter((v) => v !== opt.value)
          : [...selectedValues.value, opt.value]
        emit('update:modelValue', next)
        emit('change', next)
        if (removing) emit('removeTag', opt.value)
      } else {
        emit('update:modelValue', opt.value)
        emit('change', opt.value)
        setOpen(false)
      }
      formItem?.value.notifyTrigger('change')
    }

    const clear = (event: MouseEvent) => {
      event.stopPropagation()
      const empty = props.multiple ? [] : null
      emit('update:modelValue', empty)
      emit('change', empty)
      emit('clear')
      formItem?.value.notifyTrigger('change')
    }

    const onKeydown = (event: KeyboardEvent) => {
      if (isDisabled.value) return
      if (event.key === FSUS_KEY.ARROW_DOWN) {
        event.preventDefault()
        if (!open.value) setOpen(true)
        else activeIndex.value = (activeIndex.value + 1) % Math.max(filteredOptions.value.length, 1)
      } else if (event.key === FSUS_KEY.ARROW_UP) {
        event.preventDefault()
        activeIndex.value =
          (activeIndex.value - 1 + Math.max(filteredOptions.value.length, 1)) %
          Math.max(filteredOptions.value.length, 1)
      } else if (event.key === FSUS_KEY.SPACE || event.key === ' ') {
        if (!open.value) {
          event.preventDefault()
          setOpen(true)
        }
      } else if (event.key === FSUS_KEY.ENTER) {
        event.preventDefault()
        if (!open.value) setOpen(true)
        else {
          const item = filteredOptions.value[activeIndex.value]
          if (item) selectOption(item)
        }
      } else if (event.key === FSUS_KEY.ESCAPE) {
        setOpen(false)
      }
    }

    const { floatingStyle, placement: actualPlacement } = useFloating(triggerRef, dropdownRef, {
      placement: 'bottom-start',
      offsetPx: 6,
      matchWidth: true,
      open,
    })

    useClickOutside(
      computed(() => [triggerRef.value, dropdownRef.value]),
      () => setOpen(false),
      open,
    )
    useEscapeKeydown(() => setOpen(false), open)

    provide(SELECT_KEY, {
      registerOption(opt) {
        const existing = slotOptionMap.get(opt.value)
        if (existing && existing.label === opt.label && existing.disabled === opt.disabled) return
        slotOptionMap.set(opt.value, opt)
        slotOptionsVersion.value += 1
      },
      isSelected,
      selectOption,
    })

    type OptionMemoVNode = VNode & { memo?: unknown[]; cacheIndex?: number }

    const optionMemoCache = new Map<string, OptionMemoVNode>()
    let optionMemoGen = 0

    const renderOptionButton = (
      opt: FsusSelectOption,
      idx: number,
      activeIdx: number,
      virtualized: boolean,
      itemHeight: number,
      gen: number,
      counter: { touched: number },
      selSet: Set<FsusSelectPrimitive> | null,
      hasSingleSel: boolean,
      singleSelVal: FsusSelectPrimitive | undefined,
    ): OptionMemoVNode => {
      const optKey = opt.created
        ? `__create__${String(opt.value)}`
        : typeof opt.value === 'string'
          ? opt.value
          : String(opt.value)
      const selected =
        selSet !== null
          ? selSet.has(opt.value)
          : hasSingleSel && singleSelVal === opt.value
      const isActive = idx === activeIdx
      const labelText = opt.created
        ? formatLocaleText(t('select.create'), { value: opt.label })
        : opt.label
      const virtIdx = virtualized ? idx : 0
      const virtHeight = virtualized ? itemHeight : 0
      const cached = optionMemoCache.get(optKey)
      if (
        cached !== undefined &&
        cached.el != null &&
        (cached.el as Node).isConnected &&
        cached.memo !== undefined &&
        Object.is(cached.memo[0], opt) &&
        Object.is(cached.memo[1], opt.value) &&
        cached.memo[2] === labelText &&
        cached.memo[3] === opt.disabled &&
        cached.memo[4] === opt.created &&
        cached.memo[5] === selected &&
        cached.memo[6] === isActive &&
        cached.memo[7] === virtualized &&
        cached.memo[8] === virtIdx &&
        cached.memo[9] === virtHeight
      ) {
        if (cached.cacheIndex !== gen) {
          cached.cacheIndex = gen
          counter.touched += 1
        }
        return cached
      }
      const style = virtualized
        ? {
            position: 'absolute',
            top: `${idx * itemHeight}px`,
            left: '0',
            right: '0',
            height: `${itemHeight}px`,
          }
        : undefined
      const vnode = h(
        'button',
        {
          key: optKey,
          type: 'button',
          role: 'option',
          class: 'fsus-select__option',
          'aria-selected': selected ? 'true' : 'false',
          'data-selected': selected ? '' : undefined,
          'data-active': isActive ? '' : undefined,
          'data-created': opt.created ? '' : undefined,
          disabled: opt.disabled,
          style,
          onClick: () => selectOption(opt),
        },
        [
          h('span', { class: 'fsus-select__option-label' }, labelText),
          selected ? h(FsusIconCheck, { size: 14 }) : null,
        ],
      ) as OptionMemoVNode
      if (cached === undefined || cached.cacheIndex !== gen) {
        counter.touched += 1
      }
      vnode.memo = [
        opt,
        opt.value,
        labelText,
        opt.disabled,
        opt.created,
        selected,
        isActive,
        virtualized,
        virtIdx,
        virtHeight,
      ]
      vnode.cacheIndex = gen
      optionMemoCache.set(optKey, vnode)
      return vnode
    }

    const renderDefaultSlot = () => slots.default?.()
    let slotListGen = 0

    return () => {
      const hasValue = selectedValues.value.length > 0
      const useDataDrivenList = props.options.length > 0 || props.allowCreate || props.remote
      let defaultSlotVNodes: VNode[] | undefined
      let slotVNodesResolved = false
      const getDefaultSlotVNodes = () => {
        if (!slotVNodesResolved) {
          slotVNodesResolved = true
          defaultSlotVNodes = props.options.length === 0 ? slots.default?.() : undefined
        }
        return defaultSlotVNodes
      }
      let lazySlotLabelMap: Map<FsusSelectPrimitive, string> | null = null
      const resolveLabel = (val: FsusSelectPrimitive) => {
        const mapped = (firstOptions.value.get(val) ?? optionIndex.value.get(val))?.label
        if (mapped !== undefined) return mapped
        if (props.options.length === 0) {
          if (lazySlotLabelMap === null) {
            lazySlotLabelMap = new Map()
            const extracted = extractSlotOptions(getDefaultSlotVNodes())
            for (let i = 0; i < extracted.length; i += 1) {
              const o = extracted[i]!
              if (!lazySlotLabelMap.has(o.value)) lazySlotLabelMap.set(o.value, o.label)
            }
          }
          const slotLabel = lazySlotLabelMap.get(val)
          if (slotLabel !== undefined) return slotLabel
        }
        return String(val)
      }

      if (!useDataDrivenList && slots.default && (slots as { _?: number })._ !== 1) {
        slotListGen += 1
      }

      let renderedOptions: VNode[] | undefined
      if (portalMounted.value && open.value && !isDisabled.value) {
        if (useDataDrivenList) {
          const opts = filteredOptions.value
          if (opts.length === 0) {
            if (optionMemoCache.size > 0) optionMemoCache.clear()
            renderedOptions = [h('div', { class: 'fsus-select__empty' }, t('common.noMatch'))]
          } else {
            const activeIdx = activeIndex.value
            const selSet = selectedSet.value
            const selVals = selectedValues.value
            const hasSingleSel = selSet === null && selVals.length === 1
            const singleSelVal = hasSingleSel ? selVals[0] : undefined
            const gen = (optionMemoGen += 1)
            const counter = { touched: 0 }
            if (isVirtualized.value) {
              const range = visibleRange.value
              const ih = props.itemHeight
              const sliceLen = range.end - range.start
              const children = new Array<VNode>(sliceLen)
              for (let idx = 0; idx < sliceLen; idx += 1) {
                const realIdx = range.start + idx
                children[idx] = renderOptionButton(
                  opts[realIdx]!,
                  realIdx,
                  activeIdx,
                  true,
                  ih,
                  gen,
                  counter,
                  selSet,
                  hasSingleSel,
                  singleSelVal,
                )
              }
              renderedOptions = [
                h(
                  'div',
                  {
                    class: 'fsus-select__virtual-spacer',
                    style: {
                      height: `${opts.length * ih}px`,
                      position: 'relative',
                    },
                  },
                  children,
                ),
              ]
            } else {
              const children = new Array<VNode>(opts.length)
              for (let idx = 0; idx < opts.length; idx += 1) {
                children[idx] = renderOptionButton(
                  opts[idx]!,
                  idx,
                  activeIdx,
                  false,
                  0,
                  gen,
                  counter,
                  selSet,
                  hasSingleSel,
                  singleSelVal,
                )
              }
              renderedOptions = children
            }
            if (optionMemoCache.size > counter.touched) {
              for (const [k, v] of optionMemoCache) {
                if (v.cacheIndex !== gen) optionMemoCache.delete(k)
              }
            }
          }
        } else {
          if (optionMemoCache.size > 0) optionMemoCache.clear()
          renderedOptions = slots.default
            ? [h(FsusSelectSlotList, { renderSlot: renderDefaultSlot, slotGen: slotListGen })]
            : undefined
        }
      } else if (optionMemoCache.size > 0) {
        optionMemoCache.clear()
      }

      const visibleChips =
        props.multiple && props.collapseTags
          ? selectedValues.value.slice(0, Math.max(1, props.maxCollapseTags))
          : selectedValues.value
      const hiddenChipCount =
        props.multiple && props.collapseTags
          ? Math.max(0, selectedValues.value.length - visibleChips.length)
          : 0

      const comboboxId = (attrs.id as string | undefined) ?? formItem?.value.id
      const hasExplicitAriaName = Boolean(attrs['aria-label'] || attrs['aria-labelledby'])
      const ariaLabelledBy =
        (attrs['aria-labelledby'] as string | undefined) ??
        (!hasExplicitAriaName && formItem?.value.hasLabel ? formItem.value.labelId : undefined)
      const ariaInvalid =
        attrs['aria-invalid'] !== undefined
          ? (attrs['aria-invalid'] as string | boolean)
          : formItem?.value.invalid
            ? 'true'
            : undefined
      const explicitDescribedBy = attrs['aria-describedby']
      const errorId = formItem?.value.invalid ? formItem.value.errorId : undefined
      let ariaDescribedBy: string | undefined
      if (typeof explicitDescribedBy === 'string') {
        const trimmed = explicitDescribedBy.trim()
        if (!trimmed) {
          ariaDescribedBy = errorId
        } else if (!errorId) {
          ariaDescribedBy = trimmed
        } else {
          const parts = trimmed.split(/\s+/u)
          ariaDescribedBy = parts.includes(errorId) ? trimmed : `${trimmed} ${errorId}`
        }
      } else {
        ariaDescribedBy = errorId
      }

      return h(
        'div',
        {
          ...attrs,
          id: comboboxId,
          ref: triggerRef,
          class: ['fsus-select', attrs.class],
          role: 'combobox',
          tabindex: isDisabled.value ? -1 : 0,
          'aria-expanded': open.value ? 'true' : 'false',
          'aria-disabled': isDisabled.value ? 'true' : undefined,
          'aria-labelledby': ariaLabelledBy,
          'aria-invalid': ariaInvalid,
          'aria-describedby': ariaDescribedBy,
          'data-size': resolvedSize.value,
          'data-open': open.value ? '' : undefined,
          'data-disabled': isDisabled.value ? '' : undefined,
          'data-invalid': formItem?.value.invalid ? '' : undefined,
          'data-fsus-motion': motionAttr.value,
          onClick: (e: MouseEvent) => {
            const target = e.target as Node | null
            if (
              target &&
              (dropdownRef.value?.contains(target) ||
                (target instanceof Element && target.closest('.fsus-select__dropdown')))
            ) {
              return
            }
            setOpen(!open.value)
          },
          onKeydown: (e: KeyboardEvent) => {
            const target = e.target as Node | null
            if (
              target &&
              (dropdownRef.value?.contains(target) ||
                (target instanceof Element && target.closest('.fsus-select__dropdown')))
            ) {
              return
            }
            onKeydown(e)
          },
        },
        [
          h('div', { class: 'fsus-select__selection' }, [
            props.multiple && hasValue
              ? [
                  ...visibleChips.map((val) => {
                    const label = resolveLabel(val)
                    return h('span', { key: String(val), class: 'fsus-select__chip' }, [
                      h('span', label),
                      h(
                        'button',
                        {
                          type: 'button',
                          class: 'fsus-select__chip-close',
                          'aria-label': `Remove ${label}`,
                          onClick: (e: MouseEvent) => {
                            e.stopPropagation()
                            selectOption({ value: val, label })
                          },
                        },
                        [h(FsusIconClose, { size: 10 })],
                      ),
                    ])
                  }),
                  hiddenChipCount > 0
                    ? h('span', { class: 'fsus-select__chip fsus-select__chip--collapse' }, `+${hiddenChipCount}`)
                    : null,
                ]
              : hasValue
                ? h('span', { class: 'fsus-select__value' }, resolveLabel(selectedValues.value[0]!))
                : h(
                    'span',
                    { class: 'fsus-select__placeholder' },
                    props.placeholder ?? t('common.selectPlaceholder'),
                  ),
          ]),
          h('span', { class: 'fsus-select__suffix' }, [
            props.clearable && hasValue && !isDisabled.value
              ? h(
                  'button',
                  {
                    type: 'button',
                    class: 'fsus-select__clear',
                    'aria-label': t('common.clear'),
                    onClick: clear,
                  },
                  [h(FsusIconCircleClose, { size: 14 })],
                )
              : null,
            h(FsusIconArrowDown, { size: 14, class: 'fsus-select__chevron' }),
          ]),
          portalMounted.value
            ? h(Teleport as any, { to: 'body', disabled: !props.teleported }, [
                h(
                  Transition,
                  {
                    name: 'fsus-floating',
                    appear: true,
                    onAfterLeave: () => {
                      if (!open.value || isDisabled.value) portalMounted.value = false
                    },
                  },
                  () =>
                    open.value && !isDisabled.value
                      ? h(
                          'div',
                          {
                            ref: dropdownRef,
                            class: 'fsus-select__dropdown',
                            role: 'listbox',
                            'aria-multiselectable': props.multiple ? 'true' : undefined,
                            'data-placement': actualPlacement.value,
                            'data-fsus-motion': motionAttr.value,
                            style: { ...floatingStyle.value, zIndex: currentZIndex.value },
                            onClick: stopEventPropagation,
                          },
                          [
                            showSearch.value
                              ? h('div', { class: 'fsus-select__search' }, [
                                  h('input', {
                                    type: 'search',
                                    class: 'fsus-select__search-input',
                                    value: query.value,
                                    placeholder: t('common.search'),
                                    onInput: (e: Event) => {
                                      const val = (e.target as HTMLInputElement).value
                                      query.value = val
                                      activeIndex.value = 0
                                      triggerRemoteQuery(val)
                                    },
                                    onKeydown,
                                  }),
                                ])
                              : null,
                            isLoading.value
                              ? h('div', { class: 'fsus-select__empty' }, t('common.loading'))
                              : h(
                                  'div',
                                  {
                                    class: 'fsus-select__list',
                                    style: { maxHeight: `${props.maxDropdownHeight}px` },
                                    onScrollPassive: (e: Event) => {
                                      scrollTop.value = (e.target as HTMLElement).scrollTop
                                    },
                                  },
                                  renderedOptions,
                                ),
                          ],
                        )
                      : null,
                ),
              ])
            : null,
        ],
      )
    }
  },
})
