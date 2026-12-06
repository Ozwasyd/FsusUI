import {
  computed,
  defineComponent,
  h,
  ref,
  shallowRef,
  Teleport,
  Transition,
  watch,
  type PropType,
} from 'vue'
import {
  useClickOutside,
  useEscapeKeydown,
  useFloating,
  useFsusConfig,
  useFsusLocale,
  useFsusZIndex,
  type FsusSize,
} from '@fsusui/core'
import { FsusIcon } from '@fsusui/icons'

export interface FsusCascaderOption {
  value: string | number
  label: string
  disabled?: boolean
  leaf?: boolean
  children?: FsusCascaderOption[]
}

export type FsusCascaderPath = Array<string | number>
export type FsusCascaderValue = FsusCascaderPath | FsusCascaderPath[]

const pathKey = (path: FsusCascaderPath): string => {
  const len = path.length
  if (len === 0) return ''
  if (len === 1) return String(path[0])
  if (len === 2) return `${String(path[0])}\u0000${String(path[1])}`
  let out = String(path[0])
  for (let i = 1; i < len; i += 1) {
    out += `\u0000${String(path[i])}`
  }
  return out
}

const isMultiPaths = (val: FsusCascaderValue): val is FsusCascaderPath[] =>
  Array.isArray(val) && val.length > 0 && Array.isArray(val[0])

export const FsusCascaderPanel = defineComponent({
  name: 'FsusCascaderPanel',
  props: {
    modelValue: { type: Array as PropType<FsusCascaderValue>, default: () => [] },
    options: { type: Array as PropType<FsusCascaderOption[]>, default: () => [] },
    multiple: { type: Boolean, default: false },
    checkStrictly: { type: Boolean, default: false },
    lazy: { type: Boolean, default: false },
    lazyLoad: {
      type: Function as PropType<
        (node: FsusCascaderOption, level: number) => Promise<FsusCascaderOption[]> | FsusCascaderOption[]
      >,
      default: undefined,
    },
  },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit }) {
    const initialPath: FsusCascaderPath = props.multiple
      ? []
      : isMultiPaths(props.modelValue)
        ? (props.modelValue[0] ?? [])
        : ([...props.modelValue] as FsusCascaderPath)

    const activePath = shallowRef<FsusCascaderPath>(initialPath)
    const lazyChildrenMap = new Map<string, FsusCascaderOption[]>()
    const lazyVersion = ref(0)
    const loadingKeys = shallowRef<Set<string>>(new Set())

    const getChildrenByKey = (opt: FsusCascaderOption, k: string): FsusCascaderOption[] => {
      const lazy = lazyChildrenMap.get(k)
      if (lazy !== undefined) return lazy
      return opt.children ?? []
    }

    const isLeafOptionByKey = (opt: FsusCascaderOption, k: string): boolean => {
      if (opt.leaf === true) return true
      const kids = getChildrenByKey(opt, k)
      if (kids.length > 0) return false
      if (props.lazy && props.lazyLoad && !lazyChildrenMap.has(k)) {
        return false
      }
      return true
    }

    const selectedMultiPaths = computed<FsusCascaderPath[]>(() => {
      if (!props.multiple) return []
      return (props.modelValue as FsusCascaderPath[]).filter(Array.isArray)
    })

    const selectedMultiSet = computed(() => {
      const set = new Set<string>()
      const paths = selectedMultiPaths.value
      for (let i = 0; i < paths.length; i += 1) {
        set.add(pathKey(paths[i]!))
      }
      return set
    })

    const singleModelKey = computed(() =>
      !props.multiple && !isMultiPaths(props.modelValue)
        ? pathKey(props.modelValue as FsusCascaderPath)
        : null,
    )

    const columns = computed<
      Array<{ options: FsusCascaderOption[]; parentPath: FsusCascaderPath; parentKey: string }>
    >(() => {
      void lazyVersion.value
      const cols: Array<{
        options: FsusCascaderOption[]
        parentPath: FsusCascaderPath
        parentKey: string
      }> = [{ options: props.options, parentPath: [], parentKey: '' }]
      let current = props.options
      const walked: FsusCascaderPath = []
      let walkedKey = ''
      const active = activePath.value
      for (let i = 0; i < active.length; i += 1) {
        const val = active[i]!
        let found: FsusCascaderOption | undefined
        for (let j = 0; j < current.length; j += 1) {
          if (current[j]!.value === val) {
            found = current[j]
            break
          }
        }
        if (!found) break
        walked.push(found.value)
        walkedKey = walkedKey ? `${walkedKey}\u0000${String(found.value)}` : String(found.value)
        const kids = getChildrenByKey(found, walkedKey)
        if (kids.length === 0) break
        cols.push({ options: kids, parentPath: walked.slice(), parentKey: walkedKey })
        current = kids
      }
      return cols
    })

    const toggleMultiPath = (fullPath: FsusCascaderPath, precomputedKey?: string) => {
      const k = precomputedKey ?? pathKey(fullPath)
      const exists = selectedMultiSet.value.has(k)
      const next = exists
        ? selectedMultiPaths.value.filter((p) => pathKey(p) !== k)
        : [...selectedMultiPaths.value, fullPath]
      emit('update:modelValue', next)
      emit('change', next)
    }

    const expandOrSelect = async (level: number, option: FsusCascaderOption) => {
      if (option.disabled) return
      const nextPath = [...activePath.value.slice(0, level), option.value]
      activePath.value = nextPath
      const k = pathKey(nextPath)

      if (
        props.lazy &&
        props.lazyLoad &&
        !option.leaf &&
        !lazyChildrenMap.has(k) &&
        !option.children?.length
      ) {
        const loading = new Set(loadingKeys.value)
        loading.add(k)
        loadingKeys.value = loading
        try {
          const loaded = await props.lazyLoad(option, level)
          lazyChildrenMap.set(k, Array.isArray(loaded) ? loaded : [])
          lazyVersion.value += 1
        } finally {
          const done = new Set(loadingKeys.value)
          done.delete(k)
          loadingKeys.value = done
        }
      }

      const leaf = isLeafOptionByKey(option, k)
      if (props.multiple) {
        if (leaf) toggleMultiPath(nextPath, k)
      } else if (leaf) {
        emit('update:modelValue', nextPath)
        emit('change', nextPath)
      }
    }

    return () => {
      void lazyVersion.value
      const singleKey = singleModelKey.value
      const multiSet = props.multiple ? selectedMultiSet.value : null
      const active = activePath.value
      const loading = loadingKeys.value
      const hasLoading = loading.size > 0
      return h(
        'div',
        { class: 'fsus-cascader-panel' },
        columns.value.map((col, level) => {
          const activeAtLevel = active[level]
          const parentKey = col.parentKey
          return h(
            'div',
            { key: level, class: 'fsus-cascader-panel__col', role: 'listbox' },
            col.options.map((opt) => {
              const valStr = String(opt.value)
              const k = parentKey ? `${parentKey}\u0000${valStr}` : valStr
              const leaf = isLeafOptionByKey(opt, k)
              const isExpanded = activeAtLevel === opt.value
              const isMultiChecked = multiSet !== null && multiSet.has(k)
              const isSingleChecked = singleKey !== null && singleKey === k
              const isLoading = hasLoading && loading.has(k)
              const canDirectlyCheck = !opt.disabled && (props.checkStrictly || leaf)
              const selected = isExpanded || isMultiChecked || isSingleChecked

              return h(
                'div',
                {
                  key: valStr,
                  role: 'option',
                  class: 'fsus-cascader-panel__item',
                  'aria-selected': selected ? 'true' : 'false',
                  'data-selected': selected ? '' : undefined,
                  'data-disabled': opt.disabled ? '' : undefined,
                  onClick: () => void expandOrSelect(level, opt),
                },
                [
                  props.multiple && canDirectlyCheck
                    ? h('input', {
                        type: 'checkbox',
                        class: 'fsus-cascader-panel__check',
                        checked: isMultiChecked,
                        disabled: opt.disabled,
                        'aria-label': opt.label,
                        onClick: (e: MouseEvent) => e.stopPropagation(),
                        onChange: () => toggleMultiPath([...col.parentPath, opt.value], k),
                      })
                    : !props.multiple && props.checkStrictly && !opt.disabled
                      ? h('input', {
                          type: 'radio',
                          class: 'fsus-cascader-panel__radio',
                          checked: isSingleChecked,
                          disabled: opt.disabled,
                          'aria-label': opt.label,
                          onClick: (e: MouseEvent) => e.stopPropagation(),
                          onChange: () => {
                            const fullPath = [...col.parentPath, opt.value]
                            activePath.value = fullPath
                            emit('update:modelValue', fullPath)
                            emit('change', fullPath)
                          },
                        })
                      : null,
                  h('span', { class: 'fsus-cascader-panel__label' }, opt.label),
                  isLoading
                    ? h(FsusIcon, { name: 'loading', size: 12, spin: true })
                    : !leaf
                      ? h(FsusIcon, { name: 'arrow-right', size: 12 })
                      : null,
                ],
              )
            }),
          )
        }),
      )
    }
  },
})

export const FsusCascader = defineComponent({
  name: 'FsusCascader',
  props: {
    modelValue: { type: Array as PropType<FsusCascaderValue>, default: () => [] },
    options: { type: Array as PropType<FsusCascaderOption[]>, default: () => [] },
    placeholder: { type: String, default: undefined },
    separator: { type: String, default: ' / ' },
    clearable: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false },
    multiple: { type: Boolean, default: false },
    collapseTags: { type: Boolean, default: false },
    maxCollapseTags: { type: Number, default: 1 },
    filterable: { type: Boolean, default: false },
    checkStrictly: { type: Boolean, default: false },
    lazy: { type: Boolean, default: false },
    lazyLoad: {
      type: Function as PropType<
        (node: FsusCascaderOption, level: number) => Promise<FsusCascaderOption[]> | FsusCascaderOption[]
      >,
      default: undefined,
    },
    size: { type: String as PropType<FsusSize>, default: 'md' },
    teleported: { type: Boolean, default: true },
  },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit }) {
    const { t } = useFsusLocale()
    const config = useFsusConfig()
    const motionAttr = computed(() =>
      config.value.motion?.mode === 'reduced' || config.value.motion?.mode === 'disabled'
        ? config.value.motion.mode
        : undefined,
    )
    const open = ref(false)
    const portalMounted = ref(false)
    const query = ref('')
    const triggerRef = ref<HTMLElement | null>(null)
    const floatRef = ref<HTMLElement | null>(null)
    const { currentZIndex, nextZIndex } = useFsusZIndex()

    watch(
      [open, () => props.disabled],
      ([isOpen, isDisabled]) => {
        if (isOpen && !isDisabled) portalMounted.value = true
      },
      { flush: 'sync' },
    )

    const formatPathLabel = (path: FsusCascaderPath): string => {
      const labels: string[] = []
      let current = props.options
      for (const val of path) {
        const found = current.find((o) => o.value === val)
        if (!found) {
          labels.push(String(val))
          current = []
        } else {
          labels.push(found.label)
          current = found.children ?? []
        }
      }
      return labels.join(props.separator)
    }

    const multiPaths = computed<FsusCascaderPath[]>(() =>
      props.multiple ? (props.modelValue as FsusCascaderPath[]).filter(Array.isArray) : [],
    )

    const multiPathKeySet = computed(() => {
      const set = new Set<string>()
      const paths = multiPaths.value
      for (let i = 0; i < paths.length; i += 1) {
        set.add(pathKey(paths[i]!))
      }
      return set
    })

    const singleModelKey = computed(() =>
      props.multiple ? '' : pathKey(props.modelValue as FsusCascaderPath),
    )

    const displayLabel = computed(() =>
      props.multiple ? '' : formatPathLabel(props.modelValue as FsusCascaderPath),
    )

    // Pre-flatten all selectable paths once per options/checkStrictly/separator change
    const allFlattenedEntries = computed(() => {
      if (!props.filterable) return []
      const out: Array<{
        key: string
        path: FsusCascaderPath
        label: string
        lowerLabel: string
        disabled: boolean
      }> = []
      const pPath: FsusCascaderPath = []
      const pLabels: string[] = []
      const sep = props.separator
      const strictly = props.checkStrictly
      const walk = (opts: FsusCascaderOption[], parentDisabled: boolean) => {
        for (let i = 0; i < opts.length; i += 1) {
          const opt = opts[i]!
          pPath.push(opt.value)
          pLabels.push(opt.label)
          const isDis = parentDisabled || Boolean(opt.disabled)
          const hasKids = Boolean(opt.children?.length)
          if (strictly || !hasKids) {
            const fullLabel = pLabels.join(sep)
            const pathCopy = pPath.slice()
            out.push({
              key: pathKey(pathCopy),
              path: pathCopy,
              label: fullLabel,
              lowerLabel: fullLabel.toLowerCase(),
              disabled: isDis,
            })
          }
          if (hasKids) walk(opt.children!, isDis)
          pPath.pop()
          pLabels.pop()
        }
      }
      walk(props.options, false)
      return out
    })

    const flatSuggestions = computed(() => {
      const q = query.value.trim().toLowerCase()
      if (!props.filterable || !q) return []
      const entries = allFlattenedEntries.value
      const out: Array<{ key: string; path: FsusCascaderPath; label: string; disabled: boolean }> = []
      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i]!
        if (entry.lowerLabel.includes(q)) {
          out.push(entry)
        }
      }
      return out
    })

    const selectSuggestion = (path: FsusCascaderPath, precomputedKey?: string) => {
      if (props.multiple) {
        const k = precomputedKey ?? pathKey(path)
        const exists = multiPathKeySet.value.has(k)
        const next = exists
          ? multiPaths.value.filter((p) => pathKey(p) !== k)
          : [...multiPaths.value, path]
        emit('update:modelValue', next)
        emit('change', next)
      } else {
        emit('update:modelValue', path)
        emit('change', path)
        open.value = false
      }
      query.value = ''
    }

    const removeMultiPath = (path: FsusCascaderPath, e: MouseEvent) => {
      e.stopPropagation()
      const k = pathKey(path)
      const next = multiPaths.value.filter((p) => pathKey(p) !== k)
      emit('update:modelValue', next)
      emit('change', next)
    }

    const { floatingStyle, placement: actualPlacement } = useFloating(triggerRef, floatRef, {
      placement: 'bottom-start',
      offsetPx: 6,
      open,
    })

    useClickOutside(
      computed(() => [triggerRef.value, floatRef.value]),
      () => {
        open.value = false
        query.value = ''
      },
      open,
    )
    useEscapeKeydown(() => {
      open.value = false
      query.value = ''
    }, open)

    return () => {
      const hasValue = props.multiple
        ? multiPaths.value.length > 0
        : (props.modelValue as FsusCascaderPath).length > 0
      const visibleTags =
        props.multiple && props.collapseTags
          ? multiPaths.value.slice(0, Math.max(1, props.maxCollapseTags))
          : multiPaths.value
      const hiddenTagCount =
        props.multiple && props.collapseTags
          ? Math.max(0, multiPaths.value.length - visibleTags.length)
          : 0

      return [
        h(
          'div',
          {
            ref: triggerRef,
            class: 'fsus-select fsus-cascader',
            role: 'combobox',
            tabindex: props.disabled ? -1 : 0,
            'aria-expanded': open.value ? 'true' : 'false',
            'data-size': props.size,
            'data-open': open.value ? '' : undefined,
            'data-disabled': props.disabled ? '' : undefined,
            'data-fsus-motion': motionAttr.value,
            onClick: () => {
              if (props.disabled) return
              if (!open.value) nextZIndex()
              open.value = !open.value
            },
          },
          [
            h('div', { class: 'fsus-select__selection' }, [
              props.multiple && hasValue
                ? [
                    ...visibleTags.map((p) => {
                      const label = formatPathLabel(p)
                      return h('span', { key: pathKey(p), class: 'fsus-select__chip' }, [
                        h('span', label),
                        h(
                          'button',
                          {
                            type: 'button',
                            class: 'fsus-select__chip-close',
                            'aria-label': `Remove ${label}`,
                            onClick: (e: MouseEvent) => removeMultiPath(p, e),
                          },
                          [h(FsusIcon, { name: 'close', size: 10 })],
                        ),
                      ])
                    }),
                    hiddenTagCount > 0
                      ? h('span', { class: 'fsus-select__chip fsus-select__chip--collapse' }, `+${hiddenTagCount}`)
                      : null,
                  ]
                : displayLabel.value
                  ? h('span', { class: 'fsus-select__value' }, displayLabel.value)
                  : h(
                      'span',
                      { class: 'fsus-select__placeholder' },
                      props.placeholder ?? t('common.selectPlaceholder'),
                    ),
            ]),
            h('span', { class: 'fsus-select__suffix' }, [
              props.clearable && hasValue && !props.disabled
                ? h(
                    'button',
                    {
                      type: 'button',
                      class: 'fsus-select__clear',
                      'aria-label': t('common.clear'),
                      onClick: (e: MouseEvent) => {
                        e.stopPropagation()
                        emit('update:modelValue', [])
                        emit('change', [])
                      },
                    },
                    [h(FsusIcon, { name: 'circle-close', size: 14 })],
                  )
                : null,
              h(FsusIcon, { name: 'arrow-down', size: 14, class: 'fsus-select__chevron' }),
            ]),
          ],
        ),
        portalMounted.value
          ? h(Teleport as any, { to: 'body', disabled: !props.teleported }, [
              h(
                Transition,
                {
                  name: 'fsus-floating',
                  appear: true,
                  onAfterLeave: () => {
                    if (!open.value || props.disabled) portalMounted.value = false
                  },
                },
                () =>
                  open.value && !props.disabled
                    ? h(
                        'div',
                        {
                          ref: floatRef,
                          class: 'fsus-select__dropdown fsus-cascader__dropdown',
                          'data-placement': actualPlacement.value,
                          'data-fsus-motion': motionAttr.value,
                          style: { ...floatingStyle.value, zIndex: currentZIndex.value },
                        },
                        [
                          props.filterable
                            ? h('div', { class: 'fsus-select__search' }, [
                                h('input', {
                                  type: 'search',
                                  class: 'fsus-select__search-input',
                                  value: query.value,
                                  placeholder: t('common.search'),
                                  onInput: (e: Event) => {
                                    query.value = (e.target as HTMLInputElement).value
                                  },
                                }),
                              ])
                            : null,
                          props.filterable && query.value.trim()
                            ? h(
                                'div',
                                { class: 'fsus-cascader__suggestions', role: 'listbox' },
                                flatSuggestions.value.length === 0
                                  ? [h('div', { class: 'fsus-select__empty' }, t('common.noMatch'))]
                                  : flatSuggestions.value.map((s) => {
                                      const k = s.key
                                      const selected = props.multiple
                                        ? multiPathKeySet.value.has(k)
                                        : singleModelKey.value === k
                                      return h(
                                        'button',
                                        {
                                          key: k,
                                          type: 'button',
                                          role: 'option',
                                          class: 'fsus-select__option',
                                          disabled: s.disabled,
                                          'aria-selected': selected ? 'true' : 'false',
                                          'data-selected': selected ? '' : undefined,
                                          onClick: () => !s.disabled && selectSuggestion(s.path, k),
                                        },
                                        [
                                          h('span', { class: 'fsus-select__option-label' }, s.label),
                                          selected ? h(FsusIcon, { name: 'check', size: 14 }) : null,
                                        ],
                                      )
                                    }),
                              )
                            : h(FsusCascaderPanel, {
                                modelValue: props.modelValue,
                                options: props.options,
                                multiple: props.multiple,
                                checkStrictly: props.checkStrictly,
                                lazy: props.lazy,
                                lazyLoad: props.lazyLoad,
                                'onUpdate:modelValue': (val: FsusCascaderValue) => {
                                  emit('update:modelValue', val)
                                  emit('change', val)
                                  if (!props.multiple && !props.checkStrictly) open.value = false
                                },
                              }),
                        ],
                      )
                    : null,
              ),
            ])
          : null,
      ]
    }
  },
})
