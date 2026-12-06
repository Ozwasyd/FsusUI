<script setup lang="ts">
import { provide, shallowRef, type ComputedRef } from 'vue'
import {
  createFsusError,
  fsusErr,
  fsusOk,
  useFsusSize,
  type FsusResult,
  type FsusSize,
  type FsusValidationRule,
} from '@fsusui/core'
import { FSUS_FORM_KEY, type FsusFormContext, type FsusFormItemInstance } from './context'

defineOptions({ name: 'FsusForm' })

export interface FsusFormProps {
  model?: Record<string, any>
  rules?: Record<string, FsusValidationRule | FsusValidationRule[]>
  size?: FsusSize
  disabled?: boolean
  inline?: boolean
  labelPosition?: 'top' | 'left' | 'right'
  labelWidth?: string | number
}

const {
  model,
  rules,
  size,
  disabled = false,
  inline = false,
  labelPosition = 'top',
  labelWidth,
} = defineProps<FsusFormProps>()

const emit = defineEmits<{ submit: [event: SubmitEvent] }>()

const resolvedSize = useFsusSize(() => size)
const fields = new Set<FsusFormItemInstance>()

const registerField = (field: FsusFormItemInstance) => fields.add(field)
const unregisterField = (field: FsusFormItemInstance) => fields.delete(field)

const formContext: FsusFormContext = {
  get model() {
    return model
  },
  get rules() {
    return rules
  },
  get size() {
    return resolvedSize.value
  },
  get disabled() {
    return disabled
  },
  get labelPosition() {
    return labelPosition
  },
  get labelWidth() {
    return labelWidth
  },
  registerField,
  unregisterField,
}

provide(FSUS_FORM_KEY, shallowRef(formContext) as unknown as ComputedRef<FsusFormContext>)

const validate = async (props?: string[]): Promise<FsusResult<true>> => {
  const propSet = props ? new Set(props) : null
  const targets: FsusFormItemInstance[] = []
  for (const f of fields) {
    if (!propSet || (f.prop && propSet.has(f.prop))) targets.push(f)
  }
  const results = await Promise.all(targets.map((field) => field.validate('submit')))
  const errors: string[] = []
  for (let i = 0; i < results.length; i += 1) {
    const res = results[i]!
    if (!res.valid) errors.push(res.message)
  }
  if (errors.length > 0) {
    return fsusErr(createFsusError('validation', errors[0]!, { details: errors.join('; ') }))
  }
  return fsusOk(true)
}

const resetFields = (props?: string[]) => {
  const propSet = props ? new Set(props) : null
  for (const field of fields) {
    if (!propSet || (field.prop && propSet.has(field.prop))) {
      field.resetField()
    }
  }
}

const clearValidate = (props?: string[]) => {
  const propSet = props ? new Set(props) : null
  for (const field of fields) {
    if (!propSet || (field.prop && propSet.has(field.prop))) {
      field.clearValidate()
    }
  }
}

defineExpose({ validate, resetFields, clearValidate })
</script>

<template>
  <form
    class="fsus-form"
    :data-inline="inline ? '' : undefined"
    :data-label-position="labelPosition"
    :data-size="resolvedSize"
    @submit.prevent="emit('submit', $event as SubmitEvent)"
  >
    <slot />
  </form>
</template>
