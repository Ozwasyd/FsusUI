<script setup lang="ts">
import {
  computed,
  inject,
  onBeforeUnmount,
  onMounted,
  provide,
  ref,
  shallowRef,
  useSlots,
  type ComputedRef,
} from 'vue'
import {
  addUnit,
  deepClone,
  ensureArray,
  getByPath,
  setByPath,
  useFsusId,
  useFsusSize,
  validateRules,
  type FsusFieldValidationResult,
  type FsusSize,
  type FsusValidationRule,
  type FsusValidationTrigger,
} from '@fsusui/core'
import {
  FSUS_FORM_ITEM_KEY,
  FSUS_FORM_KEY,
  type FsusFormItemContext,
  type FsusFormItemInstance,
} from './context'

defineOptions({ name: 'FsusFormItem' })

export interface FsusFormItemProps {
  label?: string
  prop?: string
  help?: string
  error?: string
  required?: boolean
  rules?: FsusValidationRule | FsusValidationRule[]
  size?: FsusSize
  labelWidth?: string | number
}

const {
  label,
  prop,
  help,
  error: explicitError,
  required,
  rules,
  size,
  labelWidth,
} = defineProps<FsusFormItemProps>()

const form = inject(FSUS_FORM_KEY, undefined)
const slots = useSlots()
const fieldId = useFsusId('field')
const labelId = `${fieldId}-label`
const errorId = `${fieldId}-error`
const internalError = ref('')
let initialValue: unknown

const hasLabel = computed(() => Boolean(slots.label || label))

const onLabelClick = (event: MouseEvent) => {
  const labelEl = event.currentTarget as HTMLLabelElement | null
  if (!labelEl || labelEl.control || typeof document === 'undefined') return
  const target = document.getElementById(fieldId)
  if (target instanceof HTMLElement && typeof target.focus === 'function') {
    target.focus()
  }
}

const resolvedSize = useFsusSize(
  () => size,
  () => form?.value.size,
)

const EMPTY_RULES: FsusValidationRule[] = []

const rulesMeta = computed<{ readonly rules: FsusValidationRule[]; readonly required: boolean }>(
  () => {
    const rawFormRules = prop ? form?.value.rules?.[prop] : undefined
    const hasForm = rawFormRules !== undefined
    const hasSelf = rules !== undefined
    if (!hasForm && !hasSelf) {
      return required
        ? { rules: [{ required: true }], required: true }
        : { rules: EMPTY_RULES, required: false }
    }
    const fromForm = hasForm ? ensureArray(rawFormRules) : EMPTY_RULES
    const fromSelf = hasSelf ? ensureArray(rules) : EMPTY_RULES
    const combined: FsusValidationRule[] =
      fromForm.length === 0
        ? fromSelf.slice()
        : fromSelf.length === 0
          ? fromForm.slice()
          : fromForm.concat(fromSelf)
    let hasReqRule = false
    for (let i = 0; i < combined.length; i += 1) {
      if (combined[i]!.required) {
        hasReqRule = true
        break
      }
    }
    if (required && !hasReqRule) {
      combined.unshift({ required: true })
      hasReqRule = true
    }
    return { rules: combined, required: Boolean(required || hasReqRule) }
  },
)

const isRequired = computed(() => rulesMeta.value.required)
const errorMessage = computed(() => explicitError || internalError.value)
const isInvalid = computed(() => Boolean(errorMessage.value))

const validate = async (trigger?: FsusValidationTrigger): Promise<FsusFieldValidationResult> => {
  const list = rulesMeta.value.rules
  if (list.length === 0) {
    internalError.value = ''
    return { valid: true, message: '' }
  }
  const model = form?.value.model ?? {}
  const val = prop ? getByPath(model, prop) : undefined
  const res = await validateRules(list, val, model, label || prop || 'Field', trigger)
  internalError.value = res.valid ? '' : res.message
  return res
}

const clearValidate = () => {
  internalError.value = ''
}

const resetField = () => {
  if (prop && form?.value.model) {
    setByPath(form.value.model, prop, deepClone(initialValue))
  }
  clearValidate()
}

const instance: FsusFormItemInstance = {
  get prop() {
    return prop
  },
  validate,
  clearValidate,
  resetField,
}

onMounted(() => {
  if (prop && form?.value.model) {
    initialValue = deepClone(getByPath(form.value.model, prop))
  }
  form?.value.registerField(instance)
})

onBeforeUnmount(() => {
  form?.value.unregisterField(instance)
})

const notifyTrigger = (t: FsusValidationTrigger) => {
  void validate(t)
}

const formItemContext: FsusFormItemContext = {
  id: fieldId,
  labelId,
  errorId,
  get hasLabel() {
    return hasLabel.value
  },
  get invalid() {
    return isInvalid.value
  },
  get disabled() {
    return Boolean(form?.value.disabled)
  },
  get size() {
    return resolvedSize.value
  },
  notifyTrigger,
}

provide(
  FSUS_FORM_ITEM_KEY,
  shallowRef(formItemContext) as unknown as ComputedRef<FsusFormItemContext>,
)

const labelStyleAttr = computed(() => {
  const w = labelWidth ?? form?.value.labelWidth
  return w !== undefined ? { style: { width: addUnit(w) } } : undefined
})

defineExpose({ validate, clearValidate, resetField })
</script>

<template>
  <div
    class="fsus-form-item"
    :data-invalid="isInvalid ? '' : undefined"
    :data-required="isRequired ? '' : undefined"
    :data-size="resolvedSize"
  >
    <label
      v-if="$slots.label || label"
      :id="labelId"
      :for="fieldId"
      class="fsus-form-item__label"
      v-bind="labelStyleAttr"
      @click="onLabelClick"
    >
      <slot name="label">{{ label }}</slot>
      <span v-if="isRequired" class="fsus-form-item__asterisk" aria-hidden="true">*</span>
    </label>
    <div class="fsus-form-item__content">
      <slot />
      <p v-if="errorMessage" :id="errorId" class="fsus-form-item__error" role="alert">
        {{ errorMessage }}
      </p>
      <p v-else-if="$slots.help || help" class="fsus-form-item__help">
        <slot name="help">{{ help }}</slot>
      </p>
    </div>
  </div>
</template>
