import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { h, nextTick, reactive } from 'vue'
import { FsusTree, type FsusTreeNode } from '../index'

describe('Virtual tree expansion', () => {
  it('visits distant siblings on demand and preserves order across nested boundaries', async () => {
    const leaves = Array.from({ length: 4096 }, (_, i) => ({ id: `l${i}`, label: `Leaf ${i}` }))
    const roots: FsusTreeNode[] = Array.from({ length: 512 }, (_, id) => ({ id, label: `Root ${id}` }))
    roots[0]!.children = [
      { id: 'branch', label: 'Branch', children: leaves },
      { id: 'sibling', label: 'Sibling' },
    ]
    const lastRoot = vi.fn(() => ({ id: 511, label: 'Root 511' }))
    const lastLeaf = vi.fn(() => ({ id: 'l4095', label: 'Leaf 4095' }))
    Object.defineProperty(roots, 511, { get: lastRoot })
    Object.defineProperty(leaves, 4095, { get: lastLeaf })
    // Pass the list through a parent to avoid Test Utils' recursive prop inspection.
    const data = reactive(roots)
    const wrapper = mount(() =>
      h(FsusTree, { data, height: 160, itemHeight: 32, expandedKeys: [0, 'branch'] }),
    )
    const tree = wrapper.get('[role="tree"]')
    const rows = () => wrapper.findAll('[role="treeitem"]')
    await tree.trigger('keydown', { key: 'ArrowRight' })
    await tree.trigger('keydown', { key: 'ArrowRight' })
    expect(wrapper.get('[tabindex="0"]').text()).toBe('Leaf 0')
    expect(lastRoot).not.toHaveBeenCalled()
    expect(lastLeaf).not.toHaveBeenCalled()

    tree.element.scrollTop = 4096 * 32
    await tree.trigger('scroll')
    const visible = rows().map((row) => [row.text(), row.attributes('aria-level')])
    const end = visible.findIndex(([label]) => label === 'Leaf 4095')
    expect(visible.slice(end, end + 3)).toEqual([
      ['Leaf 4095', '3'],
      ['Sibling', '2'],
      ['Root 1', '1'],
    ])
    expect(lastLeaf).toHaveBeenCalled()
    expect(lastRoot).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('handles stale keys, changed IDs, reordering and switching to filtered results', async () => {
    const data = reactive([
      { id: 3, label: 'West', children: [{ id: 4, label: 'Harbor' }] },
      { id: 1, label: 'East', children: [{ id: 2, label: 'Station' }] },
    ])
    const wrapper = mount(FsusTree, {
      props: { data, height: 160, virtualThreshold: 1, expandedKeys: [1, 9, 99] },
    })
    const labels = () => wrapper.findAll('[role="treeitem"]').map((item) => item.text())
    expect(labels()).toEqual(['West', 'East', 'Station'])
    data[0]!.id = 9
    await nextTick()
    expect(labels()).toEqual(['West', 'Harbor', 'East', 'Station'])
    data.sort((a, b) => a.id - b.id)
    await nextTick()
    expect(labels()).toEqual(['East', 'Station', 'West', 'Harbor'])
    await wrapper.setProps({ filterText: 'harbor' })
    expect(labels()).toEqual(['West', 'Harbor'])
    data[0]!.id = 7
    await wrapper.setProps({ filterText: '' })
    expect(labels()).toEqual(['East', 'West', 'Harbor'])
    wrapper.unmount()
  })

  it('preserves parent focus and checked state when a nested lazy branch reopens', async () => {
    const load = vi.fn(async () => [{ id: 'loaded', label: 'Loaded', isLeaf: true }])
    const wrapper = mount(FsusTree, {
      props: {
        data: [{ id: 0, label: 'Root', children: [{ id: 1, label: 'Branch' }] }],
        height: 160,
        virtualThreshold: 1,
        defaultExpandAll: true,
        checkable: true,
        lazy: true,
        load,
      },
    })
    const press = (key: string) => wrapper.get('[role="tree"]').trigger('keydown', { key })
    const focused = () => wrapper.get('[role="treeitem"][tabindex="0"]')
    await press('ArrowRight')
    await press('ArrowRight')
    await nextTick()
    await press('ArrowRight')
    expect(focused().text()).toBe('Loaded')
    await press(' ')
    expect(wrapper.emitted('update:checkedKeys')?.[0]).toEqual([['loaded', 1, 0]])
    await wrapper.setProps({ checkedKeys: ['loaded', 1, 0] })
    await press('ArrowLeft')
    await press('ArrowLeft')
    expect(focused().text()).toBe('Branch')
    expect(focused().attributes('aria-expanded')).toBe('false')
    await press('ArrowRight')
    await press('ArrowRight')
    expect(focused().attributes('aria-checked')).toBe('true')
    expect(load).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })
})
