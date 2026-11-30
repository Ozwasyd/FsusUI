import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { h } from 'vue'
import {
  FsusCheckTag,
  FsusConversationContextBar,
  FsusResourceList,
  FsusResourceListItem,
  FsusTag,
} from '../index'

describe('preview.5 regressions (#1162, #1163)', () => {
  it('#1163: FsusConversationContextBar omits empty title element when title is omitted or empty', () => {
    const untitled = mount(FsusConversationContextBar, {
      slots: {
        default: () => [
          h(FsusTag, { size: 'sm', tone: 'success' }, () => 'Open'),
          h('span', 'Account ticket'),
        ],
      },
    })

    expect(untitled.find('.fsus-conversation-context__title').exists()).toBe(false)
    expect(untitled.find('.fsus-tag').text()).toBe('Open')
    expect(untitled.text()).toContain('Account ticket')

    const emptyTitle = mount(FsusConversationContextBar, {
      props: { title: '' },
      slots: {
        default: () => h('span', 'Metadata only'),
      },
    })
    expect(emptyTitle.find('.fsus-conversation-context__title').exists()).toBe(false)

    const titled = mount(FsusConversationContextBar, {
      props: { title: 'Incident #42' },
      slots: {
        default: () => h(FsusTag, { size: 'sm', tone: 'warning' }, () => 'Escalated'),
      },
    })
    expect(titled.find('.fsus-conversation-context__title').exists()).toBe(true)
    expect(titled.find('.fsus-conversation-context__title').text()).toBe('Incident #42')
    expect(titled.find('.fsus-tag').text()).toBe('Escalated')
  })

  it('#1162: FsusTag and FsusCheckTag mount inside FsusResourceListItem default slot cleanly', () => {
    const wrapper = mount(FsusResourceList, {
      slots: {
        default: () =>
          h(
            FsusResourceListItem,
            { title: 'Signed in · 2026/11/29 13:48:36' },
            {
              default: () => [
                h(FsusTag, { size: 'sm', tone: 'success' }, () => 'Current'),
                h(FsusCheckTag, { checked: true }, () => 'Pinned'),
              ],
            },
          ),
      },
    })

    expect(wrapper.find('.fsus-resource-list__main .fsus-tag').text()).toBe('Current')
    expect(wrapper.find('.fsus-resource-list__main .fsus-check-tag').text()).toBe('Pinned')
  })
})
