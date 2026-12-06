import {
  computed,
  defineComponent,
  h,
  inject,
  provide,
  type ComputedRef,
  type InjectionKey,
  type PropType,
} from 'vue'
import { useFsusSize, type FsusSize } from '@fsusui/core'
import { FsusIcon } from '@fsusui/icons'
import { FSUS_FORM_ITEM_KEY } from '../form/context'

export type FsusCheckboxValue = string | number | boolean

interface CheckboxGroupContext {
  checkedSet: ComputedRef<Set<FsusCheckboxValue>>
  disabled: ComputedRef<boolean>
  size: ComputedRef<FsusSize>
  toggle: (val: FsusCheckboxValue) => void
}

const CHECKBOX_GROUP_KEY: InjectionKey<CheckboxGroupContext> = Symbol('fsus-checkbox-group')

export const FsusCheckboxGroup = defineComponent({
  name: 'FsusCheckboxGroup',
  props: {
    modelValue: { type: Array as PropType<FsusCheckboxValue[]>, default: () => [] },
    disabled: { type: Boolean, default: false },
    size: { type: String as PropType<FsusSize>, default: undefined },
    min: { type: Number, default: undefined },
    max: { type: Number, default: undefined },
  },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit, slots }) {
    const formItem = inject(FSUS_FORM_ITEM_KEY, undefined)
    const resolvedSize = useFsusSize(
      computed(() => props.size),
      computed(() => formItem?.value.size),
    )
    const checkedSet = computed(() => new Set(props.modelValue))

    const toggle = (val: FsusCheckboxValue) => {
      const hasVal = checkedSet.value.has(val)
      if (hasVal) {
        if (props.min !== undefined && props.modelValue.length <= props.min) return
        const current = props.modelValue.slice()
        const idx = current.indexOf(val)
        if (idx >= 0) current.splice(idx, 1)
        emit('update:modelValue', current)
        emit('change', current)
      } else {
        if (props.max !== undefined && props.modelValue.length >= props.max) return
        const current = [...props.modelValue, val]
        emit('update:modelValue', current)
        emit('change', current)
      }
      formItem?.value.notifyTrigger('change')
    }

    provide(CHECKBOX_GROUP_KEY, {
      checkedSet,
      disabled: computed(() => props.disabled || Boolean(formItem?.value.disabled)),
      size: resolvedSize,
      toggle,
    })

    return () =>
      h('div', { class: 'fsus-checkbox-group', role: 'group', 'data-size': resolvedSize.value }, slots.default?.())
  },
})

export const FsusCheckbox = defineComponent({
  name: 'FsusCheckbox',
  props: {
    modelValue: { type: Boolean, default: false },
    value: { type: [String, Number, Boolean] as PropType<FsusCheckboxValue>, default: undefined },
    label: { type: String, default: undefined },
    disabled: { type: Boolean, default: false },
    indeterminate: { type: Boolean, default: false },
    size: { type: String as PropType<FsusSize>, default: undefined },
  },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit, slots }) {
    const group = inject(CHECKBOX_GROUP_KEY, undefined)
    const formItem = inject(FSUS_FORM_ITEM_KEY, undefined)
    const resolvedSize = useFsusSize(
      computed(() => props.size),
      computed(() => group?.size.value ?? formItem?.value.size),
    )
    const isChecked = computed(() =>
      group && props.value !== undefined
        ? group.checkedSet.value.has(props.value)
        : props.modelValue,
    )
    const isDisabled = computed(
      () => props.disabled || Boolean(group?.disabled.value) || Boolean(formItem?.value.disabled),
    )

    const onChange = (event: Event) => {
      if (isDisabled.value) return
      if (group && props.value !== undefined) {
        group.toggle(props.value)
        return
      }
      const next = (event.target as HTMLInputElement).checked
      emit('update:modelValue', next)
      emit('change', next)
      formItem?.value.notifyTrigger('change')
    }

    return () =>
      h(
        'label',
        {
          class: 'fsus-checkbox',
          'data-checked': isChecked.value ? '' : undefined,
          'data-indeterminate': props.indeterminate ? '' : undefined,
          'data-disabled': isDisabled.value ? '' : undefined,
          'data-size': resolvedSize.value,
        },
        [
          h('input', {
            type: 'checkbox',
            class: 'fsus-checkbox__native',
            checked: isChecked.value,
            indeterminate: props.indeterminate,
            disabled: isDisabled.value,
            onChange,
          }),
          h('span', { class: 'fsus-checkbox__box', 'aria-hidden': 'true' }, [
            props.indeterminate
              ? h(FsusIcon, { name: 'minus', size: 12 })
              : isChecked.value
                ? h(FsusIcon, { name: 'check', size: 12 })
                : null,
          ]),
          slots.default || props.label
            ? h('span', { class: 'fsus-checkbox__label' }, slots.default ? slots.default() : props.label)
            : null,
        ],
      )
  },
})

export const FsusCheckboxButton = defineComponent({
  name: 'FsusCheckboxButton',
  props: {
    value: { type: [String, Number, Boolean] as PropType<FsusCheckboxValue>, required: true },
    label: { type: String, default: undefined },
    disabled: { type: Boolean, default: false },
    size: { type: String as PropType<FsusSize>, default: undefined },
  },
  setup(props, { slots }) {
    const group = inject(CHECKBOX_GROUP_KEY, undefined)
    const formItem = inject(FSUS_FORM_ITEM_KEY, undefined)
    const resolvedSize = useFsusSize(
      computed(() => props.size),
      computed(() => group?.size.value ?? formItem?.value.size),
    )
    const isChecked = computed(() => Boolean(group?.checkedSet.value.has(props.value)))
    const isDisabled = computed(
      () => props.disabled || Boolean(group?.disabled.value) || Boolean(formItem?.value.disabled),
    )
    return () =>
      h(
        'button',
        {
          type: 'button',
          class: 'fsus-checkbox-button',
          'aria-pressed': isChecked.value ? 'true' : 'false',
          'data-checked': isChecked.value ? '' : undefined,
          'data-disabled': isDisabled.value ? '' : undefined,
          'data-size': resolvedSize.value,
          disabled: isDisabled.value,
          onClick: () => !isDisabled.value && group?.toggle(props.value),
        },
        slots.default ? slots.default() : (props.label ?? String(props.value)),
      )
  },
})
