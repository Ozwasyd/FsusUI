import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { h, nextTick, reactive, ref } from 'vue'
import { FsusSelect, FsusTransfer, FsusTree } from '../index'

// Mount through a parent so Test Utils' recursive prop inspection does not read the list.
const watchLastRow = <T>(rows: T[]) => {
  const index = rows.length - 1
  const row = rows[index]!
  const read = vi.fn(() => row)
  Object.defineProperty(rows, index, { get: read })
  return read
}

describe('Large list initial rendering', () => {
  it('reads a distant collapsed tree root only when it enters the viewport', async () => {
    const data = reactive(Array.from({ length: 50_000 }, (_, id) => ({ id, label: `Root ${id}` })))
    const last = watchLastRow(data)
    const checked = ref<Array<string | number>>([])
    const wrapper = mount(() =>
      h(FsusTree, {
        data,
        height: 200,
        itemHeight: 32,
        checkable: true,
        checkedKeys: checked.value,
        'onUpdate:checkedKeys': (keys: Array<string | number>) => (checked.value = keys),
      }),
    )
    expect(wrapper.text()).toContain('Root 0')
    data[0]!.label = 'Renamed'
    await nextTick()
    expect(wrapper.text()).toContain('Renamed')
    expect(last).not.toHaveBeenCalled()

    const tree = wrapper.get('[role="tree"]')
    await tree.trigger('keydown', { key: 'ArrowDown' })
    await tree.trigger('keydown', { key: ' ' })
    expect(checked.value).toEqual([1])
    expect(wrapper.get('[tabindex="0"]').attributes('aria-checked')).toBe('true')
    expect(last).not.toHaveBeenCalled()

    tree.element.scrollTop = data.length * 32 - 200
    await tree.trigger('scroll')
    expect(wrapper.text()).toContain('Root 49999')
    expect(last).toHaveBeenCalled()
    wrapper.unmount()
  })

  it('keeps keyboard focus and mixed checks across expansion and collapse', async () => {
    const wrapper = mount(FsusTree, {
      props: {
        data: [
          { id: 0, label: 'Root', children: [{ id: 1, label: 'One' }, { id: 2, label: 'Two' }] },
          { id: 3, label: 'Next' },
        ],
        height: 160,
        virtualThreshold: 1,
        checkable: true,
      },
    })
    const press = (key: string) => wrapper.get('[role="tree"]').trigger('keydown', { key })
    const focused = () => wrapper.get('[role="treeitem"][tabindex="0"]').text()
    await press('ArrowRight')
    await press('ArrowDown')
    expect(focused()).toBe('One')
    await press(' ')
    expect(wrapper.emitted('update:checkedKeys')?.[0]).toEqual([[1]])
    await wrapper.setProps({ checkedKeys: [1] })
    await press('ArrowLeft')
    await press('ArrowLeft')
    expect(focused()).toBe('Root')
    expect(wrapper.text()).not.toContain('One')
    expect(wrapper.get('[role="treeitem"]').attributes('aria-checked')).toBe('mixed')
    await wrapper.setProps({ checkedKeys: [] })
    expect(wrapper.get('[role="treeitem"]').attributes('aria-checked')).toBe('false')
    wrapper.unmount()
  })

  it('reuses lazy children after returning to the collapsed virtual view', async () => {
    const load = vi.fn(async () => [{ id: 2, label: 'Child', isLeaf: true }])
    const wrapper = mount(FsusTree, {
      props: {
        data: [{ id: 0, label: 'Root' }, { id: 1, label: 'Next', isLeaf: true }],
        height: 160,
        virtualThreshold: 1,
        lazy: true,
        load,
      },
    })
    const press = (key: string) => wrapper.get('[role="tree"]').trigger('keydown', { key })
    await press('ArrowRight')
    await nextTick()
    expect(wrapper.text()).toContain('Child')
    await press('ArrowLeft')
    expect(wrapper.text()).not.toContain('Child')
    await press('ArrowRight')
    expect(wrapper.text()).toContain('Child')
    expect(load).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('defers Transfer indexing until filtering and moves only the checked items', async () => {
    const data = reactive(
      Array.from({ length: 512 }, (_, key) => ({
        key,
        label: `File ${key}`,
        disabled: key === 0,
      })),
    )
    const last = watchLastRow(data)
    const model = ref<Array<string | number>>([])
    const wrapper = mount(() =>
      h(FsusTransfer, {
        data,
        filterable: true,
        modelValue: model.value,
        'onUpdate:modelValue': (value: Array<string | number>) => (model.value = value),
      }),
    )
    const [left, right] = wrapper.findAll('.fsus-transfer__panel')
    expect(left!.get('input[type="checkbox"]').attributes('disabled')).toBeDefined()
    expect(last).not.toHaveBeenCalled()

    const checkbox = left!.findAll('input[type="checkbox"]')[1]!
    await checkbox.setValue(true)
    expect(left!.get('.fsus-transfer__count').text()).toBe('1/512')
    await checkbox.setValue(false)
    expect(left!.get('.fsus-transfer__count').text()).toBe('0/512')
    expect(last).not.toHaveBeenCalled()

    const search = left!.get('input[type="search"]')
    await search.setValue('FILE 511')
    expect(left!.text()).toContain('File 511')
    await left!.get('input[type="checkbox"]').setValue(true)
    await wrapper.get('button[aria-label="Move to target"]').trigger('click')
    expect(model.value).toEqual([511])
    expect(right!.text()).toContain('File 511')
    await search.setValue('')
    const targetSearch = right!.get('input[type="search"]')
    await targetSearch.setValue('file 512')
    expect(right!.find('input[type="checkbox"]').exists()).toBe(false)
    await targetSearch.setValue('FILE 51')
    expect(right!.text()).toContain('File 511')
    await right!.get('input[type="checkbox"]').setValue(true)
    await wrapper.get('button[aria-label="Move to source"]').trigger('click')
    expect(model.value).toEqual([])
    expect(right!.find('input[type="checkbox"]').exists()).toBe(false)
    data[1]!.label = 'Renamed'
    await nextTick()
    expect(left!.text()).toContain('Renamed')
    wrapper.unmount()
  })

  it('resolves a nearby Select label first and tracks edits across duplicate values', async () => {
    const options = reactive(
      Array.from({ length: 512 }, (_, i) => ({
        value: i === 511 ? 2 : i,
        label: `Choice ${i}`,
      })),
    )
    const last = watchLastRow(options)
    const wrapper = mount(() => h(FsusSelect, { options, modelValue: 2, teleported: false }))
    expect(wrapper.text()).toBe('Choice 2')
    expect(last).not.toHaveBeenCalled()

    options[2]!.value = -1
    await nextTick()
    expect(wrapper.text()).toBe('Choice 511')
    options[511]!.label = 'Renamed'
    await nextTick()
    expect(wrapper.text()).toBe('Renamed')
    options[2]!.value = 2
    await nextTick()
    expect(wrapper.text()).toBe('Choice 2')
    wrapper.unmount()
  })
})
