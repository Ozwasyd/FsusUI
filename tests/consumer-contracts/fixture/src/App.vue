<script setup lang="ts">
import {
  computed,
  createApp,
  defineComponent,
  h,
  inject,
  onBeforeUnmount,
  onMounted,
  ref,
  type App,
  type InjectionKey,
} from 'vue'
import {
  createFsusUI,
  FsusAlert,
  FsusAutocomplete,
  FsusButton,
  FsusButtonGroup,
  FsusCard,
  FsusCascader,
  FsusCheckboxButton,
  FsusCheckboxGroup,
  FsusCheckTag,
  FsusCollectionToolbar,
  FsusColorPicker,
  FsusConfigProvider,
  FsusConversationContextBar,
  FsusConversationList,
  FsusConversationListItem,
  FsusCopyableDetail,
  FsusDangerZone,
  FsusDataList,
  FsusDatePicker,
  FsusDestructiveActionPanel,
  FsusDiagnosticsItem,
  FsusDiagnosticsList,
  FsusDialog,
  FsusDrawer,
  FsusDropdown,
  FsusDropdownItem,
  FsusDropdownMenu,
  FsusEmptySelectionState,
  FsusForm,
  FsusFormItem,
  FsusFormSection,
  FsusIcon,
  FsusImageViewer,
  FsusInboxEmptyState,
  FsusInboxLayout,
  FsusInlineActions,
  FsusInput,
  FsusKeyValueGrid,
  FsusKeyValueItem,
  FsusMessage,
  FsusMessageBox,
  FsusMessageBubble,
  FsusMessageTimeline,
  FsusMetadataItem,
  FsusMetadataRow,
  FsusOption,
  FsusOptionGroup,
  FsusPopover,
  FsusRadioButton,
  FsusRadioGroup,
  FsusReplyComposerShell,
  FsusResourceList,
  FsusResourceListItem,
  FsusRiskNotice,
  FsusSegmentedControl,
  FsusSelect,
  FsusSettingsSection,
  FsusSiteHeader,
  FsusSplitPane,
  FsusStatusSummary,
  FsusTabPane,
  FsusTable,
  FsusTabs,
  FsusTag,
  FsusThreadPanel,
  FsusTimePicker,
  FsusTimeSelect,
  FsusTooltip,
  FsusTreeSelect,
  useFsusConfig,
  useFsusLocale,
  useFsusMessage,
  type FsusMessageService,
  type FsusTableColumnDef,
} from '@ozwasyd/fsusui'
import { FsusMarkdownEditor, FsusMarkdownRenderer } from '@ozwasyd/fsusui/markdown'
import {
  ensureWasmReady,
  initMarkdownRuntime,
  renderMarkdownResultWithRuntime,
} from '@ozwasyd/fsusui/wasm'
import { FsusIconArrowDown, FsusIconArrowLeft, FsusIconArrowRight } from '@ozwasyd/fsusui/icons'
import { en, zhCN } from '@ozwasyd/fsusui/locale'

const pathname = window.location.pathname
const params = new URLSearchParams(window.location.search)
const themeParam = params.get('theme') === 'dark' ? 'dark' : 'light'
const dirParam = params.get('dir') === 'rtl' ? 'rtl' : 'ltr'
const localeParam = params.get('locale') === 'zh-cn' ? 'zh-cn' : 'en'
const motionQuery = params.get('motion')
const motionConfig =
  motionQuery === 'reduced' || motionQuery === 'disabled'
    ? { mode: motionQuery as 'reduced' | 'disabled' }
    : undefined

const localeOverride = ref<'zh-cn' | 'en'>(localeParam === 'zh-cn' ? 'zh-cn' : 'en')
const activeLocale = computed(() => (localeOverride.value === 'zh-cn' ? zhCN : en))
const activeRoute = computed(() => {
  if (pathname.startsWith('/core')) return 'core'
  if (pathname.startsWith('/overlays')) return 'overlays'
  if (pathname.startsWith('/markdown')) return 'markdown'
  if (pathname.startsWith('/isolation')) return 'isolation'
  if (pathname.startsWith('/preview3')) return 'preview3'
  if (pathname.startsWith('/preview4')) return 'preview4'
  if (pathname.startsWith('/preview5')) return 'preview5'
  if (pathname.startsWith('/preview6')) return 'preview6'
  if (pathname.startsWith('/preview7')) return 'preview7'
  return 'home'
})

const selectedCommand = ref('stable')
const checkTagActive = ref(false)
const segmentValue = ref('all')
const selectedLanguage = ref<string | null>('en')
const emailValue = ref('')
const activeTab = ref('overview')
const dialogOpen = ref(false)
const viewerOpen = ref(false)
const viewerIndex = ref(0)
const viewerCloseCount = ref(0)

const wasmProbeStatus = ref('pending')
const wasmProbeHtml = ref('')
const wasmProbeEngine = ref('')

// #1151 & #1152 browser isolation harness (two independently installed Vue apps)
const ISOLATION_TENANT_KEY: InjectionKey<string> = Symbol('isolation-tenant')
const isoMountA = ref<HTMLElement | null>(null)
const isoMountB = ref<HTMLElement | null>(null)
const isoSummary = ref('')
const isoReproHostCountAfterUnmount = ref(-1)
let isoAppA: App | null = null
let isoAppB: App | null = null
let isoMsgA: FsusMessageService | null = null
let isoMsgB: FsusMessageService | null = null

const IsoMessageVNode = defineComponent({
  name: 'IsoMessageVNode',
  props: { label: { type: String, required: true } },
  setup(props) {
    const tenant = inject(ISOLATION_TENANT_KEY, 'missing')
    const cfg = useFsusConfig()
    const { t } = useFsusLocale()
    return () =>
      h(
        'span',
        { 'data-testid': `iso-msg-${tenant}` },
        `${props.label}|${tenant}|${cfg.value.size ?? 'none'}|${t('common.confirm')}`,
      )
  },
})

const mountIsolationApps = () => {
  if (!isoMountA.value || !isoMountB.value) return
  const RootProbe = defineComponent({
    name: 'IsoRootProbe',
    setup() {
      const tenant = inject(ISOLATION_TENANT_KEY, 'missing')
      const cfg = useFsusConfig()
      const { t } = useFsusLocale()
      return () =>
        h(
          'div',
          { 'data-testid': `iso-app-${tenant}` },
          `${tenant}:${cfg.value.size ?? 'none'}:${t('common.confirm')}`,
        )
    },
  })

  isoAppA = createApp(RootProbe)
  isoAppA.use(createFsusUI({ components: [], size: 'sm', locale: en }))
  isoAppA.provide(ISOLATION_TENANT_KEY, 'alpha')
  isoAppA.mount(isoMountA.value)
  isoMsgA = isoAppA.runWithContext(() => useFsusMessage())

  isoAppB = createApp(RootProbe)
  isoAppB.use(createFsusUI({ components: [], size: 'lg', locale: zhCN }))
  isoAppB.provide(ISOLATION_TENANT_KEY, 'beta')
  isoAppB.mount(isoMountB.value)
  isoMsgB = isoAppB.runWithContext(() => useFsusMessage())

  const cfgA = isoAppA.runWithContext(() => useFsusConfig())
  const cfgB = isoAppB.runWithContext(() => useFsusConfig())
  isoSummary.value = `${cfgA.value.size ?? 'none'}/${cfgB.value.size ?? 'none'}`
}

const isoShowA = () => {
  isoMsgA?.info({ message: h(IsoMessageVNode, { label: 'FromA' }), duration: 0 })
}

const isoShowB = () => {
  isoMsgB?.success({ message: h(IsoMessageVNode, { label: 'FromB' }), duration: 0 })
}

const isoCloseAllA = () => {
  isoMsgA?.closeAll()
}

const isoUnmountA = () => {
  isoAppA?.unmount()
  isoAppA = null
}

const isoUnmountB = () => {
  isoAppB?.unmount()
  isoAppB = null
}

const runIssue1152ReproCycle = () => {
  const mp = document.createElement('div')
  document.body.appendChild(mp)
  const tempApp = createApp({
    setup() {
      onMounted(() => {
        FsusMessage({ message: 'Message from application A', duration: 0 })
      })
      return () => null
    },
  })
  tempApp.use(createFsusUI({ components: [] }))
  tempApp.mount(mp)
  tempApp.unmount()
  mp.remove()
  isoReproHostCountAfterUnmount.value = document.querySelectorAll('[data-fsus-message-host]').length
}

onBeforeUnmount(() => {
  isoAppA?.unmount()
  isoAppB?.unmount()
})

// #1155, #1156, #1157 browser consumer contract state
const p3ConfirmResult = ref('idle')
const openP3Confirm = () => {
  void FsusMessageBox.confirm('Remove the document?', 'Delete document').then((res) => {
    p3ConfirmResult.value = res.ok ? 'confirmed' : 'cancelled'
  })
}

const p3GuardedMounted = ref(false)
const p3GuardedDrawerOpen = ref(false)
const p3GuardedDialogOpen = ref(false)
const openP3GuardedDrawer = () => {
  p3GuardedMounted.value = true
  p3GuardedDrawerOpen.value = true
}

const p3UnguardedMounted = ref(false)
const p3UnguardedDrawerOpen = ref(false)
const p3UnguardedDialogOpen = ref(false)
const openP3UnguardedDrawer = () => {
  p3UnguardedMounted.value = true
  p3UnguardedDrawerOpen.value = true
}

const p3LockedDrawerOpen = ref(false)
const p3LockedDialogOpen = ref(false)

const p3HeavyRendererRef = ref<InstanceType<typeof FsusMarkdownRenderer> | null>(null)
const p3RevealOutcome = ref('idle')
const p3HeavyMarkdown = [
  '## Heading witness ^harbor',
  '',
  '[Jump to code](#sample)',
  '',
  '```typescript',
  'const answer = 42',
  '```',
  '^sample',
  '',
  '$$',
  '\\begin{aligned}',
  'activation_{3} &= mermaid + katex + shiki \\\\',
  '\\end{aligned}',
  '$$',
  '',
  '```mermaid',
  'sequenceDiagram',
  '  Alice->>Bob: preview3 isolated frame',
  '```',
].join('\n')

const triggerP3RevealSample = async () => {
  const result = await p3HeavyRendererRef.value?.revealFragment('#sample')
  p3RevealOutcome.value = result
    ? `${result.ok}:${result.element?.tagName ?? ''}:${result.element?.id ?? ''}:${result.element?.dataset.codeHighlighted ?? ''}`
    : 'missing-ref'
}
// #1158, #1159, #1160, #1161 browser consumer contract state
const p4MarkdownContent = ref('# FsusUI Preview 4\n\nLocale and overflow test.\n')
const p4TableColumns: FsusTableColumnDef[] = [
  { key: 'title', prop: 'title', label: 'Title', minWidth: 240 },
  { key: 'actions', label: 'Actions', minWidth: 180 },
]
const p4TableRows = [
  { id: 1, title: 'FsusBlog v2 Architecture Guide' },
  { id: 2, title: 'Design Conformance Notes' },
]
const p4LastAction = ref('idle')
const toggleP4Locale = () => {
  localeOverride.value = localeOverride.value === 'zh-cn' ? 'en' : 'zh-cn'
}
const p5CheckTag = ref(true)
const p5Markdown = ref('# 预览第五版\n\n测试窄屏工具栏溢出测量与命令可达性。')

// #1165–#1171 preview.6 consumer contract state
const p6ActiveTab = ref('overview')
const p6StatusFilter = ref<string>('all')
const p6GroupFilter = ref<string>('open')
const p6RadioSizeSm = ref('all')
const p6RadioSizeMd = ref('open')
const p6CheckGroup = ref<string[]>(['docs'])
const p6DrawerOpen = ref(false)
const p6DrawerPlacement = ref<'right' | 'left' | 'top' | 'bottom'>('right')
const p6DialogOpen = ref(false)
const p6PopoverOpen = ref(false)
const p6TooltipOpen = ref(false)
const p6DropdownChoice = ref('none')

// #1172 preview.7 consumer contract state
const p7SelectValue = ref<string>('open')
const p7InlineSelectValue = ref<string>('alpha')
const p7AutoValue = ref('')
const p7CascaderValue = ref<Array<string | number>>([])
const p7ColorValue = ref('#2A599C')
const p7DateValue = ref<string | null>('2026-11-29')
const p7TimeValue = ref('09:30:00')
const p7TimeSelectValue = ref<string | null>('10:00')
const p7TreeValue = ref<string | number | null>('1-1')
const p7CascaderOptions = [
  {
    value: 'design',
    label: 'Design',
    children: [
      { value: 'tokens', label: 'Tokens' },
      { value: 'motion', label: 'Motion' },
    ],
  },
  {
    value: 'runtime',
    label: 'Runtime',
    children: [{ value: 'wasm', label: 'WASM' }],
  },
]
const p7TreeData = [
  {
    id: '1',
    label: 'Workspace',
    children: [
      { id: '1-1', label: 'Components' },
      { id: '1-2', label: 'Themes' },
    ],
  },
]
const p7FetchSuggestions = (query: string) => {
  const pool = ['Alpha', 'Beta', 'Gamma', 'Delta']
  const q = query.trim().toLowerCase()
  return pool.filter((item) => !q || item.toLowerCase().includes(q)).map((value) => ({ value }))
}

const markdownContent = [
  '# Draft milestone',
  '',
  'Native Markdown rendering and packaged worker verification.',
  '',
  ...Array.from({ length: 1800 }, (_, i) => `- Section ${i + 1}: FsusUI preview 2 packaged worker verification payload line with steady prose.`),
].join('\n')

const languageOptions = [
  { value: 'en', label: 'English' },
  { value: 'zh', label: '中文' },
  { value: 'ja', label: '日本語' },
]

const galleryImages = ['/images/fig-1.svg', '/images/fig-2.svg', '/images/fig-3.svg']
const segmentOptions = [
  { value: 'all', label: 'All' },
  { value: 'published', label: 'Published' },
  { value: 'draft', label: 'Draft' },
]

const handleCommand = (command: string | number | undefined) => {
  if (command !== undefined) selectedCommand.value = String(command)
}

const handleViewerClose = () => {
  viewerOpen.value = false
  viewerCloseCount.value += 1
}

onMounted(async () => {
  const root = document.documentElement
  root.dir = dirParam
  root.dataset.fsusTheme = themeParam
  root.classList.toggle('dark', themeParam === 'dark')
  root.classList.toggle('light', themeParam === 'light')

  if (activeRoute.value === 'isolation') {
    mountIsolationApps()
  }

  if (activeRoute.value === 'markdown') {
    const core = await ensureWasmReady()
    const md = await initMarkdownRuntime()
    const rendered = await renderMarkdownResultWithRuntime('# Preview baseline')
    if (core.ok && md.ok && rendered.ok) {
      wasmProbeStatus.value = 'ok'
      wasmProbeEngine.value = rendered.value.engine
      wasmProbeHtml.value = rendered.value.html
    } else {
      wasmProbeStatus.value = `error:${JSON.stringify({ core, md, rendered })}`
    }
  }
})
</script>

<template>
  <FsusConfigProvider :locale="activeLocale" :theme-mode="themeParam" :motion="motionConfig">
    <main class="contract-shell" :data-contract-route="activeRoute" data-contract-ready="true">
      <section v-if="activeRoute === 'core'" data-testid="core-contract">
        <div class="contract-toolbar">
          <FsusDropdown trigger="click" @command="handleCommand">
            <FsusButton variant="primary" data-testid="dropdown-trigger">
              Release channel
              <FsusIcon class="fsus-icon--right"><FsusIconArrowDown /></FsusIcon>
            </FsusButton>
            <template #dropdown>
              <FsusDropdownMenu data-testid="dropdown-menu">
                <FsusDropdownItem command="stable" data-testid="cmd-stable">Stable</FsusDropdownItem>
                <FsusDropdownItem command="preview" data-testid="cmd-preview">Preview</FsusDropdownItem>
                <FsusDropdownItem command="archived" disabled data-testid="cmd-archived">Archived</FsusDropdownItem>
                <FsusDropdownItem command="next" divided data-testid="cmd-next">Next</FsusDropdownItem>
              </FsusDropdownMenu>
            </template>
          </FsusDropdown>

          <FsusButton data-testid="outside-button">Outside focus target</FsusButton>

          <FsusButtonGroup data-testid="button-group">
            <FsusButton variant="primary" :icon="FsusIconArrowLeft">Prev</FsusButton>
            <FsusButton variant="primary">
              Next<FsusIcon class="fsus-icon--right"><FsusIconArrowRight /></FsusIcon>
            </FsusButton>
          </FsusButtonGroup>

          <FsusCheckTag v-model:checked="checkTagActive" data-testid="check-tag">
            Pinned filter
          </FsusCheckTag>
        </div>

        <FsusSegmentedControl
          v-model="segmentValue"
          :options="segmentOptions"
          data-testid="segmented-control"
        />

        <FsusDataList data-testid="data-list">
          <FsusCard header="Release Status">
            <FsusTag tone="info">v2.0.0</FsusTag>
            <FsusAlert title="Pure ESM consumer contract" tone="success" />
          </FsusCard>
        </FsusDataList>

        <FsusForm data-testid="a11y-form">
          <FsusFormItem label="Language">
            <FsusSelect v-model="selectedLanguage" :options="languageOptions" data-testid="language-select" />
          </FsusFormItem>
          <FsusFormItem label="Contact Email">
            <FsusInput
              id="contact-email"
              v-model="emailValue"
              aria-describedby="email-hint"
              required
              inputmode="email"
              data-testid="contact-email-input"
            />
            <template #help>
              <span id="email-hint">Work email</span>
            </template>
          </FsusFormItem>
        </FsusForm>

        <FsusTabs v-model="activeTab" data-testid="a11y-tabs">
          <FsusTabPane name="overview" label="Overview">
            <p data-testid="tab-overview-body">Overview content</p>
          </FsusTabPane>
          <FsusTabPane name="details" label="Details">
            <p data-testid="tab-details-body">Details content</p>
          </FsusTabPane>
        </FsusTabs>

        <FsusCopyableDetail label="API Token" value="fsus-preview-token" data-testid="copyable-detail" />

        <div class="contract-status">
          <span data-testid="selected-command">{{ selectedCommand }}</span>
          <span data-testid="check-tag-state">{{ String(checkTagActive) }}</span>
          <span data-testid="segment-state">{{ segmentValue }}</span>
        </div>
      </section>

      <section v-else-if="activeRoute === 'overlays'" data-testid="overlays-contract">
        <div class="contract-toolbar">
          <FsusButton variant="primary" data-testid="open-dialog-btn" @click="dialogOpen = true">
            Open dialog
          </FsusButton>
          <FsusButton variant="secondary" data-testid="open-viewer-btn" @click="viewerOpen = true">
            Open image viewer
          </FsusButton>
        </div>

        <FsusDialog v-model:open="dialogOpen" title="Confirm preview release">
          <p data-testid="dialog-body">Verify immutable candidate before publishing.</p>
          <template #footer>
            <FsusButton data-testid="dialog-cancel-btn" @click="dialogOpen = false">Cancel</FsusButton>
            <FsusButton variant="primary" data-testid="dialog-confirm-btn" @click="dialogOpen = false">
              Confirm
            </FsusButton>
          </template>
        </FsusDialog>

        <FsusImageViewer
          v-if="viewerOpen"
          :url-list="galleryImages"
          :initial-index="viewerIndex"
          @switch="(idx: number) => (viewerIndex = idx)"
          @close="handleViewerClose"
        />

        <div class="contract-status">
          <span data-testid="dialog-open-state">{{ String(dialogOpen) }}</span>
          <span data-testid="viewer-open-state">{{ String(viewerOpen) }}</span>
          <span data-testid="viewer-index-state">{{ viewerIndex }}</span>
          <span data-testid="viewer-close-count">{{ viewerCloseCount }}</span>
        </div>
      </section>

      <section v-else-if="activeRoute === 'markdown'" data-testid="markdown-contract">
        <div data-testid="wasm-probe-status">{{ wasmProbeStatus }}</div>
        <div data-testid="wasm-probe-engine">{{ wasmProbeEngine }}</div>
        <div data-testid="wasm-probe-html">{{ wasmProbeHtml }}</div>
        <FsusMarkdownRenderer :content="markdownContent" data-testid="markdown-renderer" />
      </section>

      <section v-else-if="activeRoute === 'isolation'" data-testid="isolation-contract">
        <div ref="isoMountA"></div>
        <div ref="isoMountB"></div>
        <div data-testid="iso-config-summary">{{ isoSummary }}</div>
        <div data-testid="iso-repro-hosts">{{ isoReproHostCountAfterUnmount }}</div>
        <div class="contract-toolbar">
          <FsusButton data-testid="iso-show-a" @click="isoShowA">Show A</FsusButton>
          <FsusButton data-testid="iso-show-b" @click="isoShowB">Show B</FsusButton>
          <FsusButton data-testid="iso-close-all-a" @click="isoCloseAllA">Close All A</FsusButton>
          <FsusButton data-testid="iso-unmount-a" @click="isoUnmountA">Unmount A</FsusButton>
          <FsusButton data-testid="iso-unmount-b" @click="isoUnmountB">Unmount B</FsusButton>
          <FsusButton data-testid="iso-run-repro" @click="runIssue1152ReproCycle">Run Repro</FsusButton>
        </div>
      </section>

      <section v-else-if="activeRoute === 'preview3'" data-testid="preview3-contract">
        <div class="contract-toolbar">
          <button id="p3-confirm-launch" type="button" @click="openP3Confirm">Delete document</button>
          <span data-testid="p3-confirm-result">{{ p3ConfirmResult }}</span>

          <button id="launch" type="button" @click="openP3GuardedDrawer">Open guarded drawer</button>
          <button id="launch-unguarded" type="button" @click="openP3UnguardedDrawer">Open unguarded drawer</button>
          <button id="launch-locked" type="button" @click="p3LockedDrawerOpen = true">Open locked drawer</button>
          <button id="p3-reveal-sample" type="button" @click="triggerP3RevealSample">Reveal #sample</button>
          <span data-testid="p3-reveal-outcome">{{ p3RevealOutcome }}</span>
        </div>

        <FsusDrawer
          v-if="p3GuardedMounted"
          v-model:open="p3GuardedDrawerOpen"
          title="Parent"
          :close-on-escape="!p3GuardedDialogOpen"
        >
          <button id="compare" type="button" @click="p3GuardedDialogOpen = true">Open dialog</button>
          <FsusDialog v-model:open="p3GuardedDialogOpen" title="Child" destroy-on-close>
            <textarea id="p3-source" aria-label="Source" readonly>Public demonstration source.</textarea>
          </FsusDialog>
        </FsusDrawer>

        <FsusDrawer
          v-if="p3UnguardedMounted"
          v-model:open="p3UnguardedDrawerOpen"
          title="Unguarded Parent"
          :close-on-escape="true"
        >
          <button id="compare-unguarded" type="button" @click="p3UnguardedDialogOpen = true">Open unguarded dialog</button>
          <FsusDialog v-model:open="p3UnguardedDialogOpen" title="Unguarded Child" destroy-on-close>
            <textarea id="p3-source-unguarded" aria-label="Unguarded Source" readonly>Unguarded child source.</textarea>
          </FsusDialog>
        </FsusDrawer>

        <FsusDrawer
          v-model:open="p3LockedDrawerOpen"
          title="Locked Parent"
          :close-on-escape="true"
        >
          <button id="compare-locked" type="button" @click="p3LockedDialogOpen = true">Open locked dialog</button>
          <FsusDialog v-model:open="p3LockedDialogOpen" title="Locked Child" :close-on-escape="false">
            <textarea id="p3-source-locked" aria-label="Locked Source" readonly>Locked child source.</textarea>
          </FsusDialog>
        </FsusDrawer>

        <FsusMarkdownRenderer
          ref="p3HeavyRendererRef"
          mode="article"
          :content="p3HeavyMarkdown"
          data-testid="p3-heavy-markdown"
        />
      </section>

      <section v-else-if="activeRoute === 'preview4'" data-testid="preview4-contract">
        <div class="contract-toolbar">
          <FsusButton id="p4-toggle-locale" size="sm" @click="toggleP4Locale">
            Toggle locale ({{ localeOverride }})
          </FsusButton>
          <span data-testid="p4-last-action">{{ p4LastAction }}</span>
        </div>

        <FsusSettingsSection title="System Overview" description="Preview 4 styled primitives (#1158)" data-testid="p4-settings-section">
          <FsusStatusSummary label="Service healthy" tone="success" data-testid="p4-status-summary">
            <FsusTag tone="success" size="sm">99.98%</FsusTag>
          </FsusStatusSummary>

          <FsusFormSection title="Account Details" description="Nested form section" data-testid="p4-nested-form-section">
            <FsusKeyValueGrid data-testid="p4-kv-grid">
              <FsusKeyValueItem label="Handle" value="admin" />
              <FsusKeyValueItem label="Version" value="2.0.0-preview.4" />
            </FsusKeyValueGrid>
            <FsusMetadataRow data-testid="p4-metadata-row">
              <FsusMetadataItem label="Region" value="ap-east-1" />
              <FsusMetadataItem label="Runtime" value="Vue 3.5" />
            </FsusMetadataRow>
            <FsusCopyableDetail
              label="SHA-256"
              value="0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
              data-testid="p4-copyable-detail"
            />
          </FsusFormSection>

          <FsusResourceList data-testid="p4-resource-list">
            <FsusResourceListItem title="Production Webhook" description="Delivers release notifications">
              <template #actions>
                <FsusInlineActions data-testid="p4-inline-actions">
                  <FsusButton variant="ghost" size="sm" data-testid="p4-btn-ghost">Ghost</FsusButton>
                  <FsusButton variant="secondary" size="sm" data-testid="p4-btn-secondary">Secondary</FsusButton>
                  <FsusButton variant="link" size="sm" data-testid="p4-btn-link">Link</FsusButton>
                  <FsusButton variant="danger" size="sm" data-testid="p4-btn-danger">Danger</FsusButton>
                  <FsusButton variant="ghost" tone="danger" size="sm" data-testid="p4-btn-quiet-danger">
                    Quiet Delete
                  </FsusButton>
                  <FsusButton tag="a" variant="primary" size="sm" href="#p4-anchor" data-testid="p4-btn-anchor">
                    Anchor CTA
                  </FsusButton>
                </FsusInlineActions>
              </template>
            </FsusResourceListItem>
          </FsusResourceList>

          <FsusDiagnosticsList data-testid="p4-diagnostics-list">
            <FsusDiagnosticsItem title="WASM Engine" detail="Initialized in 12ms" tone="success" />
            <FsusDiagnosticsItem title="Token Check" detail="Zero drift" tone="info" />
          </FsusDiagnosticsList>

          <FsusDangerZone title="Danger Zone" description="Irreversible repository operations" data-testid="p4-danger-zone">
            <FsusRiskNotice title="Audit Warning" description="Actions here are logged permanently." />
            <FsusDestructiveActionPanel title="Purge Cache" description="Clears compiled assets">
              <template #action>
                <FsusButton variant="ghost" tone="danger" size="sm">Purge</FsusButton>
              </template>
            </FsusDestructiveActionPanel>
          </FsusDangerZone>
        </FsusSettingsSection>

        <FsusInboxLayout data-testid="p4-inbox">
          <FsusSplitPane sidebar-width="240px" data-testid="p4-split-pane">
            <template #start>
              <FsusConversationList>
                <FsusConversationListItem title="Release Review" preview="Preview 4 visual fixes ready" active unread />
                <FsusConversationListItem title="Triage Queue" preview="4 issues resolved" />
              </FsusConversationList>
            </template>
            <template #end>
              <FsusThreadPanel>
                <FsusConversationContextBar title="Release Review" />
                <FsusMessageTimeline>
                  <FsusMessageBubble sender="Maintainer" direction="incoming" data-testid="p4-bubble-in">
                    Please verify light and dark themes at 375px.
                  </FsusMessageBubble>
                  <FsusMessageBubble sender="Reviewer" direction="outgoing" data-testid="p4-bubble-out">
                    Verified — zero overflow and clean focus states.
                  </FsusMessageBubble>
                </FsusMessageTimeline>
                <FsusReplyComposerShell>
                  <FsusInlineActions>
                    <FsusButton variant="primary" size="sm">Send reply</FsusButton>
                  </FsusInlineActions>
                </FsusReplyComposerShell>
              </FsusThreadPanel>
            </template>
          </FsusSplitPane>
        </FsusInboxLayout>

        <div data-testid="p4-editor-wrap" style="margin-top: 16px;">
          <FsusMarkdownEditor v-model="p4MarkdownContent" data-testid="p4-markdown-editor" />
        </div>

        <div style="margin-top: 16px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px;">
          <FsusTable
            :data="p4TableRows"
            :columns="p4TableColumns"
            row-key="id"
            data-testid="p4-table-auto"
          >
            <template #cell-actions="{ row }">
              <FsusInlineActions>
                <FsusButton variant="ghost" size="sm" @click="p4LastAction = `view-${row.id}`">View</FsusButton>
                <FsusButton variant="ghost" size="sm" @click="p4LastAction = `edit-${row.id}`">Edit</FsusButton>
                <FsusButton variant="ghost" tone="danger" size="sm" @click="p4LastAction = `delete-${row.id}`">Delete</FsusButton>
              </FsusInlineActions>
            </template>
          </FsusTable>

          <FsusTable
            :data="p4TableRows"
            :columns="p4TableColumns"
            row-key="id"
            responsive="scroll"
            data-testid="p4-table-scroll"
          >
            <template #cell-actions>
              <FsusInlineActions>
                <FsusButton variant="ghost" size="sm">View</FsusButton>
                <FsusButton variant="ghost" size="sm">Edit</FsusButton>
                <FsusButton variant="danger" size="sm">Delete</FsusButton>
              </FsusInlineActions>
            </template>
          </FsusTable>

          <FsusTable
            :data="p4TableRows"
            :columns="p4TableColumns"
            row-key="id"
            responsive="stack"
            data-testid="p4-table-stack"
          >
            <template #cell-actions>
              <FsusInlineActions>
                <FsusButton variant="ghost" size="sm">View</FsusButton>
                <FsusButton variant="ghost" tone="danger" size="sm">Delete</FsusButton>
              </FsusInlineActions>
            </template>
          </FsusTable>
        </div>
      </section>

      <section v-else-if="activeRoute === 'preview5'" data-testid="preview5-contract">
        <FsusSettingsSection title="Active Sessions (#1162)" description="Tags inside flex-column and grid containers keep intrinsic width">
          <FsusResourceList data-testid="p5-resource-list">
            <FsusResourceListItem title="Signed in · 2026/11/29 13:48:36">
              <FsusTag size="sm" tone="success" data-testid="p5-tag-in-resource">Current</FsusTag>
            </FsusResourceListItem>
          </FsusResourceList>

          <div
            data-testid="p5-grid-container"
            style="display: grid; gap: 8px; width: 100%;"
          >
            <FsusTag tone="info" data-testid="p5-tag-in-grid">Active</FsusTag>
            <FsusCheckTag v-model:checked="p5CheckTag" data-testid="p5-check-tag-in-grid">Filter</FsusCheckTag>
          </div>

          <div
            data-testid="p5-row-container"
            style="display: flex; align-items: center; gap: 8px; height: 48px;"
          >
            <FsusTag size="sm" tone="neutral" data-testid="p5-tag-in-row">Aligned</FsusTag>
            <span>Row label</span>
          </div>
        </FsusSettingsSection>

        <FsusInboxLayout data-testid="p5-inbox">
          <FsusThreadPanel>
            <FsusConversationContextBar data-testid="p5-ctx-untitled">
              <FsusTag size="sm" tone="success" data-testid="p5-ctx-tag">Open</FsusTag>
              <span data-testid="p5-ctx-meta-1">Account ticket</span>
              <span data-testid="p5-ctx-meta-2">Account 6e4249fe-0001</span>
            </FsusConversationContextBar>

            <FsusConversationContextBar title="Incident #42" data-testid="p5-ctx-titled">
              <FsusTag size="sm" tone="warning" data-testid="p5-ctx-titled-tag">Escalated</FsusTag>
              <span>Updated 2m ago</span>
            </FsusConversationContextBar>
          </FsusThreadPanel>
        </FsusInboxLayout>

        <div data-testid="p5-editor-wrap" style="margin-top: 16px;">
          <FsusMarkdownEditor
            v-model="p5Markdown"
            chrome="embedded"
            editor-profile="prose"
            data-testid="p5-markdown-editor"
          />
        </div>
      </section>

      <section v-else-if="activeRoute === 'preview6'" data-testid="preview6-contract" class="p6-page">
        <!-- #1167: SiteHeader maxWidth alignment -->
        <FsusSiteHeader max-width="76rem" data-testid="p6-site-header">
          <template #brand>
            <strong>FsusUI Preview 6</strong>
          </template>
          <template #nav>
            <span class="p6-header-nav">Overview</span>
            <span class="p6-header-nav">Diagnostics</span>
          </template>
          <template #actions>
            <FsusButton variant="default" size="sm" data-testid="p6-open-drawer-btn" @click="p6DrawerOpen = true">
              Drawer
            </FsusButton>
          </template>
        </FsusSiteHeader>

        <div class="p6-workspace" data-testid="p6-workspace">
          <!-- #1165: Tabs sliding indicator & pane transition -->
          <section class="p6-section" data-testid="p6-tabs-section">
            <FsusTabs v-model="p6ActiveTab" variant="line" data-testid="p6-tabs">
              <FsusTabPane name="overview" label="Overview">
                <p data-testid="p6-pane-overview">Overview tab panel content.</p>
              </FsusTabPane>
              <FsusTabPane name="architecture" label="Architecture & Motion">
                <p data-testid="p6-pane-architecture">Architecture tab panel content.</p>
              </FsusTabPane>
              <FsusTabPane name="verification" label="Verification">
                <p data-testid="p6-pane-verification">Verification tab panel content.</p>
              </FsusTabPane>
            </FsusTabs>
          </section>

          <!-- #1166: Single-root FsusSelect with scoped CSS + slot FsusOption labels before opening -->
          <section class="p6-section" data-testid="p6-select-section">
            <FsusCollectionToolbar data-testid="p6-toolbar">
              <div class="p6-toolbar-controls">
                <FsusSelect
                  v-model="p6StatusFilter"
                  class="p6-scoped-select"
                  data-testid="p6-select-scoped"
                >
                  <FsusOption value="all" label="All statuses" />
                  <FsusOption value="open" label="Open issues" />
                  <FsusOption value="closed" label="Closed issues" />
                </FsusSelect>
                <FsusSelect
                  v-model="p6GroupFilter"
                  class="p6-scoped-select"
                  data-testid="p6-select-grouped"
                >
                  <FsusOptionGroup label="Workflow">
                    <FsusOption value="open">Open items</FsusOption>
                    <FsusOption value="triaged" label="Triaged items" />
                  </FsusOptionGroup>
                </FsusSelect>
              </div>
              <template #end>
                <FsusButton variant="default" size="sm">Export</FsusButton>
              </template>
            </FsusCollectionToolbar>
          </section>

          <!-- #1169: Subtree data-fsus-density token inheritance -->
          <section class="p6-section" data-testid="p6-density-section">
            <div class="p6-density-row" data-testid="p6-density-default">
              <FsusButton variant="default" data-testid="p6-density-default-btn">Default 44px</FsusButton>
              <FsusInput placeholder="Default input" data-testid="p6-density-default-input" />
            </div>
            <div class="p6-density-row" data-fsus-density="compact" data-testid="p6-density-compact">
              <FsusButton variant="default" data-testid="p6-density-compact-btn">Compact 40px</FsusButton>
              <FsusInput placeholder="Compact input" data-testid="p6-density-compact-input" />
              <FsusSelect
                v-model="p6StatusFilter"
                class="p6-scoped-select"
                data-testid="p6-density-compact-select"
              >
                <FsusOption value="all" label="All statuses" />
                <FsusOption value="open" label="Open issues" />
              </FsusSelect>
            </div>
            <div class="p6-density-row" data-fsus-density="spacious" data-testid="p6-density-spacious">
              <FsusButton variant="default" data-testid="p6-density-spacious-btn">Spacious 48px</FsusButton>
              <FsusInput placeholder="Spacious input" data-testid="p6-density-spacious-input" />
            </div>
          </section>

          <!-- #1170: FsusRadioButton & FsusCheckboxButton styling and connected groups -->
          <section class="p6-section" data-testid="p6-radio-section">
            <div class="p6-button-groups">
              <FsusRadioGroup v-model="p6RadioSizeSm" size="sm" data-testid="p6-radio-group-sm">
                <FsusRadioButton value="all" label="All" data-testid="p6-radio-btn-sm-1" />
                <FsusRadioButton value="open" label="Open" data-testid="p6-radio-btn-sm-2" />
                <FsusRadioButton value="closed" label="Closed" disabled data-testid="p6-radio-btn-sm-3" />
              </FsusRadioGroup>

              <FsusRadioGroup v-model="p6RadioSizeMd" data-testid="p6-radio-group-md">
                <FsusRadioButton value="open" label="Active" data-testid="p6-radio-btn-md-1" />
                <FsusRadioButton value="archived" label="Archived" data-testid="p6-radio-btn-md-2" />
              </FsusRadioGroup>

              <FsusCheckboxGroup v-model="p6CheckGroup" size="sm" data-testid="p6-check-group-sm">
                <FsusCheckboxButton value="docs" label="Docs" data-testid="p6-check-btn-1" />
                <FsusCheckboxButton value="tests" label="Tests" data-testid="p6-check-btn-2" />
                <FsusCheckboxButton value="ci" label="CI" data-testid="p6-check-btn-3" />
              </FsusCheckboxGroup>
            </div>
          </section>

          <!-- #1168: Borderless FsusResourceList & centered FsusEmptySelectionState -->
          <section class="p6-section" data-testid="p6-primitives-section">
            <FsusCard title="Embedded Sessions" data-testid="p6-borderless-card">
              <FsusResourceList borderless data-testid="p6-borderless-list">
                <FsusResourceListItem title="macOS · Safari" description="Current session" />
                <FsusResourceListItem title="Linux · Chromium" description="2 hours ago" />
              </FsusResourceList>
            </FsusCard>

            <div class="p6-split-host" data-testid="p6-split-host">
              <FsusSplitPane data-testid="p6-split-pane">
                <template #start>
                  <FsusInboxEmptyState
                    title="Inbox empty"
                    description="No unread notifications."
                    data-testid="p6-inbox-empty"
                  />
                </template>
                <template #end>
                  <FsusThreadPanel>
                    <FsusEmptySelectionState
                      title="No conversation selected"
                      description="Pick a conversation from the list to inspect its messages."
                      data-testid="p6-empty-selection"
                    />
                  </FsusThreadPanel>
                </template>
              </FsusSplitPane>
            </div>
          </section>

          <!-- #1171: Overlay enter/leave transitions -->
          <section class="p6-section" data-testid="p6-overlays-section">
            <div class="p6-overlay-triggers">
              <FsusButton variant="default" size="sm" data-testid="p6-open-dialog-btn" @click="p6DialogOpen = true">
                Open Dialog
              </FsusButton>
              <FsusButton
                variant="default"
                size="sm"
                data-testid="p6-open-drawer-left-btn"
                @click="p6DrawerPlacement = 'left'; p6DrawerOpen = true"
              >
                Open Left Drawer
              </FsusButton>
              <FsusDropdown
                trigger="click"
                placement="bottom-start"
                @command="(cmd) => (p6DropdownChoice = String(cmd ?? ''))"
              >
                <FsusButton variant="default" size="sm" data-testid="p6-dropdown-btn">
                  Dropdown ({{ p6DropdownChoice }})
                </FsusButton>
                <template #dropdown>
                  <FsusDropdownMenu>
                    <FsusDropdownItem command="inspect" data-testid="p6-dd-item-inspect">Inspect</FsusDropdownItem>
                    <FsusDropdownItem command="archive" data-testid="p6-dd-item-archive">Archive</FsusDropdownItem>
                  </FsusDropdownMenu>
                </template>
              </FsusDropdown>
              <FsusPopover v-model:open="p6PopoverOpen" title="Motion Policy" content="Compositor-only settle." placement="top">
                <template #reference>
                  <FsusButton variant="default" size="sm" data-testid="p6-popover-btn">Popover</FsusButton>
                </template>
              </FsusPopover>
              <FsusTooltip v-model:open="p6TooltipOpen" trigger="click" content="Tooltip settle" placement="top">
                <FsusButton variant="default" size="sm" data-testid="p6-tooltip-btn">Tooltip</FsusButton>
              </FsusTooltip>
            </div>

            <FsusDrawer v-model:open="p6DrawerOpen" :placement="p6DrawerPlacement" title="Preview 6 Drawer">
              <p data-testid="p6-drawer-body">Drawer animated along placement axis.</p>
            </FsusDrawer>
            <FsusDialog v-model:open="p6DialogOpen" title="Preview 6 Dialog">
              <p data-testid="p6-dialog-body">Dialog animated with overlay settle.</p>
            </FsusDialog>
          </section>
        </div>
      </section>

      <section v-else-if="activeRoute === 'preview7'" data-testid="preview7-contract" class="p7-page">
        <header class="p7-header">
          <h1 class="p7-title">FsusUI Preview 7 — Selector &amp; Form Picker Motion (#1172)</h1>
          <p class="p7-subtitle" data-testid="p7-outside-target">
            Unified fsus-floating enter/leave transitions and smooth single-chevron rotation across all 8 form popups.
          </p>
        </header>

        <div class="p7-grid">
          <div class="p7-field">
            <span class="p7-label">FsusSelect (teleported)</span>
            <FsusSelect v-model="p7SelectValue" data-testid="p7-select">
              <FsusOption value="open" label="Open issues" />
              <FsusOption value="in-progress" label="In progress" />
              <FsusOption value="closed" label="Closed issues" />
            </FsusSelect>
          </div>

          <div class="p7-field">
            <span class="p7-label">FsusSelect (teleported: false)</span>
            <FsusSelect v-model="p7InlineSelectValue" :teleported="false" data-testid="p7-select-inline">
              <FsusOption value="alpha" label="Alpha channel" />
              <FsusOption value="beta" label="Beta channel" />
              <FsusOption value="gamma" label="Gamma channel" />
            </FsusSelect>
          </div>

          <div class="p7-field">
            <span class="p7-label">FsusAutocomplete</span>
            <FsusAutocomplete
              v-model="p7AutoValue"
              :fetch-suggestions="p7FetchSuggestions"
              :debounce-ms="0"
              placeholder="Search Greek letter"
              data-testid="p7-autocomplete"
            />
          </div>

          <div class="p7-field">
            <span class="p7-label">FsusCascader</span>
            <FsusCascader
              v-model="p7CascaderValue"
              :options="p7CascaderOptions"
              placeholder="Choose category"
              data-testid="p7-cascader"
            />
          </div>

          <div class="p7-field">
            <span class="p7-label">FsusTreeSelect</span>
            <FsusTreeSelect
              v-model="p7TreeValue"
              :data="p7TreeData"
              placeholder="Choose node"
              data-testid="p7-tree-select"
            />
          </div>

          <div class="p7-field">
            <span class="p7-label">FsusTimeSelect</span>
            <FsusTimeSelect
              v-model="p7TimeSelectValue"
              start="09:00"
              end="12:00"
              step="00:30"
              data-testid="p7-time-select"
            />
          </div>

          <div class="p7-field">
            <span class="p7-label">FsusDatePicker</span>
            <FsusDatePicker v-model="p7DateValue" data-testid="p7-date-picker" />
          </div>

          <div class="p7-field">
            <span class="p7-label">FsusTimePicker</span>
            <FsusTimePicker v-model="p7TimeValue" data-testid="p7-time-picker" />
          </div>

          <div class="p7-field">
            <span class="p7-label">FsusColorPicker</span>
            <FsusColorPicker v-model="p7ColorValue" data-testid="p7-color-picker" />
          </div>
        </div>
      </section>

      <section v-else>
        <h1>FsusUI 2.0 Public API Consumer Contract Fixture</h1>
        <nav aria-label="Contract routes">
          <ul>
            <li><a href="/core">Core &amp; Dropdown contract</a></li>
            <li><a href="/overlays">Dialog &amp; ImageViewer contract</a></li>
            <li><a href="/ssr/closed">SSR + Strict CSP contract</a></li>
          </ul>
        </nav>
      </section>
    </main>
  </FsusConfigProvider>
</template>

<style scoped>
.p6-page {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.p6-workspace {
  width: min(76rem, 100%);
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.p6-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.p6-toolbar-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}

.p6-scoped-select {
  inline-size: 10rem;
  max-inline-size: 10rem;
}

.p6-density-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}

.p6-button-groups {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 16px;
}

.p6-split-host {
  min-height: 320px;
  display: flex;
  flex-direction: column;
}

.p6-split-host :deep(.fsus-split-pane) {
  min-height: 320px;
}

.p6-overlay-triggers {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}

.p7-page {
  width: min(64rem, 100%);
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.p7-header {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.p7-title {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
}

.p7-subtitle {
  margin: 0;
  font-size: 14px;
  color: var(--fsus-color-text-quiet);
}

.p7-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 16px;
  align-items: start;
}

.p7-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.p7-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--fsus-color-text-quiet);
}
</style>
