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
  FsusButton,
  FsusButtonGroup,
  FsusCard,
  FsusCheckTag,
  FsusConfigProvider,
  FsusConversationContextBar,
  FsusConversationList,
  FsusConversationListItem,
  FsusCopyableDetail,
  FsusDangerZone,
  FsusDataList,
  FsusDestructiveActionPanel,
  FsusDiagnosticsItem,
  FsusDiagnosticsList,
  FsusDialog,
  FsusDrawer,
  FsusDropdown,
  FsusDropdownItem,
  FsusDropdownMenu,
  FsusForm,
  FsusFormItem,
  FsusFormSection,
  FsusIcon,
  FsusImageViewer,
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
  FsusReplyComposerShell,
  FsusResourceList,
  FsusResourceListItem,
  FsusRiskNotice,
  FsusSegmentedControl,
  FsusSelect,
  FsusSettingsSection,
  FsusSplitPane,
  FsusStatusSummary,
  FsusTabPane,
  FsusTable,
  FsusTabs,
  FsusTag,
  FsusThreadPanel,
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
  <FsusConfigProvider :locale="activeLocale" :theme-mode="themeParam">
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
