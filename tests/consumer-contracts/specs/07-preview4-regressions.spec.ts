import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { attachPageErrorCollector } from './helpers'

const captureDir = process.env.PREVIEW4_CAPTURE_DIR?.trim() || ''
const maybeCapture = async (page: Page, fileName: string) => {
  if (!captureDir) return
  mkdirSync(captureDir, { recursive: true })
  await page.screenshot({
    path: path.join(captureDir, fileName),
    fullPage: true,
    animations: 'disabled',
  })
}

test.describe('FsusUI 2.0 preview.4 regressions (#1158, #1159, #1160, #1161)', () => {
  test('#1158 & #1160: styled primitives, nested FormSection, button hover isolation, anchor button, and quiet danger tone in light & dark themes', async ({
    page,
  }) => {
    const { errors } = attachPageErrorCollector(page)
    await page.emulateMedia({ reducedMotion: 'reduce' })

    for (const theme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width: 1280, height: 900 })
      await page.mouse.move(0, 0)
      await page.goto(`/preview4?theme=${theme}&locale=zh-cn`)
      await expect(page.getByTestId('preview4-contract')).toBeVisible()

      // #1158: StatusSummary visible dot & spacing
      const statusGeom = await page.getByTestId('p4-status-summary').evaluate((el) => {
        const dot = el.querySelector<HTMLElement>('.fsus-status-summary__dot')!
        const cs = getComputedStyle(el)
        const dotRect = dot.getBoundingClientRect()
        return {
          display: cs.display,
          gap: parseFloat(cs.columnGap || cs.gap || '0'),
          dotW: dotRect.width,
          dotH: dotRect.height,
        }
      })
      expect(['flex', 'inline-flex']).toContain(statusGeom.display)
      expect(statusGeom.gap).toBeGreaterThanOrEqual(8)
      expect(statusGeom.dotW).toBeGreaterThanOrEqual(8)
      expect(statusGeom.dotH).toBeGreaterThanOrEqual(8)

      // #1158: KeyValueGrid has CSS grid and zero browser <dd> margin indent
      const kvGeom = await page.getByTestId('p4-kv-grid').evaluate((el) => {
        const dd = el.querySelector<HTMLElement>('.fsus-kv-item__val')!
        return {
          display: getComputedStyle(el).display,
          ddMarginLeft: parseFloat(getComputedStyle(dd).marginLeft),
        }
      })
      expect(kvGeom.display).toBe('grid')
      expect(kvGeom.ddMarginLeft).toBe(0)

      // #1158: Nested FsusFormSection has vertical rhythm and zero outer border/padding
      const formSecGeom = await page.getByTestId('p4-nested-form-section').evaluate((el) => {
        const cs = getComputedStyle(el)
        const bodyCs = getComputedStyle(el.querySelector('.fsus-form-section__body')!)
        return {
          borderBottomWidth: parseFloat(cs.borderBottomWidth),
          paddingTop: parseFloat(cs.paddingTop),
          bodyDisplay: bodyCs.display,
          bodyGap: parseFloat(bodyCs.rowGap || bodyCs.gap || '0'),
        }
      })
      expect(formSecGeom.borderBottomWidth).toBe(0)
      expect(formSecGeom.paddingTop).toBe(0)
      expect(formSecGeom.bodyDisplay).toBe('grid')
      expect(formSecGeom.bodyGap).toBeGreaterThanOrEqual(12)

      // #1158: InlineActions flex gap prevents touching buttons
      const actionsGap = await page.getByTestId('p4-inline-actions').evaluate((el) => {
        const cs = getComputedStyle(el)
        return { display: cs.display, gap: parseFloat(cs.columnGap || cs.gap || '0') }
      })
      expect(['flex', 'inline-flex']).toContain(actionsGap.display)
      expect(actionsGap.gap).toBeGreaterThanOrEqual(8)

      // #1158: Inbox incoming vs outgoing bubble distinction
      const bubbles = await page.evaluate(() => {
        const inc = document.querySelector<HTMLElement>('[data-testid="p4-bubble-in"]')!
        const out = document.querySelector<HTMLElement>('[data-testid="p4-bubble-out"]')!
        return {
          inAlign: getComputedStyle(inc).alignSelf,
          outAlign: getComputedStyle(out).alignSelf,
          inBg: getComputedStyle(inc).backgroundColor,
          outBg: getComputedStyle(out).backgroundColor,
        }
      })
      expect(bubbles.inAlign).toBe('flex-start')
      expect(bubbles.outAlign).toBe('flex-end')
      expect(bubbles.inBg).not.toBe(bubbles.outBg)

      // #1160: <FsusButton tag="a"> has text-decoration: none
      const anchorDeco = await page
        .getByTestId('p4-btn-anchor')
        .evaluate((el) => getComputedStyle(el).textDecorationLine)
      expect(anchorDeco).toBe('none')

      // #1160: Hover states on ghost, secondary, link, danger must not leak accent border (or link fill)
      const accentColor = await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--fsus-accent').trim(),
      )
      const ghostBtn = page.getByTestId('p4-btn-ghost')
      await ghostBtn.hover()
      await expect
        .poll(() => ghostBtn.evaluate((el) => getComputedStyle(el).borderTopColor))
        .toBe('rgba(0, 0, 0, 0)')

      const secondaryBtn = page.getByTestId('p4-btn-secondary')
      await secondaryBtn.hover()
      await expect
        .poll(() => secondaryBtn.evaluate((el) => getComputedStyle(el).borderTopColor))
        .toBe('rgba(0, 0, 0, 0)')

      const linkBtn = page.getByTestId('p4-btn-link')
      await linkBtn.hover()
      await expect
        .poll(() =>
          linkBtn.evaluate((el) => {
            const cs = getComputedStyle(el)
            return {
              bg: cs.backgroundColor,
              border: cs.borderTopColor,
              deco: cs.textDecorationLine,
            }
          }),
        )
        .toEqual({
          bg: 'rgba(0, 0, 0, 0)',
          border: 'rgba(0, 0, 0, 0)',
          deco: 'underline',
        })

      const dangerBtn = page.getByTestId('p4-btn-danger')
      await dangerBtn.hover()
      await expect
        .poll(() =>
          dangerBtn.evaluate((el) => {
            const cs = getComputedStyle(el)
            return cs.borderTopColor === cs.backgroundColor && cs.borderTopColor !== ''
          }),
        )
        .toBe(true)
      const dangerBorder = await dangerBtn.evaluate((el) => getComputedStyle(el).borderTopColor)
      expect(dangerBorder).not.toBe(accentColor)

      // #1160: Quiet danger button (variant="ghost" tone="danger")
      await page.mouse.move(0, 0)
      const quietDangerBtn = page.getByTestId('p4-btn-quiet-danger')
      await expect
        .poll(() =>
          quietDangerBtn.evaluate((el) => {
            const cs = getComputedStyle(el)
            return {
              bg: cs.backgroundColor,
              border: cs.borderTopColor,
              nonWhiteText: cs.color !== 'rgb(255, 255, 255)',
            }
          }),
        )
        .toEqual({
          bg: 'rgba(0, 0, 0, 0)',
          border: 'rgba(0, 0, 0, 0)',
          nonWhiteText: true,
        })

      await quietDangerBtn.hover()
      await expect
        .poll(() =>
          quietDangerBtn.evaluate((el) => {
            const cs = getComputedStyle(el)
            return {
              hasTintBg: cs.backgroundColor !== 'rgba(0, 0, 0, 0)',
              border: cs.borderTopColor,
            }
          }),
        )
        .toEqual({
          hasTintBg: true,
          border: 'rgba(0, 0, 0, 0)',
        })

      await page.mouse.move(0, 0)
      await maybeCapture(page, `preview4-desktop-${theme}.png`)
    }

    expect(errors).toEqual([])
  })

  test('#1159: FsusMarkdownEditor respects FsusConfigProvider zhCN locale and spaces toolbar overflow count cleanly', async ({
    page,
  }) => {
    const { errors } = attachPageErrorCollector(page)

    await page.setViewportSize({ width: 375, height: 812 })
    await page.goto('/preview4?theme=light&locale=zh-cn')

    const editor = page.getByTestId('p4-markdown-editor')
    await expect(editor).toBeVisible()
    await expect(editor).toHaveAttribute('aria-label', 'Markdown 编辑器')

    const modeLabels = await editor.locator('.fsus-markdown-editor__mode').allTextContents()
    expect(modeLabels.map((s) => s.trim())).toEqual(['源码', '实时', '分屏', '预览'])

    // On 375px mobile, toolbar overflows into Format tools button ("格式工具") with spaced count badge
    const moreBtn = editor.locator('.fsus-markdown-editor__command-more')
    await expect(moreBtn).toBeVisible()
    await expect(moreBtn).toContainText('格式工具')

    const moreMetrics = await moreBtn.evaluate((btn) => {
      const spans = Array.from(btn.querySelectorAll<HTMLElement>(':scope > span'))
      const labelRect = spans[0]!.getBoundingClientRect()
      const countRect = spans[1]!.getBoundingClientRect()
      const btnCs = getComputedStyle(btn)
      const countCs = getComputedStyle(spans[1]!)
      return {
        gap: parseFloat(btnCs.columnGap || btnCs.gap || '0'),
        separation: countRect.left - labelRect.right,
        countWidth: countRect.width,
        countHeight: countRect.height,
        countRadius: parseFloat(countCs.borderTopLeftRadius),
      }
    })
    expect(moreMetrics.gap).toBeGreaterThanOrEqual(8)
    expect(moreMetrics.separation).toBeGreaterThanOrEqual(6)
    expect(moreMetrics.countWidth).toBeGreaterThanOrEqual(18)
    expect(moreMetrics.countHeight).toBeGreaterThanOrEqual(18)
    expect(moreMetrics.countRadius).toBeGreaterThanOrEqual(99)

    // Reactive toggle back to English
    await page.locator('#p4-toggle-locale').click()
    await expect(editor).toHaveAttribute('aria-label', 'Markdown editor')
    await expect(moreBtn).toContainText('Format tools')

    expect(errors).toEqual([])
  })

  test('#1161 & #1158: FsusTable stacks cleanly on 375px viewports without clipping actions, supports scroll/stack modes, and zero page overflow', async ({
    page,
  }) => {
    const { errors } = attachPageErrorCollector(page)

    // Desktop 1280px: auto table stays tabular, explicit stack table stacks
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto('/preview4?theme=light&locale=en')

    const autoTable = page.getByTestId('p4-table-auto')
    await expect(autoTable.locator('thead')).toBeVisible()

    const stackTable = page.getByTestId('p4-table-stack')
    await expect(stackTable.locator('thead')).toBeHidden()

    // Mobile 375px: auto table stacks automatically; all action buttons fit unclipped inside container
    await page.setViewportSize({ width: 375, height: 812 })
    await expect(autoTable.locator('thead')).toBeHidden()

    const mobileAutoMetrics = await autoTable.evaluate((el) => {
      const box = el.getBoundingClientRect()
      const buttons = Array.from(el.querySelectorAll<HTMLElement>('.fsus-button')).map((b) => {
        const r = b.getBoundingClientRect()
        return {
          text: b.textContent?.trim(),
          left: r.left,
          right: r.right,
          insideLeft: r.left >= box.left - 1,
          insideRight: r.right <= box.right + 1,
        }
      })
      const firstActionCell = el.querySelector<HTMLElement>('td[data-col-key="actions"]')!
      const beforeContent = getComputedStyle(firstActionCell, '::before').content
      return {
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        beforeContent,
        buttons,
      }
    })

    expect(mobileAutoMetrics.scrollWidth).toBeLessThanOrEqual(mobileAutoMetrics.clientWidth + 1)
    expect(mobileAutoMetrics.beforeContent).toContain('Actions')
    expect(mobileAutoMetrics.buttons.length).toBe(6)
    for (const btn of mobileAutoMetrics.buttons) {
      expect(btn.insideLeft).toBe(true)
      expect(btn.insideRight).toBe(true)
    }

    // Clicking the trailing Delete button in row 1 succeeds cleanly at 375px
    await autoTable.getByRole('button', { name: 'Delete' }).first().click()
    await expect(page.getByTestId('p4-last-action')).toHaveText('delete-1')

    // Scroll mode keeps horizontal table with scroll affordance + keyboard focusable region
    const scrollTable = page.getByTestId('p4-table-scroll')
    await expect(scrollTable.locator('thead')).toBeVisible()
    await expect(scrollTable).toHaveAttribute('data-scroll-right', '')
    await expect(scrollTable).toHaveAttribute('tabindex', '0')

    // CopyableDetail & page have zero horizontal overflow at 375px
    const overflowMetrics = await page.evaluate(() => {
      const copyable = document.querySelector<HTMLElement>('[data-testid="p4-copyable-detail"]')!
      return {
        copyableOverflow: copyable.scrollWidth - copyable.clientWidth,
        docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      }
    })
    expect(overflowMetrics.copyableOverflow).toBeLessThanOrEqual(1)
    expect(overflowMetrics.docOverflow).toBeLessThanOrEqual(1)

    await maybeCapture(page, 'preview4-mobile-light.png')
    await page.goto('/preview4?theme=dark&locale=zh-cn')
    await expect(page.getByTestId('p4-table-auto').locator('thead')).toBeHidden()
    await maybeCapture(page, 'preview4-mobile-dark.png')

    expect(errors).toEqual([])
  })
})
