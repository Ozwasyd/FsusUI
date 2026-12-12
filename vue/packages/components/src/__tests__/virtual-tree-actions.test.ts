import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { h, nextTick, reactive, ref } from 'vue'
import { FsusTree, FsusTreeSelect, type FsusTreeNode } from '../index'

const roots = (): FsusTreeNode[] =>
  reactive(
    Array.from({ length: 2048 }, (_, id) => ({ id, label: `Root ${id}` })),
  )

const trackRead = (data: FsusTreeNode[], index: number) => {
  const row = data[index]!
  const read = vi.fn(() => row)
  Object.defineProperty(data, index, { get: read })
  return read
}

describe('Virtual tree interactions', () => {
  it('checks a nested row using only its branch and keeps the emitted key order', async () => {
    const data = roots()
    const read = trackRead(data, 1024)
    data[0]!.children = [
      {
        id: 'branch',
        label: 'Branch',
        children: [
          { id: 'a', label: 'First' },
          { id: 'b', label: 'Second' },
          { id: 'c', label: 'Disabled', disabled: true },
        ],
      },
      { id: 'd', label: 'Other' },
    ]
    const checked = ref<Array<number | string>>(['a', 'a'])
    const onCheck = vi.fn()
    const wrapper = mount(() =>
      h(FsusTree, {
        data,
        height: 200,
        expandedKeys: [0, 'branch'],
        checkable: true,
        checkedKeys: checked.value,
        'onUpdate:checkedKeys': (keys: Array<number | string>) =>
          (checked.value = keys),
        onCheck,
      }),
    )
    const rows = () => wrapper.findAll('[role=treeitem]')
    expect(rows()[0]!.attributes('aria-checked')).toBe('mixed')
    expect(rows()[1]!.attributes('aria-checked')).toBe('mixed')
    await rows()[3]!.get('input').setValue(true)
    expect(checked.value).toEqual(['a', 'b', 'branch'])
    expect(onCheck.mock.calls[0]![1]).toEqual({
      checkedKeys: ['a', 'b', 'branch'],
      halfCheckedKeys: [0],
    })
    expect(rows()[1]!.attributes('aria-checked')).toBe('true')
    await rows()[5]!.trigger('focus')
    await wrapper.get('[role=tree]').trigger('keydown', { key: ' ' })
    expect(checked.value).toEqual(['a', 'b', 'branch', 'd', 0])
    expect(rows()[0]!.attributes('aria-checked')).toBe('true')
    expect(read).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('distinguishes unchecked children from disabled children after the last checked key', async () => {
    const children = roots()
    const read = trackRead(children, 1024)
    children[1]!.disabled = true
    const checked = ref<Array<number | string>>([0])
    const wrapper = mount(() =>
      h(FsusTree, {
        data: [{ id: 'all', label: 'All', children }],
        checkable: true,
        checkedKeys: checked.value,
        height: 200,
      }),
    )
    const row = () => wrapper.get('[role=treeitem]').attributes('aria-checked')
    expect(row()).toBe('mixed')
    checked.value = ['all']
    await nextTick()
    expect(row()).toBe('false')
    expect(read).not.toHaveBeenCalled()
    children.length = 2
    checked.value = [0]
    await nextTick()
    expect(row()).toBe('true')
    children[1]!.disabled = false
    await nextTick()
    expect(row()).toBe('mixed')
    wrapper.unmount()
  })

  it('retains keyboard focus beyond the window and revalidates it after reordering', async () => {
    const data = roots()
    const read = trackRead(data, 1024)
    const onNodeClick = vi.fn()
    const wrapper = mount(() => h(FsusTree, { data, height: 200, onNodeClick }))
    const key = (key: string) =>
      wrapper.get('[role=tree]').trigger('keydown', { key })
    await key('End')
    await key('ArrowUp')
    await key('Enter')
    expect(onNodeClick.mock.calls[0]![0].id).toBe(2046)
    expect(read).not.toHaveBeenCalled()
    data.splice(2045, 2, data[2046]!, data[2045]!)
    await key('ArrowDown')
    await key('Enter')
    expect(onNodeClick.mock.calls[1]![0].id).toBe(2045)
    await key('Home')
    expect(wrapper.get('[tabindex="0"]').text()).toBe('Root 0')
    wrapper.unmount()
  })

  it('closes only expanded siblings in accordion mode', async () => {
    const data = roots()
    const read = trackRead(data, 1024)
    data[0]!.children = ['a', 'b'].map((id) => ({
      id,
      label: id,
      children: [{ id: `${id}1`, label: 'Leaf' }],
    }))
    data[1]!.children = [{ id: 'c', label: 'Other' }]
    const expanded = ref<Array<string | number>>([])
    const wrapper = mount(() =>
      h(FsusTree, {
        data,
        height: 200,
        accordion: true,
        expandedKeys: expanded.value,
        'onUpdate:expandedKeys': (keys: Array<string | number>) =>
          (expanded.value = keys),
      }),
    )
    const toggle = (label: string) =>
      wrapper
        .findAll('[role=treeitem]')
        .find((row) => row.text() === label)!
        .get('button')
        .trigger('click')
    await toggle('Root 0')
    await toggle('a')
    await toggle('b')
    expect(expanded.value).toEqual([0, 'b'])
    expect(read).not.toHaveBeenCalled()
    await toggle('Root 1')
    expect(expanded.value).toEqual(['b', 1])
    wrapper.unmount()
  })
})

describe('TreeSelect label lookup', () => {
  it('preserves DFS precedence and tracks labels, reorders and late selections', async () => {
    const data = roots()
    const read = trackRead(data, 1024)
    data[0]!.children = [{ id: 1, label: 'Nested' }]
    const key = ref<number | null>(1)
    const wrapper = mount(() =>
      h(FsusTreeSelect, { data, modelValue: key.value, placeholder: 'Choose' }),
    )
    expect(wrapper.text()).toBe('Nested')
    data[0]!.children![0]!.label = 'Updated'
    await nextTick()
    expect(wrapper.text()).toBe('Updated')
    data[0]!.children = []
    await nextTick()
    expect(wrapper.text()).toBe('Root 1')
    data.splice(0, 2, data[1]!, data[0]!)
    await nextTick()
    expect(wrapper.text()).toBe('Root 1')
    expect(read).not.toHaveBeenCalled()
    key.value = 2047
    await nextTick()
    expect(wrapper.text()).toBe('Root 2047')
    expect(read).toHaveBeenCalled()
    data[2047]!.label = 'Last'
    await nextTick()
    expect(wrapper.text()).toBe('Last')
    key.value = -1
    await nextTick()
    expect(wrapper.text()).toBe('Choose')
    key.value = null
    await nextTick()
    expect(wrapper.text()).toBe('Choose')
    wrapper.unmount()
  })
})
