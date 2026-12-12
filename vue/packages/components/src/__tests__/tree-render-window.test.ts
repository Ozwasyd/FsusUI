import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { h, markRaw, nextTick, reactive, ref } from 'vue'
import { FsusTree, type FsusTreeNode } from '../index'

describe('Tree row rendering', () => {
  it.each([
    [64, undefined],
    [64, 160],
    [2048, 160],
  ] as const)(
    'reuses visible labels for %i nodes at height %s',
    async (count, height) => {
      const title = ref('Review')
      const label = vi.fn(() => title.value)
      const data: FsusTreeNode[] = reactive(
        Array.from({ length: count }, (_, id) => ({
          id,
          label: `Project ${id}`,
        })),
      )
      Object.defineProperty(data[3]!, 'label', { get: label })
      const checked = ref<Array<string | number>>([])
      const wrapper = mount(() =>
        h(FsusTree, {
          data,
          height,
          itemHeight: 32,
          checkable: true,
          checkedKeys: checked.value,
          'onUpdate:checkedKeys': (keys: Array<string | number>) =>
            (checked.value = keys),
        }),
      )
      const rows = () => wrapper.findAll('[role=treeitem]')
      const key = (key: string) =>
        wrapper.get('[role=tree]').trigger('keydown', { key })
      expect(rows()[3]!.text()).toBe('Review')
      label.mockClear()
      await key('ArrowDown')
      await key(' ')
      await key('ArrowDown')
      expect(rows()[1]!.attributes('aria-checked')).toBe('true')
      expect(rows()[2]!.attributes('tabindex')).toBe('0')
      expect(label).not.toHaveBeenCalled()

      title.value = 'Updated'
      data[3]!.disabled = true
      data[3]!.children = [{ id: 'child', label: 'New child' }]
      await nextTick()
      expect(rows()[3]!.text()).toBe('Updated')
      expect(rows()[3]!.get('input').element.disabled).toBe(true)
      expect(rows()[3]!.attributes('aria-expanded')).toBe('false')
      await rows()[3]!.get('button').trigger('click')
      expect(rows()[4]!.text()).toBe('New child')
      wrapper.unmount()
    },
  )

  it.each(['plain', 'raw node', 'raw children'])(
    're-reads %s data on a parent update',
    async (kind) => {
      const children: FsusTreeNode[] = []
      const first: FsusTreeNode = { id: 0, label: 'Before', children }
      if (kind === 'raw node') markRaw(first)
      if (kind === 'raw children') markRaw(children)
      const roots = [first, { id: 1, label: 'Second' }]
      const data = kind === 'plain' ? roots : reactive(roots)
      const selected = ref(0)
      const wrapper = mount(() =>
        h(FsusTree, {
          data,
          height: 160,
          virtualThreshold: 1,
          checkable: true,
          selectedKey: selected.value,
        }),
      )
      expect(wrapper.find('button').exists()).toBe(false)
      first.label = 'Now'
      first.disabled = true
      children.push({ id: 2, label: 'Detail' })
      selected.value = 1
      await nextTick()
      const row = wrapper.get('[role=treeitem]')
      expect(row.text()).toBe('Now')
      expect(row.get('input').element.disabled).toBe(true)
      expect(row.attributes('aria-expanded')).toBe('false')
      wrapper.unmount()
    },
  )

  it('refreshes visible indices, node identity and actions when a window moves', async () => {
    const data: FsusTreeNode[] = reactive(
      Array.from({ length: 300 }, (_, id) => ({
        id,
        label: `Row ${id}`,
      })),
    )
    const onNodeClick = vi.fn()
    const wrapper = mount(() =>
      h(FsusTree, { data, height: 160, itemHeight: 32, onNodeClick }),
    )
    const tree = wrapper.get('[role=tree]')
    const rows = () => wrapper.findAll('[role=treeitem]')
    data[0]!.label = 'Top'
    data[100]!.id = 'away'
    data[100]!.label = 'Changed outside the window'
    tree.element.scrollTop = 100 * 32
    await tree.trigger('scroll')
    expect(rows()[4]!.text()).toBe('Changed outside the window')
    await rows()[4]!.trigger('click')
    expect(onNodeClick.mock.calls[0]![0]).toBe(data[100])
    data[100] = { id: 'away', label: 'Replacement' }
    await nextTick()
    expect(rows()[4]!.text()).toBe('Replacement')
    await rows()[4]!.trigger('click')
    expect(onNodeClick.mock.calls[1]![0]).toBe(data[100])
    data[100]!.id = 'renamed'
    await nextTick()
    expect(rows()[4]!.attributes('tabindex')).toBe('-1')
    await rows()[4]!.trigger('click')
    expect(rows()[4]!.attributes('tabindex')).toBe('0')
    tree.element.scrollTop = 0
    await tree.trigger('scroll')
    expect(rows()[0]!.text()).toBe('Top')
    wrapper.unmount()
  })

  it('updates descendant slots when their own reactive input changes', async () => {
    const data = reactive([
      { id: 1, label: 'Parent', children: [{ id: 2, label: 'Child' }] },
    ])
    const suffix = ref('Today')
    const wrapper = mount(() =>
      h(
        FsusTree,
        { data, height: 160, expandedKeys: [1] },
        {
          default: ({ node, depth }: { node: FsusTreeNode; depth: number }) =>
            h('strong', `${depth}-${node.label}-${suffix.value}`),
        },
      ),
    )
    const child = () => wrapper.findAll('strong')[1]!.text()
    expect(child()).toBe('1-Child-Today')
    suffix.value = 'Tomorrow'
    await nextTick()
    expect(child()).toBe('1-Child-Tomorrow')
    wrapper.unmount()
  })

  it('reads new nodes in untracked lists of reactive children', async () => {
    const children = markRaw([reactive({ id: 2, label: 'First' })])
    const data = reactive([{ id: 1, label: 'Parent', children }])
    const expandedKeys = [1]
    const selection = ref(1)
    const wrapper = mount(() =>
      h(FsusTree, {
        data,
        height: 160,
        expandedKeys,
        selectedKey: selection.value,
      }),
    )
    children[0] = reactive({ id: 2, label: 'Second' })
    selection.value = 2
    await nextTick()
    expect(wrapper.get('[aria-selected=true]').text()).toBe('Second')
    wrapper.unmount()
  })

  it('retains only overlapping rows on scroll and tracks their labels independently', async () => {
    const data: FsusTreeNode[] = reactive(
      Array.from({ length: 300 }, (_, id) => ({ id, label: `Row ${id}` })),
    )
    const label = vi.fn(() => 'Retained')
    Object.defineProperty(data[10]!, 'label', { get: label })
    const wrapper = mount(() =>
      h(FsusTree, { data, height: 160, itemHeight: 32 }),
    )
    const tree = wrapper.get('[role=tree]')
    expect(tree.text()).toContain('Retained')
    label.mockClear()
    data[9]!.label = 'Adjacent'
    await nextTick()
    expect(tree.text()).toContain('Adjacent')
    tree.element.scrollTop = 8 * 32
    await tree.trigger('scroll')
    expect(tree.text()).toContain('Retained')
    expect(label).not.toHaveBeenCalled()
    tree.element.scrollTop = 120 * 32
    await tree.trigger('scroll')
    expect(tree.text()).not.toContain('Retained')
    tree.element.scrollTop = 0
    await tree.trigger('scroll')
    expect(label).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })
})
