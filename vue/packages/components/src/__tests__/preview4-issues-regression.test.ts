import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { h } from 'vue'
import {
  FsusButton,
  FsusButtonGroup,
  FsusCopyableDetail,
  FsusFormSection,
  FsusInlineActions,
  FsusKeyValueGrid,
  FsusKeyValueItem,
  FsusMessageBubble,
  FsusSettingsSection,
  FsusSplitPane,
  FsusStatusSummary,
  FsusTable,
  type FsusTableColumnDef,
} from '../index'

describe('preview.4 regressions (#1158, #1160, #1161)', () => {
  it('#1160: FsusButton supports orthogonal tone, inherits group tone, and supports tag="a"', () => {
    const quietDanger = mount(FsusButton, {
      props: { variant: 'ghost', tone: 'danger', size: 'sm' },
      slots: { default: () => 'Delete' },
    })
    expect(quietDanger.attributes('data-variant')).toBe('ghost')
    expect(quietDanger.attributes('data-tone')).toBe('danger')
    expect(quietDanger.attributes('data-size')).toBe('sm')

    const plainButton = mount(FsusButton, {
      props: { variant: 'default' },
      slots: { default: () => 'Save' },
    })
    expect(plainButton.attributes('data-tone')).toBeUndefined()

    const anchorButton = mount(FsusButton, {
      props: { tag: 'a', variant: 'primary' },
      attrs: { href: '#demo' },
      slots: { default: () => 'Open link' },
    })
    expect(anchorButton.element.tagName).toBe('A')
    expect(anchorButton.classes()).toContain('fsus-button')
    expect(anchorButton.attributes('type')).toBeUndefined()
    expect(anchorButton.attributes('href')).toBe('#demo')

    const group = mount(FsusButtonGroup, {
      props: { variant: 'ghost', tone: 'danger', size: 'sm' },
      slots: {
        default: () => [
          h(FsusButton, null, () => 'Disable'),
          h(FsusButton, { tone: 'neutral' }, () => 'Cancel'),
        ],
      },
    })
    const buttons = group.findAll('.fsus-button')
    expect(buttons[0]?.attributes('data-variant')).toBe('ghost')
    expect(buttons[0]?.attributes('data-tone')).toBe('danger')
    expect(buttons[1]?.attributes('data-tone')).toBe('neutral')
  })

  it('#1158: FsusFormSection renders distinct non-bordered structure and FsusSplitPane uses CSS custom property', () => {
    const nested = mount(FsusSettingsSection, {
      props: { title: 'Profile', description: 'Account preferences' },
      slots: {
        default: () => [
          h(FsusFormSection, { title: 'Identity' }, () => [
            h(FsusStatusSummary, { label: 'Healthy', tone: 'success' }),
            h(FsusKeyValueGrid, null, () => [
              h(FsusKeyValueItem, { label: 'Handle', value: 'admin' }),
            ]),
            h(FsusCopyableDetail, { label: 'Digest', value: '0123456789abcdef' }),
            h(FsusInlineActions, null, () => [
              h(FsusButton, { variant: 'ghost' }, () => 'Cancel'),
              h(FsusButton, { variant: 'primary' }, () => 'Save'),
            ]),
          ]),
        ],
      },
    })

    expect(nested.find('.fsus-settings-section__body').exists()).toBe(true)
    expect(nested.find('.fsus-form-section').exists()).toBe(true)
    expect(nested.find('.fsus-form-section__body').exists()).toBe(true)
    expect(nested.findAll('.fsus-settings-section')).toHaveLength(1)

    const split = mount(FsusSplitPane, {
      props: { sidebarWidth: '280px' },
      slots: {
        start: () => h('div', 'Sidebar'),
        end: () => h(FsusMessageBubble, { sender: 'Alice', direction: 'outgoing' }, () => 'Hello'),
      },
    })
    expect(split.element.getAttribute('style')).toContain('--fsus-split-pane-sidebar: 280px')
    expect(split.find('.fsus-split-pane__start').exists()).toBe(true)
    expect(split.find('.fsus-split-pane__end').exists()).toBe(true)
    expect(split.find('.fsus-message-bubble').attributes('data-direction')).toBe('outgoing')
  })

  it('#1161: FsusTable exposes responsive="auto" | "scroll" | "stack", injects cell data-label, and falls back to scroll with spanMethod', () => {
    const columns: FsusTableColumnDef[] = [
      { key: 'title', prop: 'title', label: 'Title', minWidth: 240 },
      { key: 'actions', label: 'Actions', minWidth: 180 },
    ]
    const data = [{ id: 1, title: 'FsusBlog v2 Architecture Guide' }]

    const autoTable = mount(FsusTable, {
      props: { data, columns, rowKey: 'id' },
      slots: {
        'cell-actions': () =>
          h(FsusInlineActions, null, () => [
            h(FsusButton, { variant: 'ghost', size: 'sm' }, () => 'View'),
            h(FsusButton, { variant: 'ghost', size: 'sm' }, () => 'Edit'),
            h(FsusButton, { variant: 'ghost', tone: 'danger', size: 'sm' }, () => 'Delete'),
          ]),
      },
    })

    expect(autoTable.find('.fsus-table').attributes('data-responsive')).toBe('auto')
    const cells = autoTable.findAll('tbody .fsus-table__td')
    expect(cells).toHaveLength(2)
    expect(cells[0]?.attributes('data-label')).toBe('Title')
    expect(cells[0]?.attributes('data-col-key')).toBe('title')
    expect(cells[1]?.attributes('data-label')).toBe('Actions')
    expect(cells[1]?.attributes('data-col-key')).toBe('actions')

    const scrollTable = mount(FsusTable, {
      props: { data, columns, rowKey: 'id', responsive: 'scroll' },
    })
    expect(scrollTable.find('.fsus-table').attributes('data-responsive')).toBe('scroll')

    const stackTable = mount(FsusTable, {
      props: { data, columns, rowKey: 'id', responsive: 'stack' },
    })
    expect(stackTable.find('.fsus-table').attributes('data-responsive')).toBe('stack')

    const spannedAutoTable = mount(FsusTable, {
      props: {
        data,
        columns,
        rowKey: 'id',
        responsive: 'auto',
        spanMethod: () => [1, 1],
      },
    })
    expect(spannedAutoTable.find('.fsus-table').attributes('data-responsive')).toBe('scroll')
  })
})
