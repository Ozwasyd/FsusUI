import { matchesMarkdownEditorDocument } from './markdown-editor-live-contract'
import type {
  BeforeInputSnapshot,
  MarkdownEditorDocumentIdentity,
  MarkdownEditorHistoryMode,
  MarkdownEditorInputMergeDirection,
  MarkdownEditorSelection,
  MarkdownEditorTransactionOrigin,
} from './markdown-editor-transaction'

export const MARKDOWN_NATIVE_SYNTHETIC_BROWSERS = Object.freeze([
  'chromium',
  'firefox',
  'webkit',
] as const)

export const MARKDOWN_NATIVE_TRACE_LIMIT = 128

export type MarkdownNativeSyntheticBrowser =
  (typeof MARKDOWN_NATIVE_SYNTHETIC_BROWSERS)[number]

export type MarkdownNativePhase =
  | 'idle'
  | 'composing'
  | 'committing'
  | 'aborted'
  | 'draining'

export type MarkdownNativeEventKind =
  | 'compositionstart'
  | 'compositionupdate'
  | 'compositionend'
  | 'beforeinput'
  | 'input'
  | 'paste'
  | 'drop'
  | 'external-reset'
  | 'document-switch'

export type MarkdownNativeAction =
  | 'ignore'
  | 'snapshot'
  | 'dispatch'
  | 'commit'
  | 'undo'
  | 'redo'
  | 'prevent'
  | 'dedup'
  | 'abort'

export type MarkdownNativeRejection =
  | 'composition-active'
  | 'disabled'
  | 'stale-document'
  | 'orphaned-composition'
  | 'native-undo'

export interface MarkdownNativeEventInput {
  readonly browser?: MarkdownNativeSyntheticBrowser
  readonly clipboardIdentity?: string
  readonly currentIdentity?: MarkdownEditorDocumentIdentity
  readonly data?: string | null
  readonly disabled?: boolean
  readonly documentIdentity?: MarkdownEditorDocumentIdentity
  readonly expectedRevision?: number
  readonly inputType?: string
  readonly isComposing?: boolean
  readonly kind: MarkdownNativeEventKind
  readonly origin?: Extract<MarkdownEditorTransactionOrigin, 'paste' | 'drop'>
  readonly previousValue?: string
  readonly revision?: number
  readonly selection?: MarkdownEditorSelection
  readonly value?: string
}

export interface MarkdownNativeEventPlan {
  readonly action: MarkdownNativeAction
  readonly composition: boolean
  readonly freezeSmartInput: boolean
  readonly history: MarkdownEditorHistoryMode
  readonly identity: string | null
  readonly mergeDirection: MarkdownEditorInputMergeDirection
  readonly origin: MarkdownEditorTransactionOrigin
  readonly phase: MarkdownNativePhase
  readonly preventDefault: boolean
  readonly rejected?: MarkdownNativeRejection
  readonly restoreDisplay: boolean
  readonly snapshot?: BeforeInputSnapshot
}

export interface MarkdownNativeTraceEntry {
  readonly action: MarkdownNativeAction
  readonly browser?: MarkdownNativeSyntheticBrowser
  readonly identity: string | null
  readonly inputType?: string
  readonly kind: MarkdownNativeEventKind
  readonly phase: MarkdownNativePhase
  readonly rejected?: MarkdownNativeRejection
  readonly revision?: number
}

export type MarkdownNativeMutationKind =
  | 'timeout-dedup'
  | 'composition-transform'
  | 'native-undo'
  | 'stale-commit'

export interface MarkdownEditorNativeEventMachine {
  apply(event: MarkdownNativeEventInput): MarkdownNativeEventPlan
  readonly composing: boolean
  readonly freezeSmartInput: boolean
  readonly phase: MarkdownNativePhase
  readonly snapshot: BeforeInputSnapshot | undefined
  readonly trace: readonly MarkdownNativeTraceEntry[]
}

const isCompositionInputType = (inputType?: string, isComposing?: boolean) =>
  isComposing === true || inputType === 'insertCompositionText'

const inferOrigin = (
  inputType: string | undefined,
  origin?: Extract<MarkdownEditorTransactionOrigin, 'paste' | 'drop'>,
): MarkdownEditorTransactionOrigin => {
  if (origin) return origin
  if (inputType === 'insertFromPaste') return 'paste'
  if (inputType === 'insertFromDrop') return 'drop'
  return 'input'
}

const mergeDirectionFor = (
  inputType: string | undefined,
  selection?: MarkdownEditorSelection,
): MarkdownEditorInputMergeDirection => {
  if (!selection || selection.start !== selection.end) return 'none'
  if (
    inputType === 'deleteContentBackward' ||
    inputType === 'deleteWordBackward' ||
    inputType === 'deleteSoftLineBackward'
  ) {
    return 'backward'
  }
  if (
    inputType === 'deleteContentForward' ||
    inputType === 'deleteWordForward' ||
    inputType === 'deleteSoftLineForward' ||
    inputType === 'insertText' ||
    inputType === 'insertLineBreak' ||
    inputType === 'insertReplacementText'
  ) {
    return 'forward'
  }
  return 'none'
}

const hashAppendStr = (hash: number, value: string): number => {
  for (let i = 0, len = value.length; i < len; i += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(i), 16777619)
  }
  return hash
}

const hashAppendColon = (hash: number): number =>
  Math.imul(hash ^ 58 /* ':' */, 16777619)

const hashAppendInt = (hash: number, value: number): number => {
  const n = value | 0
  hash = Math.imul(hash ^ (n & 0xffff), 16777619)
  return Math.imul(hash ^ (n >>> 16), 16777619)
}

// 4-slot O(1) cache for independent document-value FNV-1a hashing.
// Separates prefix metadata (kind/revision/selection) from full-document value hashing
// so repeated events over the same document string stay O(1) regardless of document size.
const valHashCacheValue: (string | undefined)[] = [
  undefined,
  undefined,
  undefined,
  undefined,
]
const valHashCacheHash = new Int32Array(4)
let valHashCacheSlot = 0

const hashSliceRange = (hash: number, val: string, start: number, end: number): number => {
  let h = hash
  for (let i = start; i < end; i += 1) {
    h = Math.imul(h ^ val.charCodeAt(i), 16777619)
  }
  return h
}

// O(1)-bounded high-sensitivity document fingerprint for large (>4KB) documents:
// hashes full content for <= 4KB docs, and for huge docs hashes head(512) + tail(512) +
// 1024-char active caret/selection neighborhood + 64 strided 16-char windows across [0..len).
const hashDocumentValueBounded = (
  val: string,
  selStart: number,
  selEnd: number,
): number => {
  const len = val.length
  let h = (2166136261 ^ len) | 0
  if (len <= 4096) {
    return hashSliceRange(h, val, 0, len)
  }
  h = hashSliceRange(h, val, 0, 512)
  h = hashSliceRange(h, val, len - 512, len)
  const clampedStart = selStart < 0 ? 0 : selStart > len ? len : selStart
  const clampedEnd = selEnd < 0 ? 0 : selEnd > len ? len : selEnd
  const winStart = clampedStart > 512 ? clampedStart - 512 : 0
  const winEnd = clampedEnd + 512 < len ? clampedEnd + 512 : len
  h = hashSliceRange(h, val, winStart, winEnd)
  const stride = (len - 1024) >>> 6
  if (stride > 16) {
    for (let s = 0, pos = 512; s < 64 && pos + 16 < len - 512; s += 1, pos += stride) {
      h = hashSliceRange(h, val, pos, pos + 16)
    }
  }
  h ^= h >>> 15
  h = Math.imul(h, 0x85ebca6b)
  h ^= h >>> 13
  return h
}

const getCachedValueHash = (
  val: string,
  selStart: number,
  selEnd: number,
): number => {
  if (val.length <= 4096) {
    for (let s = 0; s < 4; s += 1) {
      if (valHashCacheValue[s] === val) {
        return valHashCacheHash[s]!
      }
    }
    const h = hashDocumentValueBounded(val, selStart, selEnd)
    valHashCacheValue[valHashCacheSlot] = val
    valHashCacheHash[valHashCacheSlot] = h
    valHashCacheSlot = (valHashCacheSlot + 1) & 3
    return h
  }
  return hashDocumentValueBounded(val, selStart, selEnd)
}

export const markdownNativeEventIdentity = (event: MarkdownNativeEventInput) => {
  const selection = event.selection
  let hash = 2166136261 | 0
  hash = hashAppendStr(hash, event.kind)
  hash = hashAppendColon(hash)
  if (event.inputType) hash = hashAppendStr(hash, event.inputType)
  hash = hashAppendColon(hash)
  if (event.data) hash = hashAppendStr(hash, event.data)
  hash = hashAppendColon(hash)
  if (event.clipboardIdentity) hash = hashAppendStr(hash, event.clipboardIdentity)
  hash = hashAppendColon(hash)
  hash = hashAppendInt(hash, event.revision ?? 0)
  hash = hashAppendColon(hash)
  if (selection?.start !== undefined) {
    hash = hashAppendInt(hash, selection.start)
  }
  hash = hashAppendColon(hash)
  if (selection?.end !== undefined) {
    hash = hashAppendInt(hash, selection.end)
  }
  hash = hashAppendColon(hash)

  const val = event.value ?? ''
  if (val.length >= 64) {
    const valHash = getCachedValueHash(
      val,
      selection?.start ?? val.length,
      selection?.end ?? val.length,
    )
    hash = hashAppendInt(hash, valHash)
    hash = hashAppendInt(hash, val.length)
  } else if (val.length > 0) {
    hash = hashAppendStr(hash, val)
  }
  return `native:${(hash >>> 0).toString(36)}`
}

const planOf = (
  action: MarkdownNativeAction,
  phase: MarkdownNativePhase,
  extras: Partial<MarkdownNativeEventPlan> = {},
): MarkdownNativeEventPlan =>
  Object.freeze({
    action,
    composition: extras.composition ?? false,
    freezeSmartInput:
      extras.freezeSmartInput ??
      (phase === 'composing' || phase === 'committing'),
    history: extras.history ?? 'merge',
    identity: extras.identity ?? null,
    mergeDirection: extras.mergeDirection ?? 'none',
    origin: extras.origin ?? 'input',
    phase,
    preventDefault:
      extras.preventDefault ??
      (action === 'prevent' ||
        action === 'undo' ||
        action === 'redo' ||
        action === 'dedup'),
    rejected: extras.rejected,
    restoreDisplay: extras.restoreDisplay ?? action === 'prevent',
    snapshot: extras.snapshot,
  })

const compositionCommit = (phase: MarkdownNativePhase, identity: string) =>
  planOf('commit', phase, {
    composition: true,
    freezeSmartInput: false,
    history: 'separate',
    identity,
  })

export const createMarkdownEditorNativeEventMachine = (
  options: {
    readonly documentIdentity?: MarkdownEditorDocumentIdentity
    readonly revision?: number
  } = {},
): MarkdownEditorNativeEventMachine => {
  let documentIdentity = options.documentIdentity
  let lastClipboardIdentity: string | undefined
  let lastCommitValue: string | undefined
  let lastIdentity: string | null = null
  let phase: MarkdownNativePhase = 'idle'
  let snapshot: BeforeInputSnapshot | undefined
  const trace: MarkdownNativeTraceEntry[] = []

  const plan = (event: MarkdownNativeEventInput): MarkdownNativeEventPlan => {
    let cachedIdentity: string | undefined
    const getIdentity = () =>
      (cachedIdentity ??= markdownNativeEventIdentity(event))

    if (
      event.kind !== 'document-switch' &&
      event.kind !== 'external-reset' &&
      (!matchesMarkdownEditorDocument(
        event.documentIdentity,
        documentIdentity,
      ) ||
        !matchesMarkdownEditorDocument(
          event.currentIdentity,
          documentIdentity,
        ) ||
        (event.expectedRevision !== undefined &&
          event.revision !== undefined &&
          event.expectedRevision !== event.revision))
    ) {
      return planOf('prevent', phase, {
        identity: getIdentity(),
        rejected: 'stale-document',
      })
    }

    if (event.kind === 'document-switch' || event.kind === 'external-reset') {
      if (event.documentIdentity) documentIdentity = event.documentIdentity
      lastClipboardIdentity = undefined
      lastCommitValue = undefined
      lastIdentity = null
      snapshot = undefined
      const wasLive = phase === 'composing' || phase === 'committing'
      phase = wasLive ? 'aborted' : 'idle'
      return planOf(wasLive ? 'abort' : 'ignore', phase, {
        freezeSmartInput: false,
        identity: getIdentity(),
        restoreDisplay: wasLive,
      })
    }

    if (event.disabled) {
      return planOf('prevent', phase, {
        identity: getIdentity(),
        rejected: 'disabled',
      })
    }

    if (event.kind === 'compositionstart') {
      phase = 'composing'
      lastCommitValue = undefined
      snapshot = undefined
      return planOf('ignore', phase, {
        freezeSmartInput: true,
        identity: getIdentity(),
      })
    }

    if (event.kind === 'compositionupdate') {
      if (phase !== 'composing') {
        return planOf('prevent', phase, {
          identity: getIdentity(),
          rejected: 'orphaned-composition',
        })
      }
      return planOf('ignore', phase, {
        freezeSmartInput: true,
        identity: getIdentity(),
      })
    }

    if (event.kind === 'compositionend') {
      if (phase === 'aborted') {
        phase = 'draining'
        return planOf('prevent', phase, {
          freezeSmartInput: false,
          identity: getIdentity(),
          rejected: 'orphaned-composition',
        })
      }
      if (phase !== 'composing') {
        const value = event.value ?? ''
        const previous = event.previousValue ?? ''
        if (
          lastCommitValue !== undefined &&
          value === lastCommitValue &&
          previous === lastCommitValue
        ) {
          lastCommitValue = undefined
          snapshot = undefined
          return planOf('dedup', phase, {
            composition: true,
            freezeSmartInput: false,
            identity: lastIdentity,
          })
        }
        if (event.data) {
          const identity = getIdentity()
          phase = 'idle'
          lastCommitValue = (event.previousValue ?? '') + event.data
          lastIdentity = identity
          return compositionCommit(phase, identity)
        }
        return planOf('prevent', phase, {
          identity: getIdentity(),
          rejected: 'orphaned-composition',
        })
      }
      const value = event.value ?? ''
      const previous = event.previousValue ?? ''
      if (value === previous) {
        if (event.data) {
          // WebKit hangul: compositionend.data holds the committed text
          // before the textarea value updates.
          const identity = getIdentity()
          phase = 'idle'
          lastCommitValue = previous + event.data
          lastIdentity = identity
          return compositionCommit(phase, identity)
        }
        phase = 'committing'
        return planOf('ignore', phase, {
          freezeSmartInput: true,
          identity: getIdentity(),
        })
      }
      const identity = getIdentity()
      phase = 'idle'
      lastCommitValue = value
      lastIdentity = identity
      return compositionCommit(phase, identity)
    }

    if (event.kind === 'paste' || event.kind === 'drop') {
      if (phase === 'composing' || phase === 'committing') {
        return planOf('prevent', phase, {
          freezeSmartInput: true,
          identity: getIdentity(),
          rejected: 'composition-active',
        })
      }
      lastClipboardIdentity = event.clipboardIdentity ?? getIdentity()
      lastIdentity = lastClipboardIdentity
      return planOf('ignore', phase, {
        identity: lastClipboardIdentity,
        origin: event.kind,
      })
    }

    if (event.kind === 'beforeinput') {
      if (event.inputType === 'historyUndo') {
        return planOf('undo', phase, {
          identity: getIdentity(),
          rejected: 'native-undo',
        })
      }
      if (event.inputType === 'historyRedo') {
        return planOf('redo', phase, { identity: getIdentity() })
      }
      if (phase === 'draining') {
        return planOf('prevent', phase, { identity: getIdentity() })
      }
      if (
        (phase === 'aborted' || phase === 'idle') &&
        isCompositionInputType(event.inputType, event.isComposing)
      ) {
        return planOf('prevent', phase, {
          identity: getIdentity(),
          rejected: 'orphaned-composition',
        })
      }
      if (
        lastClipboardIdentity &&
        (event.inputType === 'insertFromPaste' ||
          event.inputType === 'insertFromDrop')
      ) {
        return planOf('dedup', phase, {
          identity: lastClipboardIdentity,
          origin: inferOrigin(event.inputType),
        })
      }
      snapshot = Object.freeze({
        data: event.data ?? null,
        inputType: event.inputType ?? 'insertText',
        selection: event.selection ?? { start: 0, end: 0 },
        value: event.previousValue ?? event.value ?? '',
      })
      return planOf('snapshot', phase, {
        identity: getIdentity(),
        snapshot,
      })
    }

    if (
      lastClipboardIdentity &&
      (event.inputType === 'insertFromPaste' ||
        event.inputType === 'insertFromDrop' ||
        event.origin === 'paste' ||
        event.origin === 'drop')
    ) {
      const owned = lastClipboardIdentity
      lastClipboardIdentity = undefined
      return planOf('dedup', phase, {
        identity: owned,
        origin: inferOrigin(event.inputType, event.origin),
        restoreDisplay: true,
      })
    }

    if (phase === 'draining') {
      phase = 'idle'
      snapshot = undefined
      return planOf('prevent', phase, { identity: getIdentity() })
    }

    if (phase === 'aborted') {
      if (isCompositionInputType(event.inputType, event.isComposing)) {
        return planOf('prevent', phase, {
          identity: getIdentity(),
          rejected: 'orphaned-composition',
        })
      }
      phase = 'idle'
    }

    if (phase === 'composing') {
      return planOf('ignore', phase, {
        freezeSmartInput: true,
        identity: getIdentity(),
      })
    }

    const value = event.value ?? ''
    if (lastCommitValue !== undefined && value === lastCommitValue) {
      lastCommitValue = undefined
      snapshot = undefined
      return planOf('dedup', phase, {
        composition: true,
        identity: lastIdentity,
      })
    }

    const identity = getIdentity()
    if (phase === 'committing') {
      phase = 'idle'
      lastCommitValue = value
      lastIdentity = identity
      snapshot = undefined
      return compositionCommit(phase, identity)
    }

    if (identity === lastIdentity && lastIdentity) {
      return planOf('dedup', phase, {
        identity,
        restoreDisplay: true,
      })
    }

    const origin = inferOrigin(event.inputType, event.origin)
    const inputType = event.inputType ?? snapshot?.inputType
    lastIdentity = identity
    lastCommitValue = undefined
    snapshot = undefined
    return planOf('dispatch', phase, {
      history: origin === 'input' ? 'merge' : 'separate',
      identity,
      mergeDirection: mergeDirectionFor(inputType, event.selection),
      origin,
    })
  }

  const apply = (event: MarkdownNativeEventInput): MarkdownNativeEventPlan => {
    const next = plan(event)
    trace.push(
      Object.freeze({
        action: next.action,
        browser: event.browser,
        identity: next.identity,
        inputType: event.inputType,
        kind: event.kind,
        phase: next.phase,
        rejected: next.rejected,
        revision: event.revision,
      }),
    )
    if (trace.length > MARKDOWN_NATIVE_TRACE_LIMIT) {
      trace.splice(0, trace.length - MARKDOWN_NATIVE_TRACE_LIMIT)
    }
    return next
  }

  return {
    apply,
    get composing() {
      return phase === 'composing'
    },
    get freezeSmartInput() {
      return phase === 'composing' || phase === 'committing'
    },
    get phase() {
      return phase
    },
    get snapshot() {
      return snapshot
    },
    get trace() {
      return trace
    },
  }
}

export const markdownNativeSyntheticCompositionScript = (
  text: string,
  browser: MarkdownNativeSyntheticBrowser,
): readonly MarkdownNativeEventInput[] => {
  if (browser === 'chromium') {
    return Object.freeze([
      { browser, kind: 'compositionstart' as const },
      {
        browser,
        data: text,
        inputType: 'insertCompositionText',
        isComposing: true,
        kind: 'beforeinput' as const,
      },
      {
        browser,
        data: text,
        inputType: 'insertCompositionText',
        isComposing: true,
        kind: 'input' as const,
        previousValue: '',
        value: text,
      },
      {
        browser,
        data: text,
        kind: 'compositionend' as const,
        previousValue: '',
        value: text,
      },
    ])
  }
  if (browser === 'firefox') {
    return Object.freeze([
      { browser, kind: 'compositionstart' as const },
      { browser, data: text, kind: 'compositionupdate' as const },
      {
        browser,
        data: text,
        kind: 'compositionend' as const,
        previousValue: '',
        value: text,
      },
      {
        browser,
        data: text,
        inputType: 'insertText',
        kind: 'input' as const,
        previousValue: text,
        value: text,
      },
    ])
  }
  return Object.freeze([
    { browser, kind: 'compositionstart' as const },
    {
      browser,
      data: text,
      inputType: 'insertCompositionText',
      isComposing: true,
      kind: 'input' as const,
      previousValue: '',
      value: text,
    },
    {
      browser,
      data: text,
      kind: 'compositionend' as const,
      previousValue: '',
      value: text,
    },
  ])
}

export interface MarkdownNativeHarnessResult {
  readonly commits: number
  readonly plans: readonly MarkdownNativeEventPlan[]
  readonly trace: readonly MarkdownNativeTraceEntry[]
}

export const driveMarkdownNativeHarnessTrace = (
  events: readonly MarkdownNativeEventInput[],
  options?: {
    readonly documentIdentity?: MarkdownEditorDocumentIdentity
    readonly revision?: number
  },
): MarkdownNativeHarnessResult => {
  const machine = createMarkdownEditorNativeEventMachine(options)
  const plans = events.map((event) => machine.apply(event))
  return Object.freeze({
    commits: plans.filter(
      (plan) => plan.action === 'commit',
    ).length,
    plans: Object.freeze(plans),
    trace: machine.trace,
  })
}

export const evaluateMarkdownNativeEventMutations = () => {
  const timeoutMachine = createMarkdownEditorNativeEventMachine()
  const first = timeoutMachine.apply({
    data: 'a',
    inputType: 'insertText',
    kind: 'input',
    previousValue: '',
    revision: 0,
    selection: { start: 1, end: 1 },
    value: 'a',
  })
  const second = timeoutMachine.apply({
    data: 'b',
    inputType: 'insertText',
    kind: 'input',
    previousValue: 'a',
    revision: 1,
    selection: { start: 2, end: 2 },
    value: 'ab',
  })

  const composeMachine = createMarkdownEditorNativeEventMachine()
  composeMachine.apply({ kind: 'compositionstart' })
  const mid = composeMachine.apply({
    data: '- ',
    inputType: 'insertCompositionText',
    isComposing: true,
    kind: 'input',
    previousValue: '',
    value: '- item',
  })

  const undoMachine = createMarkdownEditorNativeEventMachine()
  const undo = undoMachine.apply({
    inputType: 'historyUndo',
    kind: 'beforeinput',
  })

  const staleMachine = createMarkdownEditorNativeEventMachine({
    documentIdentity: { epoch: 0, id: 'doc' },
  })
  staleMachine.apply({
    documentIdentity: { epoch: 0, id: 'doc' },
    kind: 'compositionstart',
  })
  staleMachine.apply({
    documentIdentity: { epoch: 1, id: 'doc' },
    kind: 'document-switch',
    revision: 1,
  })
  const stale = staleMachine.apply({
    data: '幽灵',
    documentIdentity: { epoch: 0, id: 'doc' },
    kind: 'compositionend',
    previousValue: '',
    value: '幽灵',
  })

  return Object.freeze({
    mutations: Object.freeze([
      Object.freeze({
        accepted: first.identity === second.identity && first.action === second.action,
        detail: 'distinct keystrokes must not share a timeout identity',
        equivalent: first.identity === second.identity,
        kind: 'timeout-dedup' as const,
      }),
      Object.freeze({
        accepted: mid.action === 'dispatch' || mid.action === 'commit',
        detail: 'composition must not dispatch pair/list transforms',
        equivalent: mid.action !== 'ignore',
        kind: 'composition-transform' as const,
      }),
      Object.freeze({
        accepted: undo.action === 'dispatch',
        detail: 'historyUndo is store undo, not a native value transaction',
        equivalent: undo.action !== 'undo',
        kind: 'native-undo' as const,
      }),
      Object.freeze({
        accepted: stale.action === 'commit',
        detail: 'stale epoch must not commit a leftover composition',
        equivalent: stale.action === 'commit',
        kind: 'stale-commit' as const,
      }),
    ]),
  })
}
