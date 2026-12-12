import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { h, nextTick, reactive } from 'vue'
import { FsusTable } from '../index'

describe('Collapsed virtual tree tables', () => {
  const columns = [{ key: 'name', label: 'Project', sortable: true }]

  it('reads only visible roots once the tree is detected and tracks their children', async () => {
    const data = reactive<Array<{ id: number; name: string; tasks: { id: number; name: string }[] }>>(
      Array.from({ length: 5000 }, (_, id) => ({
        id,
        name: `Project ${id}`,
        tasks: id === 0 ? [{ id: -1, name: 'Review' }] : [],
      })),
    )
    const last = data[data.length - 1]!
    const readLast = vi.fn(() => last)
    Object.defineProperty(data, data.length - 1, { get: readLast })
    const wrapper = mount(() =>
      h(FsusTable, {
        data,
        columns,
        childrenKey: 'tasks',
        height: 220,
        rowHeight: 44,
        selectable: true,
      }),
    )
    const toggles = () => wrapper.findAll('button[aria-expanded]')
    expect(toggles()).toHaveLength(1)
    data[1]!.tasks.push({ id: -2, name: 'Publish' })
    await nextTick()
    expect(toggles()).toHaveLength(2)
    expect(readLast).not.toHaveBeenCalled()

    const table = wrapper.get('.fsus-table')
    table.element.scrollTop = data.length * 44 - 220
    await table.trigger('scroll')
    expect(wrapper.text()).toContain('Project 4999')
    expect(readLast).toHaveBeenCalled()
    wrapper.unmount()
  })

  it('keeps selection order and fallback keys when sorted roots expand and collapse', async () => {
    const wrapper = mount(FsusTable, {
      props: {
        columns,
        data: [{ id: 17, name: 'Zulu', children: [{ name: 'Task' }] }, { name: 'Alpha' }],
        height: 220,
        virtualThreshold: 1,
        selectable: true,
      },
    })
    const selectAll = async () => {
      await wrapper.get('thead input[type="checkbox"]').trigger('change')
      return wrapper.emitted('update:selectedKeys')?.at(-1)?.[0]
    }
    await wrapper.get('th[data-sortable]').trigger('click')
    expect(await selectAll()).toEqual(['0', 17])
    await wrapper.get('button[aria-label="Expand child rows"]').trigger('click')
    expect(wrapper.text()).toContain('Task')
    expect(await selectAll()).toEqual(['0', 17, '17-0'])
    await wrapper.get('button[aria-label="Collapse child rows"]').trigger('click')
    expect(wrapper.text()).not.toContain('Task')
    expect(await selectAll()).toEqual(['0', 17])
    wrapper.unmount()
  })

  it('tracks indexed replacements of expanded roots and children', async () => {
    const data = reactive([
      { id: 1, name: 'Initial', children: [{ name: 'First' }, { name: 'Second' }] },
    ])
    const wrapper = mount(() =>
      h(FsusTable, { columns, data, defaultExpandAll: true, height: 220, virtualThreshold: 1 }),
    )
    const names = () => wrapper.findAll('tbody tr').map((row) => row.text())
    expect(names()).toEqual(['Initial', 'First', 'Second'])
    data[0]!.children[1] = { name: 'Changed' }
    await nextTick()
    expect(names()).toEqual(['Initial', 'First', 'Changed'])
    data[0] = { id: 1, name: 'Updated', children: [{ name: 'New' }] }
    await nextTick()
    expect(names()).toEqual(['Updated', 'New'])
    wrapper.unmount()
  })
})
