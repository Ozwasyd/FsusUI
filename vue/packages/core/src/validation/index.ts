import { isArray, isFunction, isNil, isNumber, isString } from '../utils'

export type FsusValidationTrigger = 'blur' | 'change' | 'submit'

export interface FsusStandardSchemaIssue {
  readonly message: string
  readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }>
}

export interface FsusStandardSchemaV1<Input = unknown, Output = Input> {
  readonly '~standard': {
    readonly version: 1
    readonly vendor: string
    readonly validate: (
      value: unknown,
    ) =>
      | { readonly value: Output; readonly issues?: undefined }
      | { readonly issues: readonly FsusStandardSchemaIssue[] }
      | Promise<
          | { readonly value: Output; readonly issues?: undefined }
          | { readonly issues: readonly FsusStandardSchemaIssue[] }
        >
  }
}

export interface FsusValidationRule {
  required?: boolean
  message?: string
  trigger?: FsusValidationTrigger | FsusValidationTrigger[]
  min?: number
  max?: number
  len?: number
  pattern?: RegExp
  type?: 'string' | 'number' | 'integer' | 'email' | 'url' | 'array' | 'boolean'
  schema?: FsusStandardSchemaV1
  validator?: (
    value: unknown,
    model: Record<string, unknown>,
  ) => boolean | string | void | Promise<boolean | string | void>
}

export interface FsusFieldValidationResult {
  valid: boolean
  message: string
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const isEmptyValue = (value: unknown): boolean => {
  if (isNil(value)) return true
  if (isString(value)) return value.trim().length === 0
  if (isArray(value)) return value.length === 0
  return false
}

const HAS_URL_CAN_PARSE = typeof URL !== 'undefined' && typeof URL.canParse === 'function'
const VALID_RESULT: FsusFieldValidationResult = { valid: true, message: '' }

const checkType = (value: unknown, type: NonNullable<FsusValidationRule['type']>): boolean => {
  switch (type) {
    case 'string':
      return isString(value)
    case 'number':
      return isNumber(value) || (isString(value) && value.trim() !== '' && !Number.isNaN(Number(value)))
    case 'integer':
      return Number.isInteger(typeof value === 'string' && value.trim() !== '' ? Number(value) : value)
    case 'boolean':
      return typeof value === 'boolean'
    case 'array':
      return Array.isArray(value)
    case 'email':
      return isString(value) && EMAIL_RE.test(value)
    case 'url':
      if (!isString(value)) return false
      if (HAS_URL_CAN_PARSE) return URL.canParse(value)
      try {
        new URL(value)
        return true
      } catch {
        return false
      }
  }
}

export const isStandardSchema = (value: unknown): value is FsusStandardSchemaV1 =>
  Boolean(value && typeof value === 'object' && '~standard' in value)

const validateRuleSyncPart = (
  rule: FsusValidationRule,
  value: unknown,
  empty: boolean,
  fieldLabel: string,
): FsusFieldValidationResult | null => {
  const defaultMsg = rule.message

  if (rule.required && empty) {
    return { valid: false, message: defaultMsg ?? `${fieldLabel} is required` }
  }

  if (empty && !rule.validator && !rule.schema) {
    return VALID_RESULT
  }

  if (rule.type && !checkType(value, rule.type)) {
    return { valid: false, message: defaultMsg ?? `${fieldLabel} must be a valid ${rule.type}` }
  }

  if (rule.len !== undefined || rule.min !== undefined || rule.max !== undefined) {
    const measure =
      isString(value) || isArray(value)
        ? value.length
        : isNumber(value)
          ? value
          : undefined

    if (measure !== undefined) {
      if (rule.len !== undefined && measure !== rule.len) {
        return { valid: false, message: defaultMsg ?? `${fieldLabel} length must be ${rule.len}` }
      }
      if (rule.min !== undefined && measure < rule.min) {
        return { valid: false, message: defaultMsg ?? `${fieldLabel} must be at least ${rule.min}` }
      }
      if (rule.max !== undefined && measure > rule.max) {
        return { valid: false, message: defaultMsg ?? `${fieldLabel} must be at most ${rule.max}` }
      }
    }
  }

  if (rule.pattern && isString(value) && !rule.pattern.test(value)) {
    return { valid: false, message: defaultMsg ?? `${fieldLabel} format is invalid` }
  }

  return null
}

const validateRuleAsyncPart = async (
  rule: FsusValidationRule,
  value: unknown,
  model: Record<string, unknown>,
  fieldLabel: string,
): Promise<FsusFieldValidationResult> => {
  const defaultMsg = rule.message
  if (rule.schema && isStandardSchema(rule.schema)) {
    const out = await rule.schema['~standard'].validate(value)
    if (out.issues && out.issues.length > 0) {
      return { valid: false, message: defaultMsg ?? out.issues[0]!.message }
    }
  }

  if (isFunction(rule.validator)) {
    try {
      const outcome = await rule.validator(value, model)
      if (outcome === false) {
        return { valid: false, message: defaultMsg ?? `${fieldLabel} is invalid` }
      }
      if (isString(outcome) && outcome.length > 0) {
        return { valid: false, message: outcome }
      }
    } catch (err) {
      return {
        valid: false,
        message: err instanceof Error ? err.message : (defaultMsg ?? `${fieldLabel} is invalid`),
      }
    }
  }

  return { valid: true, message: '' }
}

export const validateRule = (
  rule: FsusValidationRule,
  value: unknown,
  model: Record<string, unknown> = {},
  fieldLabel = 'Field',
): Promise<FsusFieldValidationResult> => {
  const syncResult = validateRuleSyncPart(rule, value, isEmptyValue(value), fieldLabel)
  if (syncResult !== null) {
    return Promise.resolve(
      syncResult === VALID_RESULT ? { valid: true, message: '' } : syncResult,
    )
  }
  if (!rule.schema && !rule.validator) {
    return Promise.resolve({ valid: true, message: '' })
  }
  return validateRuleAsyncPart(rule, value, model, fieldLabel)
}

const ruleMatchesTrigger = (
  ruleTrigger: FsusValidationRule['trigger'],
  trigger: FsusValidationTrigger,
): boolean => {
  if (!ruleTrigger) return true
  return Array.isArray(ruleTrigger)
    ? ruleTrigger.includes(trigger)
    : ruleTrigger === trigger
}

export const validateRules = (
  rules: readonly FsusValidationRule[],
  value: unknown,
  model: Record<string, unknown> = {},
  fieldLabel = 'Field',
  trigger?: FsusValidationTrigger,
): Promise<FsusFieldValidationResult> => {
  const len = rules.length
  if (len === 0) return Promise.resolve({ valid: true, message: '' })

  const filterTrigger = trigger && trigger !== 'submit' ? trigger : undefined
  const empty = isEmptyValue(value)

  for (let i = 0; i < len; i += 1) {
    const rule = rules[i]!
    if (filterTrigger && !ruleMatchesTrigger(rule.trigger, filterTrigger)) {
      continue
    }
    const syncResult = validateRuleSyncPart(rule, value, empty, fieldLabel)
    if (syncResult !== null) {
      if (!syncResult.valid) return Promise.resolve(syncResult)
      continue
    }
    if (rule.schema || rule.validator) {
      return (async () => {
        const asyncRes = await validateRuleAsyncPart(rule, value, model, fieldLabel)
        if (!asyncRes.valid) return asyncRes
        for (let j = i + 1; j < len; j += 1) {
          const nextRule = rules[j]!
          if (filterTrigger && !ruleMatchesTrigger(nextRule.trigger, filterTrigger)) {
            continue
          }
          const nextSync = validateRuleSyncPart(nextRule, value, empty, fieldLabel)
          if (nextSync !== null) {
            if (!nextSync.valid) return nextSync
            continue
          }
          if (nextRule.schema || nextRule.validator) {
            const nextAsync = await validateRuleAsyncPart(nextRule, value, model, fieldLabel)
            if (!nextAsync.valid) return nextAsync
          }
        }
        return { valid: true, message: '' }
      })()
    }
  }
  return Promise.resolve({ valid: true, message: '' })
}
