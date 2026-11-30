import { afterEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createSSRApp, defineComponent, h, nextTick, ref } from 'vue'
import { renderToString } from 'vue/server-renderer'
import {
  FsusAutocomplete,
  FsusCascader,
  FsusColorPicker,
  FsusConfigProvider,
  FsusDatePicker,
  FsusOption,
  FsusSelect,
  FsusTimePicker,
  FsusTimeSelect,
  FsusTreeSelect,
} from '../index'

const waitLeaveFrame = async () => {
  await nextTick()
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    ),
  )
  await nextTick()
}

describe('preview.7 issue #1172: fsus-floating transitions and rotating chevrons across FsusSelect and form pickers', () => {
  const mountedWrappers: Array<{ unmount: () => void }> = []

  afterEach(() => {
    while (mountedWrappers.length > 0) {
      mountedWrappers.pop()?.unmount()
    }
    document.body.innerHTML = ''
  })

  it('emits zero SSR teleports when all 8 selector/picker components are closed', async () => {
    const ssrApp = createSSRApp({
      render() {
        return h('div', [
          h(FsusSelect, { modelValue: 'a', options: [{ value: 'a', label: 'Alpha' }] }),
          h(FsusAutocomplete, {
            modelValue: '',
            fetchSuggestions: () => [{ value: 'Alpha' }],
          }),
          h(FsusCascader, {
            modelValue: [],
            options: [{ value: 'cn', label: 'China' }],
          }),
          h(FsusColorPicker, { modelValue: '#2A599C' }),
          h(FsusDatePicker, { modelValue: '2026-11-29' }),
          h(FsusTimePicker, { modelValue: '09:30:00' }),
          h(FsusTimeSelect, { modelValue: '09:30' }),
          h(FsusTreeSelect, {
            modelValue: null,
            data: [{ id: '1', label: 'Root' }],
          }),
        ])
      },
    })

    const ctx: { teleports?: Record<string, string> } = {}
    const html = await renderToString(ssrApp, ctx)
    expect(html).toContain('fsus-select')
    expect(html).toContain('fsus-autocomplete')
    expect(html).toContain('fsus-cascader')
    expect(ctx.teleports ?? {}).toEqual({})
  })

  it('FsusSelect, FsusCascader, FsusTreeSelect, and FsusTimeSelect rotate a single chevron icon via data-open instead of swapping icons', async () => {
    const wrapper = mount(
      defineComponent({
        setup() {
          const selectVal = ref('a')
          const cascaderVal = ref<Array<string | number>>([])
          const treeVal = ref<string | number | null>(null)
          const timeVal = ref<string | null>(null)
          return () =>
            h(FsusConfigProvider, { motion: { mode: 'reduced' } }, () => [
              h(
                FsusSelect,
                {
                  modelValue: selectVal.value,
                  'onUpdate:modelValue': (v: unknown) => (selectVal.value = String(v)),
                  'data-testid': 't-select',
                },
                () => [
                  h(FsusOption, { value: 'a', label: 'Alpha' }),
                  h(FsusOption, { value: 'b', label: 'Beta' }),
                ],
              ),
              h(FsusCascader, {
                modelValue: cascaderVal.value,
                'onUpdate:modelValue': (v: unknown) => (cascaderVal.value = v as Array<string | number>),
                options: [{ value: 'x', label: 'X' }],
              }),
              h(FsusTreeSelect, {
                modelValue: treeVal.value,
                'onUpdate:modelValue': (v: unknown) => (treeVal.value = v as string | number | null),
                data: [{ id: '1', label: 'Node 1' }],
              }),
              h(FsusTimeSelect, {
                modelValue: timeVal.value,
                'onUpdate:modelValue': (v: unknown) => (timeVal.value = v as string | null),
                start: '09:00',
                end: '10:00',
                step: '00:30',
              }),
            ])
        },
      }),
      { attachTo: document.body },
    )
    mountedWrappers.push(wrapper)

    const comboboxes = wrapper.findAll('[role="combobox"]')
    expect(comboboxes).toHaveLength(4)

    for (const box of comboboxes) {
      const chevronBefore = box.find('.fsus-select__chevron')
      expect(chevronBefore.exists()).toBe(true)
      const svgBefore = chevronBefore.html()
      expect(box.attributes('data-open')).toBeUndefined()
      expect(box.attributes('data-fsus-motion')).toBe('reduced')

      await box.trigger('click')
      await nextTick()
      expect(box.attributes('data-open')).toBe('')
      expect(box.attributes('aria-expanded')).toBe('true')
      // Same single chevron element & SVG path (no arrow-up icon swap)
      expect(box.find('.fsus-select__chevron').html()).toBe(svgBefore)

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await waitLeaveFrame()
      expect(box.attributes('data-open')).toBeUndefined()
    }
  })

  it('wires fsus-floating enter/leave classes, data-placement, and data-fsus-motion into Select, Autocomplete, Cascader, ColorPicker, DatePicker, TimePicker, TimeSelect, and TreeSelect', async () => {
    const autoVal = ref('')
    const wrapper = mount(
      defineComponent({
        setup() {
          return () =>
            h(FsusConfigProvider, { motion: { mode: 'reduced' } }, () => [
              h(FsusSelect, {
                modelValue: 'a',
                options: [
                  { value: 'a', label: 'Alpha' },
                  { value: 'b', label: 'Beta' },
                ],
                'data-testid': 'p7-select',
              }),
              h(FsusAutocomplete, {
                modelValue: autoVal.value,
                'onUpdate:modelValue': (v: string) => (autoVal.value = v),
                debounceMs: 0,
                fetchSuggestions: () => [{ value: 'Apple' }, { value: 'Apricot' }],
              }),
              h(FsusCascader, {
                modelValue: [],
                options: [{ value: 'asia', label: 'Asia', children: [{ value: 'jp', label: 'Japan' }] }],
              }),
              h(FsusColorPicker, { modelValue: '#2A599C' }),
              h(FsusDatePicker, { modelValue: '2026-11-29' }),
              h(FsusTimePicker, { modelValue: '09:30:00' }),
              h(FsusTimeSelect, {
                modelValue: '09:30',
                start: '09:00',
                end: '10:00',
                step: '00:30',
                'data-testid': 'p7-time-select',
              }),
              h(FsusTreeSelect, { modelValue: null, data: [{ id: '1', label: 'Root' }] }),
            ])
        },
      }),
      { attachTo: document.body },
    )
    mountedWrappers.push(wrapper)

    // 1. FsusSelect: open -> fsus-floating enter + placement + motion -> Escape -> leave + portal unmount
    const selectTrigger = wrapper.find('[data-testid="p7-select"]')
    await selectTrigger.trigger('click')
    await nextTick()
    const selectPop = document.body.querySelector<HTMLElement>('.fsus-select__dropdown')
    expect(selectPop).not.toBeNull()
    expect(selectPop?.getAttribute('data-placement')).toBe('bottom-start')
    expect(selectPop?.getAttribute('data-fsus-motion')).toBe('reduced')
    expect(selectPop?.classList.contains('fsus-floating-enter-active')).toBe(true)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await waitLeaveFrame()
    expect(document.body.querySelector('.fsus-select__dropdown')).toBeNull()

    // 2. FsusAutocomplete: focus + suggestions -> fsus-floating enter + Escape dismiss
    const autoInput = wrapper.find('.fsus-autocomplete__input')
    await autoInput.trigger('focus')
    await new Promise((r) => setTimeout(r, 25))
    await nextTick()
    const autoPop = document.body.querySelector<HTMLElement>('.fsus-select__dropdown')
    expect(autoPop).not.toBeNull()
    expect(autoPop?.getAttribute('data-placement')).toBe('bottom-start')
    expect(autoPop?.getAttribute('data-fsus-motion')).toBe('reduced')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await waitLeaveFrame()
    expect(document.body.querySelector('.fsus-select__dropdown')).toBeNull()

    // 3. FsusCascader: click -> fsus-floating enter + Escape dismiss
    await wrapper.find('.fsus-cascader').trigger('click')
    await nextTick()
    const cascaderPop = document.body.querySelector<HTMLElement>('.fsus-cascader__dropdown')
    expect(cascaderPop).not.toBeNull()
    expect(cascaderPop?.getAttribute('data-placement')).toBe('bottom-start')
    expect(cascaderPop?.getAttribute('data-fsus-motion')).toBe('reduced')
    expect(cascaderPop?.classList.contains('fsus-floating-enter-active')).toBe(true)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await waitLeaveFrame()
    expect(document.body.querySelector('.fsus-cascader__dropdown')).toBeNull()

    // 4–7. Popover-backed pickers: ColorPicker, DatePicker, TimePicker, TreeSelect
    for (const selector of [
      '.fsus-color-picker__trigger',
      '.fsus-date-picker',
      '.fsus-time-picker',
      '.fsus-tree-select',
    ]) {
      await wrapper.find(selector).trigger('click')
      await nextTick()
      const pop = document.body.querySelector<HTMLElement>('.fsus-popover')
      expect(pop, `${selector} should mount .fsus-popover`).not.toBeNull()
      expect(pop?.getAttribute('data-placement')).toBeTruthy()
      expect(pop?.getAttribute('data-fsus-motion')).toBe('reduced')
      expect(pop?.classList.contains('fsus-floating-enter-active')).toBe(true)
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await waitLeaveFrame()
      expect(document.body.querySelector('.fsus-popover')).toBeNull()
    }

    // 8. FsusTimeSelect (backed by FsusSelect)
    const timeSelectTrigger = wrapper.find('[data-testid="p7-time-select"]')
    await timeSelectTrigger.trigger('click')
    await nextTick()
    const tsPop = document.body.querySelector<HTMLElement>('.fsus-select__dropdown')
    expect(tsPop).not.toBeNull()
    expect(tsPop?.getAttribute('data-placement')).toBe('bottom-start')
    expect(tsPop?.getAttribute('data-fsus-motion')).toBe('reduced')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await waitLeaveFrame()
    expect(document.body.querySelector('.fsus-select__dropdown')).toBeNull()
  })
})
