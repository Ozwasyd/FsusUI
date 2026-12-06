import {
  getMarkdownEditorCommand,
  isMarkdownEditorCommandEnabled,
  isMarkdownEditorCommandVisible,
  type MarkdownEditorCommand,
  type MarkdownEditorCommandContext,
  type MarkdownEditorCommandIcon,
  type MarkdownEditorCommandPresentation,
} from './markdown-editor'
import type { MarkdownEditorCommandPendingState } from './markdown-editor-command-async'

const MARKDOWN_EDITOR_COMMAND_ICONS = new Set<MarkdownEditorCommandIcon>([
  'bold',
  'code',
  'heading',
  'image',
  'italic',
  'link',
  'quote',
])

/**
 * Command contexts carry stable document, selection, syntax, and transaction
 * facts only. A handle to the textarea, the rendered DOM, or a third-party
 * editor instance would let a command bypass the projection and dispatcher, so
 * the snapshot refuses such a context instead of reading through it.
 */
const MARKDOWN_EDITOR_PRIVATE_EDITOR_CONTEXT_KEYS = Object.freeze([
  '$el',
  'cm',
  'codemirror',
  'dom',
  'editor',
  'editorInstance',
  'editorRef',
  'element',
  'instance',
  'monaco',
  'prosemirror',
  'textarea',
  'textareaRef',
  'view',
])

const normalizedShortcut = (shortcut: string) =>
  shortcut.trim().replace(/\s+/gu, '').toLowerCase()

export interface MarkdownEditorCommandRuntimeState {
  readonly state: MarkdownEditorCommandPendingState
  readonly disabledReason?: string
  readonly error?: unknown
}

export interface MarkdownEditorCommandSnapshotItem {
  readonly command: MarkdownEditorCommand
  readonly key: string
  readonly label: string
  readonly description?: string
  readonly group: string
  readonly icon?: MarkdownEditorCommandIcon
  readonly keywords: readonly string[]
  readonly shortcut?: string
  readonly title?: string
  readonly presentation: readonly MarkdownEditorCommandPresentation[]
  readonly priority: number
  readonly visible: boolean
  readonly enabled: boolean
  readonly state: MarkdownEditorCommandPendingState
  readonly pending: boolean
  readonly disabledReason?: string
  readonly error?: unknown
}

const DEFAULT_COMMAND_PRESENTATIONS: readonly MarkdownEditorCommandPresentation[] =
  Object.freeze(['toolbar', 'selection', 'slash', 'palette'] as const)
const EMPTY_COMMAND_KEYWORDS: readonly string[] = Object.freeze([] as const)
const EMPTY_RUNTIME_STATES: ReadonlyMap<
  string,
  MarkdownEditorCommandRuntimeState
> = new Map()

const validatedFrozenCommandLists = new WeakSet<
  readonly MarkdownEditorCommand[]
>()
const cachedFrozenCommandMeta = new WeakMap<
  MarkdownEditorCommand,
  {
    readonly keywords: readonly string[]
    readonly presentation: readonly MarkdownEditorCommandPresentation[]
  }
>()

export const validateMarkdownEditorCommands = (
  commands: readonly MarkdownEditorCommand[],
) => {
  if (validatedFrozenCommandLists.has(commands)) return

  const keys = new Set<string>()
  const shortcuts = new Map<string, string>()
  let allFrozen = Object.isFrozen(commands)

  for (let i = 0; i < commands.length; i += 1) {
    const command = commands[i]!
    if (allFrozen) {
      if (
        !Object.isFrozen(command) ||
        (command.presentation !== undefined &&
          !Object.isFrozen(command.presentation))
      ) {
        allFrozen = false
      }
    }
    const trimmedKey = command.key.trim()
    if (!trimmedKey || command.key !== trimmedKey) {
      throw new Error('Markdown editor command key must be non-empty and trimmed.')
    }
    if (keys.has(command.key)) {
      throw new Error(`Markdown editor duplicate command key: ${command.key}`)
    }
    keys.add(command.key)

    if (!command.label.trim()) {
      throw new Error(
        `Markdown editor command "${command.key}" label must not be empty.`,
      )
    }
    const trimmedGroup = command.group.trim()
    if (!trimmedGroup || command.group !== trimmedGroup) {
      throw new Error(
        `Markdown editor command "${command.key}" group must be non-empty and trimmed.`,
      )
    }
    if (typeof command.run !== 'function') {
      throw new Error(
        `Markdown editor command "${command.key}" requires one run path.`,
      )
    }
    if ('apply' in command) {
      throw new Error(
        `Markdown editor command "${command.key}" must not expose the legacy apply path.`,
      )
    }
    if (
      command.icon !== undefined &&
      !MARKDOWN_EDITOR_COMMAND_ICONS.has(command.icon)
    ) {
      throw new Error(
        `Markdown editor command "${command.key}" uses an unregistered icon.`,
      )
    }
    if (
      command.priority !== undefined &&
      !Number.isFinite(command.priority)
    ) {
      throw new Error(
        `Markdown editor command "${command.key}" priority must be finite.`,
      )
    }
    const presentations = command.presentation
    if (presentations && presentations.length > 0) {
      let mask = 0
      for (let p = 0; p < presentations.length; p += 1) {
        const presentation = presentations[p]!
        let bit = 0
        if (presentation === 'palette') bit = 1
        else if (presentation === 'selection') bit = 2
        else if (presentation === 'slash') bit = 4
        else if (presentation === 'toolbar') bit = 8
        else {
          throw new Error(
            `Markdown editor command "${command.key}" uses an invalid presentation.`,
          )
        }
        if ((mask & bit) !== 0) {
          throw new Error(
            `Markdown editor command "${command.key}" uses an invalid presentation.`,
          )
        }
        mask |= bit
      }
    }

    if (command.shortcut) {
      const normalized = normalizedShortcut(command.shortcut)
      if (!normalized) {
        throw new Error(
          `Markdown editor command "${command.key}" shortcut must not be empty.`,
        )
      }
      const existing = shortcuts.get(normalized)
      if (existing) {
        throw new Error(
          `Markdown editor shortcut conflict: ${command.shortcut} (${existing}, ${command.key})`,
        )
      }
      shortcuts.set(normalized, command.key)
    }
  }

  if (allFrozen) {
    validatedFrozenCommandLists.add(commands)
  }
}

const validateMarkdownEditorCommandContext = (
  context: MarkdownEditorCommandContext,
) => {
  let leaked: string[] | null = null
  for (let i = 0; i < MARKDOWN_EDITOR_PRIVATE_EDITOR_CONTEXT_KEYS.length; i += 1) {
    const key = MARKDOWN_EDITOR_PRIVATE_EDITOR_CONTEXT_KEYS[i]!
    if (key in context) {
      leaked ??= []
      leaked.push(key)
    }
  }
  if (leaked !== null) {
    throw new Error(
      `Markdown editor command context must not expose private editor access: ${leaked.join(', ')}`,
    )
  }
}

const resolveFrozenCommandMeta = (command: MarkdownEditorCommand) => {
  const cached = cachedFrozenCommandMeta.get(command)
  if (cached) return cached
  const keywords =
    command.keywords && command.keywords.length > 0
      ? Object.isFrozen(command.keywords)
        ? command.keywords
        : Object.freeze([...command.keywords])
      : EMPTY_COMMAND_KEYWORDS
  const presentation = command.presentation
    ? Object.isFrozen(command.presentation)
      ? command.presentation
      : Object.freeze([...command.presentation])
    : DEFAULT_COMMAND_PRESENTATIONS
  const meta = { keywords, presentation }
  if (
    Object.isFrozen(command) &&
    (command.keywords === undefined || Object.isFrozen(command.keywords)) &&
    (command.presentation === undefined || Object.isFrozen(command.presentation))
  ) {
    cachedFrozenCommandMeta.set(command, meta)
  }
  return meta
}

export const createMarkdownEditorCommandSnapshot = (
  commands: readonly MarkdownEditorCommand[],
  context: MarkdownEditorCommandContext,
  runtimeStates: ReadonlyMap<string, MarkdownEditorCommandRuntimeState> =
    EMPTY_RUNTIME_STATES,
): readonly MarkdownEditorCommandSnapshotItem[] => {
  validateMarkdownEditorCommands(commands)
  validateMarkdownEditorCommandContext(context)

  const hasRuntimeStates = runtimeStates.size > 0
  const count = commands.length
  const snapshot = new Array<MarkdownEditorCommandSnapshotItem>(count)
  for (let i = 0; i < count; i += 1) {
    const command = commands[i]!
    const runtime = hasRuntimeStates ? runtimeStates.get(command.key) : undefined
    const visible = isMarkdownEditorCommandVisible(command, context)
    const baseEnabled = isMarkdownEditorCommandEnabled(command, context)
    const pending = runtime?.state === 'pending'
    const disabledReason =
      runtime?.disabledReason ??
      command.disabledReason?.(context) ??
      (pending ? 'pending' : undefined)
    const meta = resolveFrozenCommandMeta(command)
    snapshot[i] = Object.freeze({
      command,
      key: command.key,
      label: command.label,
      description: command.description,
      group: command.group,
      icon: command.icon,
      keywords: meta.keywords,
      shortcut: command.shortcut,
      title: command.title,
      presentation: meta.presentation,
      priority: command.priority ?? 0,
      visible,
      enabled: baseEnabled && !pending && !disabledReason,
      state: runtime?.state ?? 'idle',
      pending,
      disabledReason,
      error: runtime?.error,
    })
  }
  return Object.freeze(snapshot)
}

export const selectMarkdownEditorCommandSnapshot = (
  snapshot: readonly MarkdownEditorCommandSnapshotItem[],
  presentation: MarkdownEditorCommandPresentation,
): readonly MarkdownEditorCommandSnapshotItem[] =>
  snapshot.filter(
    (item) => item.visible && item.presentation.includes(presentation),
  )

export type MarkdownEditorCommandMutationKind =
  | 'local-array'
  | 'regex-context'
  | 'arbitrary-icon'
  | 'duplicate-shortcut'
  | 'apply-path'
  | 'label-dispatch'
  | 'private-editor-access'

const snapshotIdentity = (
  snapshot: readonly MarkdownEditorCommandSnapshotItem[],
) =>
  JSON.stringify(
    snapshot.map((item) => ({
      key: item.key,
      group: item.group,
      presentation: item.presentation,
      visible: item.visible,
      enabled: item.enabled,
      state: item.state,
    })),
  )

const rejectedBySnapshot = (
  commands: readonly MarkdownEditorCommand[],
  context: MarkdownEditorCommandContext,
) => {
  try {
    createMarkdownEditorCommandSnapshot(commands, context)
    return false
  } catch {
    return true
  }
}

export const evaluateMarkdownEditorCommandMutations = (
  commands: readonly MarkdownEditorCommand[],
  context: MarkdownEditorCommandContext,
) => {
  const authority = createMarkdownEditorCommandSnapshot(commands, context)
  const first = commands[0]
  if (!first) {
    throw new Error('Markdown editor command mutation fixture needs a command.')
  }

  const localArray = createMarkdownEditorCommandSnapshot(
    commands.slice(1),
    context,
  )
  const syntaxAuthority: MarkdownEditorCommand = {
    ...first,
    key: 'syntax-authority',
    when: (candidate) => candidate.syntax?.type !== 'code',
  }
  const regexContextMutation: MarkdownEditorCommand = {
    ...syntaxAuthority,
    when: (candidate) => !/`[^`]*$/u.test(candidate.value),
  }
  const syntaxContext: MarkdownEditorCommandContext = {
    ...context,
    syntax: {
      blockIdentity: 'block:0',
      contentRanges: [],
      diagnosticCode: null,
      markerRanges: [],
      nodeId: 'paragraph:0',
      range: { end: 13, start: 0 },
      status: 'valid',
      type: 'paragraph',
    },
    value: '`unterminated',
  }
  const relabeled = createMarkdownEditorCommandSnapshot(
    [{ ...first, label: `${first.label} (renamed)` }],
    context,
  )
  const sharedLabelCommands = [
    { ...first, key: 'label-a', label: 'Shared label', shortcut: undefined },
    { ...first, key: 'label-b', label: 'Shared label', shortcut: undefined },
  ]
  const sharedLabel = createMarkdownEditorCommandSnapshot(
    sharedLabelCommands,
    context,
  )
  const privateEditorContext = {
    ...context,
    textarea: { value: context.value },
  } as unknown as MarkdownEditorCommandContext

  return Object.freeze({
    authority,
    mutations: Object.freeze([
      Object.freeze({
        kind: 'local-array' as const,
        equivalent: snapshotIdentity(localArray) === snapshotIdentity(authority),
        accepted: false,
      }),
      Object.freeze({
        kind: 'regex-context' as const,
        equivalent:
          createMarkdownEditorCommandSnapshot(
            [syntaxAuthority],
            syntaxContext,
          )[0]?.visible ===
          createMarkdownEditorCommandSnapshot(
            [regexContextMutation],
            syntaxContext,
          )[0]?.visible,
        accepted: false,
      }),
      Object.freeze({
        kind: 'arbitrary-icon' as const,
        equivalent: !rejectedBySnapshot(
          [
            {
              ...first,
              icon: 'private-component' as MarkdownEditorCommandIcon,
            },
          ],
          context,
        ),
        accepted: false,
      }),
      Object.freeze({
        kind: 'duplicate-shortcut' as const,
        equivalent: !rejectedBySnapshot(
          [
            { ...first, shortcut: 'Mod+B', key: 'one' },
            { ...first, shortcut: 'mod + b', key: 'two' },
          ],
          context,
        ),
        accepted: false,
      }),
      Object.freeze({
        kind: 'apply-path' as const,
        equivalent: !rejectedBySnapshot(
          [
            {
              ...first,
              apply: () => undefined,
            } as MarkdownEditorCommand,
          ],
          context,
        ),
        accepted: false,
      }),
      Object.freeze({
        kind: 'label-dispatch' as const,
        equivalent:
          relabeled[0]?.key !== first.key ||
          relabeled[0]?.label === first.label ||
          sharedLabel.length !== 2 ||
          sharedLabel.some((item) => item.label !== 'Shared label') ||
          getMarkdownEditorCommand(sharedLabelCommands, 'label-b')?.key !==
            'label-b',
        accepted: false,
      }),
      Object.freeze({
        kind: 'private-editor-access' as const,
        equivalent: !rejectedBySnapshot(commands, privateEditorContext),
        accepted: false,
      }),
    ]),
  })
}
