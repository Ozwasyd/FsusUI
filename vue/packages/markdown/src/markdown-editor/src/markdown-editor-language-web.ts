import type {
  MarkdownAnchorMap,
  MarkdownStableProjection,
  MarkdownVisualPoint,
} from '@fsusui/wasm/markdown-runtime'
import type { MarkdownEditorMode } from './markdown-editor-live-contract'
import type {
  MarkdownEditorDocumentIdentity,
  MarkdownEditorSelection,
  MarkdownEditorTransaction,
} from './markdown-editor-transaction'
import type {
  MarkdownLanguageToolCapability,
  MarkdownLanguageToolCommitInput,
  MarkdownLanguageToolCommitResult,
  MarkdownLanguageToolConfig,
  MarkdownLanguageToolSession,
  MarkdownLanguageToolSessionKind,
} from './markdown-editor-language-tools'
import {
  commitMarkdownLanguageToolMutation,
  createMarkdownLanguageToolSession,
  resolveMarkdownLanguageToolCapability,
  resolveMarkdownLanguageToolContextCapability,
} from './markdown-editor-language-tools'

export interface MarkdownWebTextareaLike {
  autocapitalize?: string
  autocomplete?: string
  autocorrect?: boolean | string
  lang?: string
  selectionDirection?: 'backward' | 'forward' | 'none'
  selectionEnd?: number
  selectionStart?: number
  spellcheck?: boolean
  value?: string
  setAttribute?(name: string, value: string): void
}

export interface MarkdownWebLanguageCoordinates {
  readonly inAtomic: boolean
  readonly inCode: boolean
  readonly inMarker: boolean
  readonly inUrl: boolean
  readonly rawOffset: number
  readonly reason?: MarkdownLanguageToolCapability['reason']
  readonly visualPoint?: MarkdownVisualPoint
}

export interface MarkdownWebLanguageBeforeInput {
  readonly data?: string | null
  readonly inputType?: string
  readonly isComposing?: boolean
  readonly preventDefault?: () => void
  /**
   * The editor owner resolves browser target ranges through the canonical map.
   * DOM ranges themselves are never accepted as source authority.
   */
  readonly rawTargetRange?: MarkdownEditorSelection
}

export interface MarkdownWebLanguageController {
  readonly autocorrect: boolean
  readonly capability: MarkdownLanguageToolCapability
  readonly dictation: boolean
  readonly lang?: string
  readonly nativeWritingTools: MarkdownLanguageToolCapability['nativeWritingTools']
  readonly session: MarkdownLanguageToolSession | null
  readonly spellcheck: boolean
  readonly status: MarkdownLanguageToolCapability['status']
  applyReplacement(
    from: number,
    to: number,
    insert: string,
    kind?: MarkdownLanguageToolSessionKind,
  ): MarkdownLanguageToolCommitResult
  createSession(
    kind?: MarkdownLanguageToolSessionKind,
  ): MarkdownLanguageToolSession
  handleBeforeInput(event: MarkdownWebLanguageBeforeInput): {
    readonly handled: boolean
    readonly reason?: string
    readonly transaction?: MarkdownEditorTransaction
  }
  switchMode(nextMode: MarkdownEditorMode): MarkdownLanguageToolCapability
  updateState(input: {
    readonly anchorMap?: MarkdownAnchorMap
    readonly config?: MarkdownLanguageToolConfig
    readonly getAnchorMap?: () => MarkdownAnchorMap | undefined
    readonly getProjection?: () => MarkdownStableProjection | undefined
    readonly projection?: MarkdownStableProjection
    readonly projectionRevision?: number
    readonly revision: number
    readonly source: string
  }): MarkdownLanguageToolCapability
  updateContext(input: {
    readonly disabled?: boolean
    readonly isComposing?: boolean
    readonly mode?: MarkdownEditorMode
    readonly offset?: number
    readonly readonly?: boolean
    readonly selection?: MarkdownEditorSelection
  }): MarkdownLanguageToolCapability
}

const selectionFrom = (
  textarea: MarkdownWebTextareaLike,
): MarkdownEditorSelection =>
  Object.freeze({
    direction: textarea.selectionDirection ?? 'none',
    end: textarea.selectionEnd ?? 0,
    start: textarea.selectionStart ?? 0,
  })

const rejected = (
  reason: MarkdownLanguageToolCommitResult['reason'],
): MarkdownLanguageToolCommitResult =>
  Object.freeze({
    accepted: false,
    reason,
  })

export const resolveMarkdownWebLanguageCoordinates = (input: {
  readonly anchorMap?: MarkdownAnchorMap
  readonly documentIdentity?: MarkdownEditorDocumentIdentity
  readonly mode?: MarkdownEditorMode
  readonly offset: number
  readonly projection?: MarkdownStableProjection
  readonly source: string
}): MarkdownWebLanguageCoordinates => {
  const clamped = Math.max(0, Math.min(input.source.length, input.offset))
  const capability = resolveMarkdownLanguageToolContextCapability({
    documentIdentity: input.documentIdentity,
    mode: input.mode,
    offset: clamped,
    projection: input.projection,
    source: input.source,
  })
  let visualPoint: MarkdownVisualPoint | undefined
  if (
    input.anchorMap &&
    input.anchorMap.source === input.source &&
    (!input.documentIdentity ||
      (input.anchorMap.documentIdentity.id === input.documentIdentity.id &&
        input.anchorMap.documentIdentity.epoch ===
          input.documentIdentity.epoch))
  ) {
    try {
      visualPoint = input.anchorMap.sourcePositionToVisual({
        affinity: 'before',
        offset: clamped,
      })
    } catch {
      visualPoint = undefined
    }
  }

  return Object.freeze({
    inAtomic: capability.reason === 'atomic-node',
    inCode: capability.reason === 'code-block',
    inMarker: capability.reason === 'hidden-marker',
    inUrl: capability.reason === 'url',
    rawOffset: clamped,
    reason: capability.reason,
    visualPoint,
  })
}

export const planMarkdownWebReplacement = (
  input: MarkdownLanguageToolCommitInput,
): MarkdownLanguageToolCommitResult => commitMarkdownLanguageToolMutation(input)

export const bindMarkdownWebLanguageTools = (
  textarea: MarkdownWebTextareaLike,
  options: {
    readonly anchorMap?: MarkdownAnchorMap
    readonly config?: MarkdownLanguageToolConfig
    readonly documentIdentity?: MarkdownEditorDocumentIdentity
    readonly getAnchorMap?: () => MarkdownAnchorMap | undefined
    readonly getProjection?: () => MarkdownStableProjection | undefined
    readonly mode?: MarkdownEditorMode
    readonly projection?: MarkdownStableProjection
    readonly projectionRevision?: number
    readonly revision?: number
    readonly source?: string
  } = {},
): MarkdownWebLanguageController & MarkdownLanguageToolCapability => {
  const documentIdentity =
    options.documentIdentity ?? Object.freeze({ epoch: 0, id: 'web-editor' })
  let currentRevision = options.revision ?? 0
  let currentSource = options.source ?? textarea.value ?? ''
  let currentConfig = options.config
  let currentMode: MarkdownEditorMode = options.mode ?? 'source'
  let currentAnchorMap = options.anchorMap
  let currentAnchorMapGetter = options.getAnchorMap
  let currentProjection = options.projection
  let currentProjectionGetter = options.getProjection
  let currentProjectionRevision =
    options.projection || options.getProjection
      ? options.projectionRevision
      : undefined
  let currentCapability = resolveMarkdownLanguageToolCapability(currentConfig)
  let pendingContextInput:
    | {
        readonly disabled?: boolean
        readonly isComposing?: boolean
        readonly mode?: MarkdownEditorMode
        readonly offset?: number
        readonly readonly?: boolean
        readonly selection?: MarkdownEditorSelection
      }
    | undefined
  let currentSession: MarkdownLanguageToolSession | null = null
  let cachedBaseConfig = currentConfig
  let cachedBaseCapability = currentCapability
  let lastAppliedAttrKey = ''

  const resolveProjection = () => {
    if (!currentProjection && currentProjectionGetter) {
      currentProjection = currentProjectionGetter()
      if (!currentProjection) currentProjectionRevision = undefined
    }
    return currentProjection
  }

  const resolveCurrentCapability = () => {
    if (pendingContextInput) {
      const pending = pendingContextInput
      pendingContextInput = undefined
      currentCapability = localCapability(pending)
    }
    return currentCapability
  }

  const baseCapability = () => {
    if (cachedBaseConfig !== currentConfig) {
      cachedBaseConfig = currentConfig
      cachedBaseCapability = resolveMarkdownLanguageToolCapability(currentConfig)
    }
    return cachedBaseCapability
  }

  const applyAttributes = () => {
    const base = baseCapability()
    const autocorrect = base.autocorrect ? 'on' : 'off'
    const writingSuggestions =
      base.nativeWritingTools === 'disabled' ? 'false' : 'true'
    const lang = base.lang ?? ''
    const attrKey = `${base.spellcheck ? 1 : 0}\0${lang}\0${autocorrect}\0${writingSuggestions}`
    if (attrKey === lastAppliedAttrKey) return
    lastAppliedAttrKey = attrKey
    textarea.spellcheck = base.spellcheck
    textarea.lang = lang
    textarea.autocapitalize = 'sentences'
    textarea.autocomplete = 'off'
    if (textarea.setAttribute) {
      textarea.setAttribute('autocorrect', autocorrect)
      textarea.setAttribute('writingsuggestions', writingSuggestions)
    } else {
      textarea.autocorrect = autocorrect
    }
  }

  const localCapability = (input: {
    readonly disabled?: boolean
    readonly isComposing?: boolean
    readonly mode?: MarkdownEditorMode
    readonly offset?: number
    readonly readonly?: boolean
    readonly selection?: MarkdownEditorSelection
  }) =>
    resolveMarkdownLanguageToolContextCapability({
      config: currentConfig,
      disabled: input.disabled,
      documentIdentity,
      isComposing: input.isComposing,
      mode: input.mode ?? currentMode,
      offset: input.offset,
      projection: resolveProjection(),
      readonly: input.readonly,
      revision: currentRevision,
      selection: input.selection,
      source: currentSource,
    })

  const createSession = (
    kind: MarkdownLanguageToolSessionKind = 'spellcheck',
    selection = selectionFrom(textarea),
  ) => {
    currentSession = createMarkdownLanguageToolSession({
      documentIdentity,
      kind,
      revision: currentRevision,
      selection,
    })
    return currentSession
  }

  const unavailableReasonFor = (
    kind: MarkdownLanguageToolSessionKind,
  ): MarkdownLanguageToolCommitResult['reason'] | undefined => {
    const cap = resolveCurrentCapability()
    if (
      cap.status !== 'supported' ||
      cap.reason !== undefined
    ) {
      return cap.reason ?? 'unsupported-platform'
    }
    if (
      kind === 'writing-tools' &&
      cap.nativeWritingTools === 'disabled'
    ) {
      return 'disabled'
    }
    if (kind === 'dictation' && !cap.dictation) return 'disabled'
    if (kind === 'autocorrect' && !cap.autocorrect) {
      return 'disabled'
    }
    if (
      (kind === 'spellcheck' || kind === 'context-menu') &&
      !cap.spellcheck
    ) {
      return 'disabled'
    }
    return undefined
  }

  const commit = (
    from: number,
    to: number,
    insert: string,
    kind: MarkdownLanguageToolSessionKind,
    targetSelection = selectionFrom(textarea),
  ): MarkdownLanguageToolCommitResult => {
    const unavailableReason = unavailableReasonFor(kind)
    if (unavailableReason) return rejected(unavailableReason)
    const resolvedAnchorMap = currentAnchorMap ?? currentAnchorMapGetter?.()
    const resolvedProjection = resolveProjection()
    if (!resolvedProjection || !resolvedAnchorMap) {
      return rejected('projection-unavailable')
    }
    if (currentProjectionRevision === undefined) {
      return rejected('stale-projection')
    }
    if (!currentSession) return rejected('session-required')
    return planMarkdownWebReplacement({
      anchorMap: resolvedAnchorMap,
      currentDocumentIdentity: documentIdentity,
      currentRevision,
      currentSelection: targetSelection,
      documentIdentity,
      from,
      insert,
      kind,
      projection: resolvedProjection,
      projectionRevision: currentProjectionRevision,
      revision: currentRevision,
      session: currentSession,
      source: currentSource,
      to,
    })
  }

  applyAttributes()

  return Object.freeze({
    get autocorrect() {
      return resolveCurrentCapability().autocorrect
    },
    get capability() {
      return resolveCurrentCapability()
    },
    get dictation() {
      return resolveCurrentCapability().dictation
    },
    get lang() {
      return resolveCurrentCapability().lang
    },
    get nativeWritingTools() {
      return resolveCurrentCapability().nativeWritingTools
    },
    get reason() {
      return resolveCurrentCapability().reason
    },
    get session() {
      return currentSession
    },
    get spellcheck() {
      return resolveCurrentCapability().spellcheck
    },
    get spellcheckMode() {
      return resolveCurrentCapability().spellcheckMode
    },
    get status() {
      return resolveCurrentCapability().status
    },

    createSession,

    applyReplacement(
      from: number,
      to: number,
      insert: string,
      kind: MarkdownLanguageToolSessionKind = currentSession?.kind ??
        'spellcheck',
    ) {
      const result = commit(from, to, insert, kind)
      currentSession = null
      return result
    },

    switchMode(nextMode: MarkdownEditorMode) {
      currentMode = nextMode
      pendingContextInput = undefined
      currentCapability = localCapability({
        mode: nextMode,
        selection: selectionFrom(textarea),
      })
      applyAttributes()
      return currentCapability
    },

    updateState(input: {
      readonly anchorMap?: MarkdownAnchorMap
      readonly config?: MarkdownLanguageToolConfig
      readonly getAnchorMap?: () => MarkdownAnchorMap | undefined
      readonly getProjection?: () => MarkdownStableProjection | undefined
      readonly projection?: MarkdownStableProjection
      readonly projectionRevision?: number
      readonly revision: number
      readonly source: string
    }) {
      currentRevision = input.revision
      currentSource = input.source
      currentConfig = input.config ?? currentConfig
      currentAnchorMap = input.anchorMap
      currentAnchorMapGetter = input.getAnchorMap
      currentProjection = input.projection
      currentProjectionGetter = input.getProjection
      currentProjectionRevision =
        input.projection || input.getProjection
          ? input.projectionRevision
          : undefined
      currentSession = null
      pendingContextInput = undefined
      currentCapability = baseCapability()
      applyAttributes()
      return currentCapability
    },

    updateContext(input: {
      readonly disabled?: boolean
      readonly isComposing?: boolean
      readonly mode?: MarkdownEditorMode
      readonly offset?: number
      readonly readonly?: boolean
      readonly selection?: MarkdownEditorSelection
    }) {
      if (input.mode !== undefined) currentMode = input.mode
      // Context suppression remains local; do not disable the textarea globally.
      const base = baseCapability()
      if (textarea.spellcheck !== base.spellcheck) {
        textarea.spellcheck = base.spellcheck
      }
      if (!currentProjection && currentProjectionGetter) {
        pendingContextInput = input
        return base
      }
      pendingContextInput = undefined
      currentCapability = localCapability(input)
      return currentCapability
    },

    handleBeforeInput(event: MarkdownWebLanguageBeforeInput) {
      if (event.inputType !== 'insertReplacementText') {
        return Object.freeze({ handled: false })
      }

      // Browser DOM mutation cannot fall through once classified as a native
      // replacement. Rejected commits are still consumed at this boundary.
      event.preventDefault?.()
      if (event.isComposing) {
        currentSession = null
        return Object.freeze({
          handled: true,
          reason: 'composition-active',
        })
      }
      const kind = currentSession?.kind ?? 'spellcheck'
      const unavailableReason = unavailableReasonFor(kind)
      if (unavailableReason) {
        currentSession = null
        return Object.freeze({
          handled: true,
          reason: unavailableReason,
        })
      }

      const currentSelection = selectionFrom(textarea)
      const targetSelection = event.rawTargetRange ?? currentSelection
      if (!currentSession) createSession(kind, targetSelection)
      const result = commit(
        targetSelection.start,
        targetSelection.end,
        event.data ?? '',
        kind,
        currentSelection,
      )
      currentSession = null
      return Object.freeze({
        handled: true,
        reason: result.reason,
        transaction: result.transaction,
      })
    },
  })
}
