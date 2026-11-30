import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createSSRApp, defineComponent, h, nextTick, ref } from 'vue'
import { renderToString } from 'vue/server-renderer'
import {
  FsusCheckboxButton,
  FsusCheckboxGroup,
  FsusConfigProvider,
  FsusDialog,
  FsusDrawer,
  FsusDropdown,
  FsusDropdownItem,
  FsusDropdownMenu,
  FsusEmptySelectionState,
  FsusForm,
  FsusFormItem,
  FsusInboxEmptyState,
  FsusOption,
  FsusOptionGroup,
  FsusPopover,
  FsusPublicShell,
  FsusRadioButton,
  FsusRadioGroup,
  FsusResourceList,
  FsusResourceListItem,
  FsusSelect,
  FsusSiteHeader,
  FsusTabPane,
  FsusTabs,
  FsusTooltip,
} from '../index'

const here = path.dirname(fileURLToPath(import.meta.url))
const generatedTokensCssPath = path.resolve(
  here,
  '../../../theme/src/generated/tokens.css',
)

describe('preview.6 issue regressions (#1165–#1171)', () => {
  const mountedWrappers: Array<{ unmount: () => void }> = []

  afterEach(() => {
    while (mountedWrappers.length > 0) {
      mountedWrappers.pop()?.unmount()
    }
    document.body.innerHTML = ''
  })

  it('#1165: FsusTabs renders sliding indicator for line variant, animates switched panes without duplicate tabpanels, and forwards motion config', async () => {
    const active = ref('overview')
    const wrapper = mount(
      defineComponent({
        setup() {
          return () =>
            h(FsusConfigProvider, { motion: { mode: 'reduced' } }, () =>
              h(
                FsusTabs,
                {
                  modelValue: active.value,
                  'onUpdate:modelValue': (v: string | number) => (active.value = String(v)),
                  variant: 'line',
                },
                () => [
                  h(FsusTabPane, { name: 'overview', label: 'Overview' }, () => h('p', 'Overview body')),
                  h(FsusTabPane, { name: 'metrics', label: 'Metrics' }, () => h('p', 'Metrics body')),
                ],
              ),
            )
        },
      }),
    )
    mountedWrappers.push(wrapper)

    const root = wrapper.find('.fsus-tabs')
    expect(root.attributes('data-fsus-motion')).toBe('reduced')
    expect(root.attributes('data-pane-animated')).toBeUndefined()
    expect(wrapper.find('.fsus-tabs__indicator').exists()).toBe(true)
    expect(wrapper.findAll('[role="tabpanel"]')).toHaveLength(1)

    await wrapper.findAll('[role="tab"]')[1]!.trigger('click')
    await nextTick()

    expect(active.value).toBe('metrics')
    expect(root.attributes('data-pane-animated')).toBe('')
    expect(wrapper.findAll('[role="tabpanel"]')).toHaveLength(1)
    expect(wrapper.find('[role="tabpanel"]').text()).toContain('Metrics body')

    // Non-line variants omit sliding underline indicator
    const cardWrapper = mount(FsusTabs, {
      props: { modelValue: 'a', variant: 'card' },
      slots: {
        default: () => [h(FsusTabPane, { name: 'a', label: 'A' }, () => h('p', 'A'))],
      },
    })
    mountedWrappers.push(cardWrapper)
    expect(cardWrapper.find('.fsus-tabs__indicator').exists()).toBe(false)
  })

  it('#1166: FsusSelect renders a single root element, resolves slot FsusOption/FsusOptionGroup labels before opening and in SSR, and handles inline selection', async () => {
    const selected = ref<string>('all')
    const wrapper = mount(
      defineComponent({
        setup() {
          return () =>
            h(
              FsusSelect,
              {
                modelValue: selected.value,
                'onUpdate:modelValue': (v: unknown) => (selected.value = String(v)),
                class: 'compact-filter',
                'data-testid': 'slot-select',
                teleported: false,
              },
              () => [
                h(FsusOption, { value: 'all', label: 'All statuses' }),
                h(FsusOptionGroup, { label: 'Active' }, () => [
                  h(FsusOption, { value: 'open' }, () => 'Open tickets'),
                  h(FsusOption, { value: 'pending', label: 'Pending review' }),
                ]),
              ],
            )
        },
      }),
      { attachTo: document.body },
    )
    mountedWrappers.push(wrapper)

    // Single root element accepts consumer classes & attributes directly
    expect(wrapper.element.nodeType).toBe(Node.ELEMENT_NODE)
    expect((wrapper.element as HTMLElement).classList.contains('fsus-select')).toBe(true)
    expect((wrapper.element as HTMLElement).classList.contains('compact-filter')).toBe(true)
    expect(wrapper.attributes('data-testid')).toBe('slot-select')

    // Displays human label BEFORE opening
    expect(wrapper.find('.fsus-select__value').text()).toBe('All statuses')

    // Slot-text-only option inside FsusOptionGroup also resolves before opening
    selected.value = 'open'
    await nextTick()
    expect(wrapper.find('.fsus-select__value').text()).toBe('Open tickets')

    // Inline (teleported=false) dropdown opens and selects cleanly without root click conflict
    await wrapper.trigger('click')
    await nextTick()
    const options = wrapper.findAll('[role="option"]')
    expect(options).toHaveLength(3)
    await options[2]!.trigger('click')
    await nextTick()
    expect(selected.value).toBe('pending')
    expect(wrapper.find('.fsus-select__value').text()).toBe('Pending review')
    expect(wrapper.attributes('aria-expanded')).toBe('false')
    expect(wrapper.attributes('data-open')).toBeUndefined()
    // Wait for fsus-floating leave transition frame in jsdom
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    )
    await nextTick()
    expect(wrapper.find('.fsus-select__dropdown').exists()).toBe(false)

    // SSR also resolves slot option label with zero leaked teleports
    const ssrApp = createSSRApp({
      render() {
        return h(
          FsusSelect,
          { modelValue: 'open' },
          () => [
            h(FsusOption, { value: 'all', label: 'All statuses' }),
            h(FsusOption, { value: 'open' }, () => 'Open tickets'),
          ],
        )
      },
    })
    const ctx: { teleports?: Record<string, string> } = {}
    const html = await renderToString(ssrApp, ctx)
    expect(html).toContain('Open tickets')
    expect(ctx.teleports ?? {}).toEqual({})
  })

  it('#1167: FsusSiteHeader applies optional maxWidth prop as --fsus-site-header-max-width and FsusPublicShell forwards it', () => {
    const customHeader = mount(FsusSiteHeader, {
      props: { maxWidth: '76rem' },
      slots: { brand: () => h('span', 'Brand') },
    })
    mountedWrappers.push(customHeader)
    expect(customHeader.attributes('style')).toContain('--fsus-site-header-max-width: 76rem')

    const defaultHeader = mount(FsusSiteHeader, {
      slots: { brand: () => h('span', 'Default') },
    })
    mountedWrappers.push(defaultHeader)
    expect(defaultHeader.attributes('style')).toBeUndefined()

    const shell = mount(FsusPublicShell, {
      props: { maxWidth: '80rem' },
      slots: {
        brand: () => h('span', 'Workspace'),
        default: () => h('p', 'Content'),
      },
    })
    mountedWrappers.push(shell)
    expect(shell.find('.fsus-site-header').attributes('style')).toContain(
      '--fsus-site-header-max-width: 80rem',
    )
  })

  it('#1168: FsusResourceList supports borderless mode and FsusEmptySelectionState / FsusInboxEmptyState render title, description, and actions', () => {
    const borderlessList = mount(FsusResourceList, {
      props: { borderless: true },
      slots: {
        default: () => h(FsusResourceListItem, { title: 'Row 1' }),
      },
    })
    mountedWrappers.push(borderlessList)
    expect(borderlessList.attributes('data-borderless')).toBe('')

    const emptySel = mount(FsusEmptySelectionState, {
      props: {
        title: 'No thread selected',
        description: 'Choose a thread from the left list.',
      },
      slots: {
        actions: () => h('button', { type: 'button' }, 'New thread'),
      },
    })
    mountedWrappers.push(emptySel)
    expect(emptySel.classes()).toContain('fsus-empty-selection-state')
    expect(emptySel.find('.fsus-empty-state__title').text()).toBe('No thread selected')
    expect(emptySel.find('.fsus-empty-state__description').text()).toBe(
      'Choose a thread from the left list.',
    )
    expect(emptySel.find('.fsus-empty-state__actions button').text()).toBe('New thread')

    const inboxEmpty = mount(FsusInboxEmptyState, {
      slots: { default: () => h('p', 'All caught up') },
    })
    mountedWrappers.push(inboxEmpty)
    expect(inboxEmpty.classes()).toContain('fsus-inbox-empty-state')
    expect(inboxEmpty.find('.fsus-empty-state__title').exists()).toBe(false)
    expect(inboxEmpty.text()).toContain('All caught up')
  })

  it('#1169: generated tokens.css re-binds --fsus-control-height and motion aliases inside density and motion attribute selectors', () => {
    const css = readFileSync(generatedTokensCssPath, 'utf8')
    expect(css).toMatch(
      /\[data-fsus-density="compact"\]\s*\{[^}]*--fsus-density-control-default-y:\s*40px;[^}]*--fsus-control-height:\s*var\(--fsus-density-control-default-y\);/s,
    )
    expect(css).toMatch(
      /\[data-fsus-density="spacious"\]\s*\{[^}]*--fsus-density-control-default-y:\s*48px;[^}]*--fsus-control-height:\s*var\(--fsus-density-control-default-y\);/s,
    )
    expect(css).toMatch(
      /\[data-fsus-motion="reduced"\]\s*\{[^}]*--fsus-motion-panel:\s*var\(--fsus-motion-duration-panel\);/s,
    )
    expect(css).toMatch(
      /\[data-fsus-motion="disabled"\]\s*\{[^}]*--fsus-motion-overlay:\s*var\(--fsus-motion-duration-overlay\);/s,
    )
  })

  it('#1170: FsusRadioButton and FsusCheckboxButton resolve group/form/explicit size and disabled states cleanly', async () => {
    const radioVal = ref('all')
    const checkVals = ref<string[]>(['docs'])

    const wrapper = mount(
      defineComponent({
        setup() {
          return () =>
            h(FsusForm, {}, () => [
              h(FsusFormItem, { label: 'Filter' }, () =>
                h(
                  FsusRadioGroup,
                  {
                    modelValue: radioVal.value,
                    'onUpdate:modelValue': (v: unknown) => (radioVal.value = String(v)),
                    size: 'sm',
                  },
                  () => [
                    h(FsusRadioButton, { value: 'all', label: 'All' }),
                    h(FsusRadioButton, { value: 'open', label: 'Open', disabled: true }),
                  ],
                ),
              ),
              h(
                FsusCheckboxGroup,
                {
                  modelValue: checkVals.value,
                  'onUpdate:modelValue': (v: unknown) => (checkVals.value = v as string[]),
                  size: 'lg',
                },
                () => [
                  h(FsusCheckboxButton, { value: 'docs', label: 'Docs' }),
                  h(FsusCheckboxButton, { value: 'tests', label: 'Tests' }),
                ],
              ),
            ])
        },
      }),
    )
    mountedWrappers.push(wrapper)

    const radioBtns = wrapper.findAll('.fsus-radio-button')
    expect(radioBtns).toHaveLength(2)
    expect(radioBtns[0]!.attributes('data-size')).toBe('sm')
    expect(radioBtns[0]!.attributes('data-checked')).toBe('')
    expect(radioBtns[1]!.attributes('data-disabled')).toBe('')
    expect(radioBtns[1]!.attributes('disabled')).toBe('')

    const checkBtns = wrapper.findAll('.fsus-checkbox-button')
    expect(checkBtns).toHaveLength(2)
    expect(checkBtns[0]!.attributes('data-size')).toBe('lg')
    expect(checkBtns[0]!.attributes('data-checked')).toBe('')
    await checkBtns[1]!.trigger('click')
    await nextTick()
    expect(checkVals.value).toEqual(['docs', 'tests'])
  })

  it('#1171: closed overlays emit zero SSR teleports and propagate data-fsus-motion and data-placement when opened', async () => {
    const ssrApp = createSSRApp({
      render() {
        return h('div', [
          h(FsusDrawer, { open: false, title: 'Nav' }, () => h('p', 'Drawer')),
          h(FsusDialog, { open: false, title: 'Confirm' }, () => h('p', 'Dialog')),
          h(
            FsusDropdown,
            {},
            {
              default: () => h('button', 'Menu'),
              dropdown: () => h(FsusDropdownMenu, {}, () => [h(FsusDropdownItem, { command: 'a' }, () => 'A')]),
            },
          ),
          h(
            FsusPopover,
            { content: 'Details' },
            { reference: () => h('button', 'Info') },
          ),
          h(FsusTooltip, { content: 'Hint' }, () => h('button', 'Hover')),
        ])
      },
    })
    const ctx: { teleports?: Record<string, string> } = {}
    await renderToString(ssrApp, ctx)
    expect(ctx.teleports ?? {}).toEqual({})

    // Mounted with reduced motion config propagates data-fsus-motion onto teleported overlays
    const drawerOpen = ref(true)
    const dialogOpen = ref(true)
    const popoverOpen = ref(true)
    const tooltipOpen = ref(true)

    const wrapper = mount(
      defineComponent({
        setup() {
          return () =>
            h(FsusConfigProvider, { motion: { mode: 'reduced' } }, () => [
              h(FsusDrawer, { open: drawerOpen.value, placement: 'left', title: 'Menu' }, () =>
                h('p', 'Drawer body'),
              ),
              h(FsusDialog, { open: dialogOpen.value, title: 'Confirm' }, () => h('p', 'Dialog body')),
              h(
                FsusDropdown,
                { placement: 'top-start' },
                {
                  default: () => h('button', { id: 'p6-dd-trigger', type: 'button' }, 'Drop'),
                  dropdown: () =>
                    h(FsusDropdownMenu, {}, () => [h(FsusDropdownItem, { command: 'one' }, () => 'One')]),
                },
              ),
              h(
                FsusPopover,
                { open: popoverOpen.value, placement: 'right', content: 'Popover body' },
                { reference: () => h('button', { type: 'button' }, 'Pop') },
              ),
              h(
                FsusTooltip,
                { open: tooltipOpen.value, placement: 'top', content: 'Tooltip body' },
                () => h('button', { type: 'button' }, 'Tip'),
              ),
            ])
        },
      }),
      { attachTo: document.body },
    )
    mountedWrappers.push(wrapper)
    await nextTick()

    const drawerOverlay = document.body.querySelector<HTMLElement>('.fsus-drawer-overlay')
    const dialogOverlay = document.body.querySelector<HTMLElement>('.fsus-dialog-overlay')
    const popoverEl = document.body.querySelector<HTMLElement>('.fsus-popover')
    const tooltipEl = document.body.querySelector<HTMLElement>('.fsus-tooltip')

    expect(drawerOverlay?.getAttribute('data-fsus-motion')).toBe('reduced')
    expect(drawerOverlay?.getAttribute('data-placement')).toBe('left')
    expect(dialogOverlay?.getAttribute('data-fsus-motion')).toBe('reduced')
    expect(popoverEl?.getAttribute('data-fsus-motion')).toBe('reduced')
    expect(popoverEl?.getAttribute('data-placement')).toBe('right')
    expect(tooltipEl?.getAttribute('data-fsus-motion')).toBe('reduced')
    expect(tooltipEl?.getAttribute('data-placement')).toBe('top')

    document.getElementById('p6-dd-trigger')?.click()
    await nextTick()
    const dropdownEl = document.body.querySelector<HTMLElement>('.fsus-dropdown__popper')
    expect(dropdownEl?.getAttribute('data-fsus-motion')).toBe('reduced')
    expect(dropdownEl?.getAttribute('data-placement')).toBe('top-start')
  })
})
