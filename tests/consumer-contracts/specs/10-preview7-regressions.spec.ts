import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { attachPageErrorCollector } from './helpers'

const captureDir = process.env.PREVIEW7_CAPTURE_DIR?.trim() || ''
const maybeCapture = async (page: Page, fileName: string) => {
  if (!captureDir) return
  mkdirSync(captureDir, { recursive: true })
  await page.screenshot({
    path: path.join(captureDir, fileName),
    fullPage: true,
    animations: 'disabled',
  })
}

const parseMs = (cssDuration: string): number => {
  const first = cssDuration.split(',')[0]?.trim() || '0s'
  if (first.endsWith('ms')) return parseFloat(first)
  if (first.endsWith('s')) return parseFloat(first) * 1000
  return parseFloat(first) || 0
}

test.describe('FsusUI 2.0 preview.7 regressions (#1172)', () => {
  test('#1172: FsusSelect and all form pickers animate with fsus-floating, rotate a single chevron smoothly, preserve keyboard/outside-click/inline behavior, and respect reduced motion', async ({
    page,
  }) => {
    const { errors } = attachPageErrorCollector(page)

    // 1. Desktop Light & Dark: verify chevron rotation, fsus-floating motion across all 8 components, keyboard + inline selection, and capture rendered evidence
    for (const theme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width: 1280, height: 900 })
      await page.goto(`/preview7?theme=${theme}&locale=en`)
      await expect(page.getByTestId('preview7-contract')).toBeVisible()

      // FsusSelect: single persistent chevron rotates 180deg over 140ms + dropdown uses fsus-floating
      const selectEl = page.getByTestId('p7-select')
      const chevronBefore = await selectEl.evaluate((el) => {
        const icon = el.querySelector<HTMLElement>('.fsus-select__chevron')!
        const cs = getComputedStyle(icon)
        return {
          transitionProperty: cs.transitionProperty,
          transitionDuration: cs.transitionDuration,
          transform: cs.transform,
          svgHtml: icon.innerHTML,
        }
      })
      expect(chevronBefore.transitionProperty).toContain('transform')
      expect(parseMs(chevronBefore.transitionDuration)).toBe(140)
      expect(chevronBefore.transform).toBe('none')

      await selectEl.click()
      const selectDropdown = page.locator('.fsus-select__dropdown:visible')
      await expect(selectDropdown).toBeVisible()

      const selectOpenMetrics = await page.evaluate(() => {
        const trigger = document.querySelector<HTMLElement>('[data-testid="p7-select"]')!
        const icon = trigger.querySelector<HTMLElement>('.fsus-select__chevron')!
        const pop = document.querySelector<HTMLElement>('.fsus-select__dropdown')!
        pop.classList.add('fsus-floating-enter-active', 'fsus-floating-enter-from')
        const popDur = getComputedStyle(pop).transitionDuration
        const popTf = getComputedStyle(pop).transform
        pop.classList.remove('fsus-floating-enter-active', 'fsus-floating-enter-from')
        return {
          hasDataOpen: trigger.hasAttribute('data-open'),
          chevronSvgHtml: icon.innerHTML,
          placement: pop.getAttribute('data-placement'),
          popDur,
          popTf,
        }
      })
      expect(selectOpenMetrics.hasDataOpen).toBe(true)
      expect(selectOpenMetrics.chevronSvgHtml).toBe(chevronBefore.svgHtml)
      expect(selectOpenMetrics.placement).toBe('bottom-start')
      expect(parseMs(selectOpenMetrics.popDur)).toBe(140)
      expect(selectOpenMetrics.popTf).not.toBe('none')

      // Wait for chevron rotation transition to finish and verify 180deg matrix
      await expect
        .poll(() =>
          selectEl.evaluate((el) => {
            const icon = el.querySelector<HTMLElement>('.fsus-select__chevron')!
            const tf = getComputedStyle(icon).transform
            return tf.startsWith('matrix(-1,')
          }),
        )
        .toBe(true)

      // Capture Desktop screenshot with open FsusSelect (rotated chevron + floating dropdown visible!)
      await maybeCapture(page, `preview7-desktop-${theme}.png`)

      // Keyboard navigation & Escape dismissal
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Enter')
      await expect(selectDropdown).toHaveCount(0)
      await expect(selectEl).toContainText('In progress')

      // FsusSelect with teleported: false (inline selection & click-outside dismissal)
      const inlineSelect = page.getByTestId('p7-select-inline')
      await inlineSelect.click()
      const inlineDropdown = inlineSelect.locator('.fsus-select__dropdown')
      await expect(inlineDropdown).toBeVisible()
      await inlineDropdown.getByRole('option', { name: 'Beta channel' }).click()
      await expect(inlineDropdown).toHaveCount(0)
      await expect(inlineSelect).toContainText('Beta channel')

      // Re-open inline select and dismiss via click outside
      await inlineSelect.click()
      await expect(inlineDropdown).toBeVisible()
      await page.getByTestId('p7-outside-target').click()
      await expect(inlineDropdown).toHaveCount(0)

      // FsusAutocomplete: focus opens suggestions with fsus-floating & Escape dismisses
      const autoInput = page.locator('.fsus-autocomplete__input')
      await autoInput.focus()
      const autoPop = page.locator('.fsus-select__dropdown:visible')
      await expect(autoPop).toBeVisible()
      const autoMotion = await page.evaluate(() => {
        const pop = document.querySelector<HTMLElement>('.fsus-select__dropdown')!
        pop.classList.add('fsus-floating-enter-active', 'fsus-floating-enter-from')
        const dur = getComputedStyle(pop).transitionDuration
        const tf = getComputedStyle(pop).transform
        pop.classList.remove('fsus-floating-enter-active', 'fsus-floating-enter-from')
        return { dur, tf, placement: pop.getAttribute('data-placement') }
      })
      expect(parseMs(autoMotion.dur)).toBe(140)
      expect(autoMotion.tf).not.toBe('none')
      expect(autoMotion.placement).toBe('bottom-start')
      await page.keyboard.press('Escape')
      await expect(autoPop).toHaveCount(0)

      // FsusCascader: single chevron + fsus-floating popup + Escape dismiss
      const cascader = page.locator('.fsus-cascader')
      await cascader.click()
      const cascaderPop = page.locator('.fsus-cascader__dropdown:visible')
      await expect(cascaderPop).toBeVisible()
      const cascaderMotion = await page.evaluate(() => {
        const trigger = document.querySelector<HTMLElement>('.fsus-cascader')!
        const pop = document.querySelector<HTMLElement>('.fsus-cascader__dropdown')!
        pop.classList.add('fsus-floating-enter-active', 'fsus-floating-enter-from')
        const dur = getComputedStyle(pop).transitionDuration
        const tf = getComputedStyle(pop).transform
        pop.classList.remove('fsus-floating-enter-active', 'fsus-floating-enter-from')
        return {
          hasOpen: trigger.hasAttribute('data-open'),
          hasChevron: Boolean(trigger.querySelector('.fsus-select__chevron')),
          dur,
          tf,
          placement: pop.getAttribute('data-placement'),
        }
      })
      expect(cascaderMotion.hasOpen).toBe(true)
      expect(cascaderMotion.hasChevron).toBe(true)
      expect(parseMs(cascaderMotion.dur)).toBe(140)
      expect(cascaderMotion.tf).not.toBe('none')
      expect(cascaderMotion.placement).toBe('bottom-start')
      await page.keyboard.press('Escape')
      await expect(cascaderPop).toHaveCount(0)

      // FsusTreeSelect, FsusDatePicker, FsusTimePicker, FsusColorPicker (Popover-backed fsus-floating)
      for (const triggerSel of [
        '.fsus-tree-select',
        '.fsus-date-picker',
        '.fsus-time-picker',
        '.fsus-color-picker__trigger',
      ]) {
        await page.locator(triggerSel).click()
        const pop = page.locator('.fsus-popover:visible')
        await expect(pop).toBeVisible()
        const popMotion = await page.evaluate(() => {
          const el = document.querySelector<HTMLElement>('.fsus-popover')!
          el.classList.add('fsus-floating-enter-active', 'fsus-floating-enter-from')
          const dur = getComputedStyle(el).transitionDuration
          const tf = getComputedStyle(el).transform
          el.classList.remove('fsus-floating-enter-active', 'fsus-floating-enter-from')
          return { dur, tf, placement: el.getAttribute('data-placement') }
        })
        expect(parseMs(popMotion.dur)).toBe(140)
        expect(popMotion.tf).not.toBe('none')
        expect(popMotion.placement).toBeTruthy()
        await page.keyboard.press('Escape')
        await expect(pop).toHaveCount(0)
      }

      // FsusTimeSelect (backed by FsusSelect)
      const timeSelect = page.getByTestId('p7-time-select')
      await timeSelect.click()
      await expect(selectDropdown).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(selectDropdown).toHaveCount(0)

      // Mobile 375px layout check + capture
      await page.setViewportSize({ width: 375, height: 812 })
      await page.goto(`/preview7?theme=${theme}&locale=en`)
      await expect(page.getByTestId('preview7-contract')).toBeVisible()
      const mobileOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      )
      expect(mobileOverflow).toBeLessThanOrEqual(1)
      await maybeCapture(page, `preview7-mobile-${theme}.png`)
    }

    // 2. ConfigProvider motion="reduced": chevron & popup collapse to 1ms, popup transform=none, chevron keeps rotated final state
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto('/preview7?theme=light&locale=en&motion=reduced')
    await expect(page.getByTestId('preview7-contract')).toBeVisible()
    await page.getByTestId('p7-select').click()
    await expect(page.locator('.fsus-select__dropdown:visible')).toBeVisible()
    const configReduced = await page.evaluate(() => {
      const trigger = document.querySelector<HTMLElement>('[data-testid="p7-select"]')!
      const chevron = trigger.querySelector<HTMLElement>('.fsus-select__chevron')!
      const pop = document.querySelector<HTMLElement>('.fsus-select__dropdown')!
      pop.classList.add('fsus-floating-enter-active', 'fsus-floating-enter-from')
      const res = {
        triggerMotion: trigger.getAttribute('data-fsus-motion'),
        popMotion: pop.getAttribute('data-fsus-motion'),
        chevronDur: getComputedStyle(chevron).transitionDuration,
        chevronTransform: getComputedStyle(chevron).transform,
        popDur: getComputedStyle(pop).transitionDuration,
        popTf: getComputedStyle(pop).transform,
      }
      pop.classList.remove('fsus-floating-enter-active', 'fsus-floating-enter-from')
      return res
    })
    expect(configReduced.triggerMotion).toBe('reduced')
    expect(configReduced.popMotion).toBe('reduced')
    expect(parseMs(configReduced.chevronDur)).toBe(1)
    expect(parseMs(configReduced.popDur)).toBe(1)
    expect(configReduced.popTf).toBe('none')
    await expect
      .poll(() =>
        page
          .getByTestId('p7-select')
          .evaluate((el) =>
            getComputedStyle(el.querySelector<HTMLElement>('.fsus-select__chevron')!).transform.startsWith(
              'matrix(-1,',
            ),
          ),
      )
      .toBe(true)
    await page.keyboard.press('Escape')
    await expect(page.locator('.fsus-select__dropdown')).toHaveCount(0)

    // 3. OS prefers-reduced-motion: reduce collapses both chevron & popup transitions cleanly
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto('/preview7?theme=light&locale=en')
    await expect(page.getByTestId('preview7-contract')).toBeVisible()
    await page.locator('.fsus-cascader').click()
    await expect(page.locator('.fsus-cascader__dropdown:visible')).toBeVisible()
    const mediaReduced = await page.evaluate(() => {
      const chevron = document.querySelector<HTMLElement>('.fsus-cascader .fsus-select__chevron')!
      const pop = document.querySelector<HTMLElement>('.fsus-cascader__dropdown')!
      pop.classList.add('fsus-floating-enter-active', 'fsus-floating-enter-from')
      const res = {
        chevronDur: getComputedStyle(chevron).transitionDuration,
        popDur: getComputedStyle(pop).transitionDuration,
        popTf: getComputedStyle(pop).transform,
      }
      pop.classList.remove('fsus-floating-enter-active', 'fsus-floating-enter-from')
      return res
    })
    expect(parseMs(mediaReduced.chevronDur)).toBe(1)
    expect(parseMs(mediaReduced.popDur)).toBe(1)
    expect(mediaReduced.popTf).toBe('none')
    await page.keyboard.press('Escape')
    await expect(page.locator('.fsus-cascader__dropdown')).toHaveCount(0)

    expect(errors).toEqual([])
  })
})
