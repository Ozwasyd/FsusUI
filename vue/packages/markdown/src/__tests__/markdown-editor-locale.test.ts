import { describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { defineFsusLocale, en, zhCN, type FsusLocale } from '@fsusui/core'
import { FsusConfigProvider } from '@fsusui/components'
import { FsusMarkdownEditor } from '../index'

describe('FsusMarkdownEditor FsusConfigProvider locale (#1159)', () => {
  it('defaults to English when mounted outside FsusConfigProvider', () => {
    const wrapper = mount(FsusMarkdownEditor, {
      props: { modelValue: '# Hello\n' },
    })

    expect(wrapper.find('.fsus-markdown-editor').attributes('aria-label')).toBe('Markdown editor')
    const modes = wrapper.findAll('.fsus-markdown-editor__mode').map((n) => n.text().trim())
    expect(modes).toEqual(['Source', 'Live', 'Split', 'Preview'])
    const labels = wrapper.findAll('.fsus-markdown-editor__command').map((n) => n.text().trim())
    expect(labels).toContain('Bold')
  })

  it('respects FsusConfigProvider zhCN and reacts to dynamic locale changes', async () => {
    const activeLocale = ref<FsusLocale>(zhCN)
    const Host = defineComponent({
      setup() {
        return () =>
          h(FsusConfigProvider, { locale: activeLocale.value }, () =>
            h(FsusMarkdownEditor, { modelValue: '# 你好\n' }),
          )
      },
    })

    const wrapper = mount(Host)

    expect(wrapper.find('.fsus-markdown-editor').attributes('aria-label')).toBe('Markdown 编辑器')
    expect(wrapper.findAll('.fsus-markdown-editor__mode').map((n) => n.text().trim())).toEqual([
      '源码',
      '实时',
      '分屏',
      '预览',
    ])
    const zhCommands = wrapper.findAll('.fsus-markdown-editor__command').map((n) => n.text().trim())
    expect(zhCommands).toContain('加粗')
    expect(zhCommands).toContain('斜体')
    expect(zhCommands).toContain('标题')

    activeLocale.value = en
    await nextTick()

    expect(wrapper.find('.fsus-markdown-editor').attributes('aria-label')).toBe('Markdown editor')
    expect(wrapper.findAll('.fsus-markdown-editor__mode').map((n) => n.text().trim())).toEqual([
      'Source',
      'Live',
      'Split',
      'Preview',
    ])
    expect(wrapper.findAll('.fsus-markdown-editor__command').map((n) => n.text().trim())).toContain(
      'Bold',
    )

    activeLocale.value = zhCN
    await nextTick()
    expect(wrapper.find('.fsus-markdown-editor').attributes('aria-label')).toBe('Markdown 编辑器')
  })

  it('merges custom markdownEditor overrides passed on a custom FsusLocale', () => {
    const customLocale = Object.assign(defineFsusLocale({ name: 'zh-CN' }, zhCN), {
      markdownEditor: {
        overflow: '更多排版',
        modes: {
          preview: '成稿预览',
        },
      },
    })

    const wrapper = mount(FsusConfigProvider, {
      props: { locale: customLocale },
      slots: {
        default: () => h(FsusMarkdownEditor, { modelValue: '# Custom\n' }),
      },
    })

    const modes = wrapper.findAll('.fsus-markdown-editor__mode').map((n) => n.text().trim())
    expect(modes).toEqual(['源码', '实时', '分屏', '成稿预览'])
  })
})
