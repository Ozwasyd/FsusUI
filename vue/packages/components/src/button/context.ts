import type { ComputedRef, InjectionKey } from 'vue'
import type { FsusSize, FsusTone, FsusVariant } from '@fsusui/core'

export interface FsusButtonGroupContext {
  size?: FsusSize
  variant?: FsusVariant
  tone?: FsusTone
  disabled?: boolean
}

export const FSUS_BUTTON_GROUP_KEY: InjectionKey<ComputedRef<FsusButtonGroupContext>> =
  Symbol('fsus-button-group')
