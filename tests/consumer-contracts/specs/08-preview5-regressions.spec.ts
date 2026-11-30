import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { attachPageErrorCollector } from './helpers'

const captureDir = process.env.PREVIEW5_CAPTURE_DIR?.trim() || ''
const maybeCapture = async (page: Page, fileName: string) => {
  if (!captureDir) return
  mkdirSync(captureDir, { recursive: true })
  await page.screenshot({
    path: path.join(captureDir, fileName),
    fullPage: true,
    animations: 'disabled',
  })
}

test.describe('FsusUI 2.0 preview.5 regressions (#1162, #1163, #1164)', () => {
  test('#1162 & #1163: FsusTag/FsusCheckTag keep intrinsic width in flex-column/grid containers and FsusConversationContextBar aligns cleanly without phantom title', async ({
    page,
  }) => {
    const { errors } = attachPageErrorCollector(page)

    for (const theme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width: 1280, height: 900 })
      await page.goto(`/preview5?theme=${theme}&locale=zh-cn`)
      await expect(page.getByTestId('preview5-contract')).toBeVisible()

      // #1162: Tag inside FsusResourceListItem (flex-column) and Grid containers stays intrinsic width
      const tagMetrics = await page.evaluate(() => {
        const resMain = document.querySelector<HTMLElement>('[data-testid="p5-resource-list"] .fsus-resource-list__main')!
        const resTag = document.querySelector<HTMLElement>('[data-testid="p5-tag-in-resource"]')!
        const grid = document.querySelector<HTMLElement>('[data-testid="p5-grid-container"]')!
        const gridTag = document.querySelector<HTMLElement>('[data-testid="p5-tag-in-grid"]')!
        const gridCheckTag = document.querySelector<HTMLElement>('[data-testid="p5-check-tag-in-grid"]')!
        const row = document.querySelector<HTMLElement>('[data-testid="p5-row-container"]')!
        const rowTag = document.querySelector<HTMLElement>('[data-testid="p5-tag-in-row"]')!

        const rowRect = row.getBoundingClientRect()
        const rowTagRect = rowTag.getBoundingClientRect()
        const rowCenterY = rowRect.top + rowRect.height / 2
        const tagCenterY = rowTagRect.top + rowTagRect.height / 2

        return {
          resMainW: resMain.getBoundingClientRect().width,
          resTagW: resTag.getBoundingClientRect().width,
          gridW: grid.getBoundingClientRect().width,
          gridTagW: gridTag.getBoundingClientRect().width,
          gridCheckTagW: gridCheckTag.getBoundingClientRect().width,
          rowCenterDelta: Math.abs(rowCenterY - tagCenterY),
        }
      })

      expect(tagMetrics.resMainW).toBeGreaterThan(300)
      expect(tagMetrics.resTagW).toBeLessThan(120)
      expect(tagMetrics.gridW).toBeGreaterThan(300)
      expect(tagMetrics.gridTagW).toBeLessThan(120)
      expect(tagMetrics.gridCheckTagW).toBeLessThan(120)
      expect(tagMetrics.rowCenterDelta).toBeLessThanOrEqual(1.5)

      // #1163: Untitled FsusConversationContextBar omits title span and aligns first chip flush to start padding
      const ctxMetrics = await page.evaluate(() => {
        const untitled = document.querySelector<HTMLElement>('[data-testid="p5-ctx-untitled"]')!
        const untitledTitle = untitled.querySelector('.fsus-conversation-context__title')
        const firstChip = untitled.querySelector<HTMLElement>('[data-testid="p5-ctx-tag"]')!
        const meta1 = untitled.querySelector<HTMLElement>('[data-testid="p5-ctx-meta-1"]')!
        const untitledCs = getComputedStyle(untitled)
        const untitledRect = untitled.getBoundingClientRect()
        const firstChipRect = firstChip.getBoundingClientRect()
        const meta1Rect = meta1.getBoundingClientRect()

        const titled = document.querySelector<HTMLElement>('[data-testid="p5-ctx-titled"]')!
        const titledTitle = titled.querySelector<HTMLElement>('.fsus-conversation-context__title')!
        const titledTag = titled.querySelector<HTMLElement>('[data-testid="p5-ctx-titled-tag"]')!

        return {
          hasUntitledTitle: Boolean(untitledTitle),
          paddingLeft: parseFloat(untitledCs.paddingLeft),
          firstChipOffsetLeft: firstChipRect.left - untitledRect.left,
          gapToMeta1: meta1Rect.left - firstChipRect.right,
          titledText: titledTitle.textContent?.trim(),
          titledTitleLeft: titledTitle.getBoundingClientRect().left - titled.getBoundingClientRect().left,
          titledTagRightOfTitle: titledTag.getBoundingClientRect().left > titledTitle.getBoundingClientRect().right + 20,
        }
      })

      expect(ctxMetrics.hasUntitledTitle).toBe(false)
      expect(Math.abs(ctxMetrics.firstChipOffsetLeft - ctxMetrics.paddingLeft)).toBeLessThanOrEqual(1.5)
      expect(ctxMetrics.gapToMeta1).toBeLessThan(32)
      expect(ctxMetrics.titledText).toBe('Incident #42')
      expect(Math.abs(ctxMetrics.titledTitleLeft - ctxMetrics.paddingLeft)).toBeLessThanOrEqual(1.5)
      expect(ctxMetrics.titledTagRightOfTitle).toBe(true)

      await maybeCapture(page, `preview5-desktop-${theme}.png`)
    }

    expect(errors).toEqual([])
  })

  test('#1164: FsusMarkdownEditor toolbar overflow probes match real button widths and keep all commands reachable on 375px mobile', async ({
    page,
  }) => {
    const { errors } = attachPageErrorCollector(page)

    for (const theme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width: 375, height: 812 })
      await page.goto(`/preview5?theme=${theme}&locale=zh-cn`)

      const editor = page.getByTestId('p5-markdown-editor')
      await expect(editor).toBeVisible()
      await expect(editor).toHaveAttribute('aria-label', 'Markdown 编辑器')

      // Wait for ResizeObserver + rAF toolbar overflow calculation to settle
      await expect
        .poll(async () => {
          return editor.evaluate((el) => {
            const commands = el.querySelector<HTMLElement>('.fsus-markdown-editor__commands')
            if (!commands) return false
            return commands.scrollWidth <= commands.clientWidth + 1
          })
        })
        .toBe(true)

      const toolbarMetrics = await editor.evaluate((el) => {
        const commands = el.querySelector<HTMLElement>('.fsus-markdown-editor__commands')!
        const commandsRect = commands.getBoundingClientRect()
        const visibleButtons = Array.from(
          commands.querySelectorAll<HTMLButtonElement>(':scope > button'),
        )
        const probeCommands = Array.from(
          el.querySelectorAll<HTMLElement>(
            '.fsus-markdown-editor__command-measure [data-measure-role="command"]',
          ),
        )
        const realMore = el.querySelector<HTMLElement>('.fsus-markdown-editor__command-more')!
        const probeMore = el.querySelector<HTMLElement>(
          '.fsus-markdown-editor__command-measure [data-measure-role="more"]',
        )!

        const widthDiffs = visibleButtons.map((btn, idx) => {
          const probe = probeCommands[idx]
          return {
            label: btn.textContent?.trim(),
            realW: btn.getBoundingClientRect().width,
            probeW: probe ? probe.getBoundingClientRect().width : 0,
            clippedRight: btn.getBoundingClientRect().right > commandsRect.right + 1,
          }
        })

        const realMoreCs = getComputedStyle(realMore)
        const probeMoreCs = getComputedStyle(probeMore)

        return {
          commandsScrollWidth: commands.scrollWidth,
          commandsClientWidth: commands.clientWidth,
          visibleLabels: visibleButtons.map((b) => b.textContent?.trim() || ''),
          widthDiffs,
          realMorePaddingLeft: parseFloat(realMoreCs.paddingLeft),
          probeMorePaddingLeft: parseFloat(probeMoreCs.paddingLeft),
          realMoreGap: parseFloat(realMoreCs.columnGap || realMoreCs.gap || '0'),
          probeMoreGap: parseFloat(probeMoreCs.columnGap || probeMoreCs.gap || '0'),
          probeMoreWidth: probeMore.getBoundingClientRect().width,
          realMoreWidth: realMore.getBoundingClientRect().width,
          docOverflow: document.documentElement.scrollWidth - window.innerWidth,
        }
      })

      expect(toolbarMetrics.commandsScrollWidth).toBeLessThanOrEqual(
        toolbarMetrics.commandsClientWidth + 1,
      )
      expect(toolbarMetrics.docOverflow).toBeLessThanOrEqual(1)
      expect(toolbarMetrics.visibleLabels.length).toBeGreaterThanOrEqual(1)
      expect(toolbarMetrics.probeMorePaddingLeft).toBe(toolbarMetrics.realMorePaddingLeft)
      expect(toolbarMetrics.probeMoreGap).toBe(toolbarMetrics.realMoreGap)
      expect(toolbarMetrics.probeMoreWidth).toBeGreaterThanOrEqual(
        toolbarMetrics.realMoreWidth - 1.5,
      )

      for (const item of toolbarMetrics.widthDiffs) {
        expect(item.clippedRight).toBe(false)
        expect(Math.abs(item.probeW - item.realW)).toBeLessThanOrEqual(1.5)
      }

      // Open overflow tray and verify every primary + secondary command (especially "链接") is reachable!
      const moreBtn = editor.locator('.fsus-markdown-editor__command-more')
      await expect(moreBtn).toBeVisible()
      await moreBtn.click()

      const tray = editor.locator('.fsus-markdown-editor__command-tray')
      await expect(tray).toBeVisible()
      const overflowLabels = (
        await tray.locator('button').allTextContents()
      ).map((s) => s.trim())

      const allReachable = new Set([...toolbarMetrics.visibleLabels, ...overflowLabels])
      for (const expectedCmd of ['加粗', '斜体', '标题', '引用', '代码', '链接', '插入图片', '粘贴为 Markdown']) {
        expect(allReachable.has(expectedCmd)).toBe(true)
      }

      // Untitled FsusConversationContextBar on 375px mobile keeps first chip flush left (not centered)
      const mobileCtx = await page.evaluate(() => {
        const untitled = document.querySelector<HTMLElement>('[data-testid="p5-ctx-untitled"]')!
        const firstChip = untitled.querySelector<HTMLElement>('[data-testid="p5-ctx-tag"]')!
        const padLeft = parseFloat(getComputedStyle(untitled).paddingLeft)
        return {
          offsetLeft: firstChip.getBoundingClientRect().left - untitled.getBoundingClientRect().left,
          padLeft,
        }
      })
      expect(Math.abs(mobileCtx.offsetLeft - mobileCtx.padLeft)).toBeLessThanOrEqual(1.5)

      await maybeCapture(page, `preview5-mobile-${theme}.png`)
    }

    expect(errors).toEqual([])
  })
})
