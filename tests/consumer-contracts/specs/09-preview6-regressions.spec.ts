import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { attachPageErrorCollector } from './helpers'

const captureDir = process.env.PREVIEW6_CAPTURE_DIR?.trim() || ''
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

test.describe('FsusUI 2.0 preview.6 regressions (#1165–#1171)', () => {
  test('#1165–#1170: layout, density inheritance, single-root Select + scoped CSS, RadioButton/CheckboxButton, and Tabs sliding indicator on Desktop & Mobile (Light + Dark)', async ({
    page,
  }) => {
    const { errors } = attachPageErrorCollector(page)

    for (const theme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width: 1280, height: 900 })
      await page.goto(`/preview6?theme=${theme}&locale=en`)
      await expect(page.getByTestId('preview6-contract')).toBeVisible()

      // #1167: SiteHeader maxWidth="76rem" aligns with 76rem workspace container
      const headerAlignment = await page.evaluate(() => {
        const inner = document.querySelector<HTMLElement>('[data-testid="p6-site-header"] .fsus-site-header__inner')!
        const workspace = document.querySelector<HTMLElement>('[data-testid="p6-workspace"]')!
        return {
          innerWidth: inner.getBoundingClientRect().width,
          workspaceWidth: workspace.getBoundingClientRect().width,
          maxWidthStyle: getComputedStyle(inner).maxWidth,
        }
      })
      expect(Math.abs(headerAlignment.innerWidth - headerAlignment.workspaceWidth)).toBeLessThanOrEqual(2)
      expect(parseFloat(headerAlignment.maxWidthStyle)).toBeCloseTo(76 * 16, 0)

      // #1166: FsusSelect single root receives parent <style scoped> width (10rem = 160px) and displays slot labels BEFORE opening
      const selectMetrics = await page.evaluate(() => {
        const scopedEl = document.querySelector<HTMLElement>('[data-testid="p6-select-scoped"]')!
        const groupedEl = document.querySelector<HTMLElement>('[data-testid="p6-select-grouped"]')!
        const scopedHasVueScopeAttr = Array.from(scopedEl.attributes).some((attr) =>
          attr.name.startsWith('data-v-'),
        )
        return {
          scopedTag: scopedEl.tagName,
          scopedClass: scopedEl.className,
          scopedHasVueScopeAttr,
          scopedWidth: scopedEl.getBoundingClientRect().width,
          scopedLabel: scopedEl.querySelector('.fsus-select__value')?.textContent?.trim(),
          groupedLabel: groupedEl.querySelector('.fsus-select__value')?.textContent?.trim(),
        }
      })
      expect(selectMetrics.scopedTag).toBe('DIV')
      expect(selectMetrics.scopedClass).toContain('fsus-select')
      expect(selectMetrics.scopedClass).toContain('p6-scoped-select')
      expect(selectMetrics.scopedHasVueScopeAttr).toBe(true)
      expect(Math.abs(selectMetrics.scopedWidth - 160)).toBeLessThanOrEqual(2)
      expect(selectMetrics.scopedLabel).toBe('All statuses')
      expect(selectMetrics.groupedLabel).toBe('Open items')

      // #1169: Subtree data-fsus-density="compact" -> 40px, default -> 44px, spacious -> 48px
      const densityMetrics = await page.evaluate(() => {
        const h = (testId: string, wrapperSelector?: string) => {
          const el = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!
          const target = wrapperSelector ? el.closest<HTMLElement>(wrapperSelector)! : el
          return Math.round(target.getBoundingClientRect().height)
        }
        return {
          defaultBtn: h('p6-density-default-btn'),
          defaultInput: h('p6-density-default-input', '.fsus-input'),
          compactBtn: h('p6-density-compact-btn'),
          compactInput: h('p6-density-compact-input', '.fsus-input'),
          compactSelect: h('p6-density-compact-select'),
          spaciousBtn: h('p6-density-spacious-btn'),
          spaciousInput: h('p6-density-spacious-input', '.fsus-input'),
        }
      })
      expect(densityMetrics.defaultBtn).toBe(44)
      expect(densityMetrics.defaultInput).toBe(44)
      expect(densityMetrics.compactBtn).toBe(40)
      expect(densityMetrics.compactInput).toBe(40)
      expect(densityMetrics.compactSelect).toBe(40)
      expect(densityMetrics.spaciousBtn).toBe(48)
      expect(densityMetrics.spaciousInput).toBe(48)

      // #1170: FsusRadioButton & FsusCheckboxButton styling, typography tokens, and connected button-group seams
      const radioMetrics = await page.evaluate(() => {
        const groupSm = document.querySelector<HTMLElement>('[data-testid="p6-radio-group-sm"]')!
        const sm1 = document.querySelector<HTMLElement>('[data-testid="p6-radio-btn-sm-1"]')!
        const sm2 = document.querySelector<HTMLElement>('[data-testid="p6-radio-btn-sm-2"]')!
        const md1 = document.querySelector<HTMLElement>('[data-testid="p6-radio-btn-md-1"]')!
        const chk1 = document.querySelector<HTMLElement>('[data-testid="p6-check-btn-1"]')!
        const chk2 = document.querySelector<HTMLElement>('[data-testid="p6-check-btn-2"]')!

        const groupSmCs = getComputedStyle(groupSm)
        const sm1Cs = getComputedStyle(sm1)
        const sm2Cs = getComputedStyle(sm2)
        const md1Cs = getComputedStyle(md1)
        const chk2Cs = getComputedStyle(chk2)

        return {
          groupGap: parseFloat(groupSmCs.columnGap || groupSmCs.gap || '0'),
          sm1Display: sm1Cs.display,
          sm1AlignItems: sm1Cs.alignItems,
          sm1FontSize: parseFloat(sm1Cs.fontSize),
          sm1Height: Math.round(sm1.getBoundingClientRect().height),
          sm1RadiusRight: parseFloat(sm1Cs.borderTopRightRadius),
          sm2MarginLeft: parseFloat(sm2Cs.marginLeft),
          md1FontSize: parseFloat(md1Cs.fontSize),
          md1Height: Math.round(md1.getBoundingClientRect().height),
          chk1Display: getComputedStyle(chk1).display,
          chk2MarginLeft: parseFloat(chk2Cs.marginLeft),
        }
      })
      expect(radioMetrics.groupGap).toBe(0)
      expect(['flex', 'inline-flex']).toContain(radioMetrics.sm1Display)
      expect(radioMetrics.sm1AlignItems).toBe('center')
      expect(radioMetrics.sm1FontSize).toBe(13)
      expect(radioMetrics.sm1Height).toBe(40)
      expect(radioMetrics.sm1RadiusRight).toBe(0)
      expect(radioMetrics.sm2MarginLeft).toBe(-1)
      expect(radioMetrics.md1FontSize).toBe(14)
      expect(radioMetrics.md1Height).toBe(44)
      expect(['flex', 'inline-flex']).toContain(radioMetrics.chk1Display)
      expect(radioMetrics.chk2MarginLeft).toBe(-1)

      // #1168: Borderless FsusResourceList, FsusCollectionToolbar flex growth, and vertically centered FsusEmptySelectionState
      const primitiveMetrics = await page.evaluate(() => {
        const list = document.querySelector<HTMLElement>('[data-testid="p6-borderless-list"]')!
        const listCs = getComputedStyle(list)
        const toolbar = document.querySelector<HTMLElement>('[data-testid="p6-toolbar"]')!
        const toolbarStart = toolbar.querySelector<HTMLElement>('.fsus-collection-toolbar__start')!
        const toolbarEnd = toolbar.querySelector<HTMLElement>('.fsus-collection-toolbar__end')!
        const splitSecondary = document.querySelector<HTMLElement>('[data-testid="p6-split-pane"] .fsus-split-pane__end')!
        const emptySel = document.querySelector<HTMLElement>('[data-testid="p6-empty-selection"]')!
        const emptyTitle = emptySel.querySelector<HTMLElement>('.fsus-empty-state__title')!

        const secondaryRect = splitSecondary.getBoundingClientRect()
        const emptyTitleRect = emptyTitle.getBoundingClientRect()
        const secondaryMidY = secondaryRect.top + secondaryRect.height / 2
        const emptyMidY = emptyTitleRect.top + emptyTitleRect.height / 2

        return {
          listBorderTopWidth: parseFloat(listCs.borderTopWidth),
          toolbarStartFlexGrow: parseFloat(getComputedStyle(toolbarStart).flexGrow),
          toolbarStartWidth: toolbarStart.getBoundingClientRect().width,
          toolbarEndLeft: toolbarEnd.getBoundingClientRect().left,
          toolbarRight: toolbar.getBoundingClientRect().right,
          secondaryHeight: secondaryRect.height,
          emptyHeight: emptySel.getBoundingClientRect().height,
          emptyCenterDelta: Math.abs(secondaryMidY - emptyMidY),
        }
      })
      expect(primitiveMetrics.listBorderTopWidth).toBe(0)
      expect(primitiveMetrics.toolbarStartFlexGrow).toBeGreaterThanOrEqual(1)
      expect(primitiveMetrics.toolbarStartWidth).toBeGreaterThan(400)
      expect(primitiveMetrics.secondaryHeight).toBeGreaterThanOrEqual(300)
      expect(primitiveMetrics.emptyHeight).toBeGreaterThanOrEqual(280)
      expect(primitiveMetrics.emptyCenterDelta).toBeLessThan(48)

      // #1165: FsusTabs sliding active indicator tracks tab switch and uses motion tokens
      const tabsEl = page.getByTestId('p6-tabs')
      await expect
        .poll(() =>
          tabsEl.evaluate((el) => el.querySelector('.fsus-tabs__nav')?.hasAttribute('data-indicator-animated')),
        )
        .toBe(true)

      const beforeSwitch = await tabsEl.evaluate((el) => {
        const ind = el.querySelector<HTMLElement>('.fsus-tabs__indicator')!
        const tab0 = el.querySelectorAll<HTMLElement>('[role="tab"]')[0]!
        return {
          indWidth: parseFloat(ind.style.width),
          tab0Width: tab0.offsetWidth,
          indTransform: ind.style.transform,
          indTransitionDuration: getComputedStyle(ind).transitionDuration,
        }
      })
      expect(Math.abs(beforeSwitch.indWidth - beforeSwitch.tab0Width)).toBeLessThanOrEqual(2)
      expect(parseMs(beforeSwitch.indTransitionDuration)).toBe(220)

      await tabsEl.locator('[role="tab"]').nth(1).click()
      await expect(page.getByTestId('p6-pane-architecture')).toBeVisible()

      const afterSwitch = await tabsEl.evaluate((el) => {
        const ind = el.querySelector<HTMLElement>('.fsus-tabs__indicator')!
        const tab1 = el.querySelectorAll<HTMLElement>('[role="tab"]')[1]!
        const pane = el.querySelector<HTMLElement>('.fsus-tabs__pane')!
        return {
          indWidth: parseFloat(ind.style.width),
          tab1Width: tab1.offsetWidth,
          tab1Left: tab1.offsetLeft,
          indTransform: ind.style.transform,
          paneAnimName: getComputedStyle(pane).animationName,
          paneCount: el.querySelectorAll('[role="tabpanel"]').length,
        }
      })
      expect(afterSwitch.paneCount).toBe(1)
      expect(Math.abs(afterSwitch.indWidth - afterSwitch.tab1Width)).toBeLessThanOrEqual(2)
      expect(afterSwitch.indTransform).toMatch(
        new RegExp(`translate3d\\(${afterSwitch.tab1Left}px,\\s*0(?:px)?,\\s*0(?:px)?\\)`),
      )
      expect(afterSwitch.paneAnimName).toBe('fsus-tabs-pane-enter')

      // Reset to tab 0 for consistent screenshot composition
      await tabsEl.locator('[role="tab"]').nth(0).click()
      await expect(page.getByTestId('p6-pane-overview')).toBeVisible()

      await maybeCapture(page, `preview6-desktop-${theme}.png`)

      // Mobile 375px layout check + capture
      await page.setViewportSize({ width: 375, height: 812 })
      await page.goto(`/preview6?theme=${theme}&locale=en`)
      await expect(page.getByTestId('preview6-contract')).toBeVisible()
      const mobileOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      )
      expect(mobileOverflow).toBeLessThanOrEqual(1)
      await maybeCapture(page, `preview6-mobile-${theme}.png`)
    }

    expect(errors).toEqual([])
  })

  test('#1171: Drawer, Dialog, Dropdown, Popover, and Tooltip wire motion transitions in full mode and collapse to 1ms / transform:none under reduced motion', async ({
    page,
  }) => {
    const { errors } = attachPageErrorCollector(page)

    // 1. Full motion mode: verify CSS transition rules and clean open/close across all 5 overlays
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto('/preview6?theme=light&locale=en')
    await expect(page.getByTestId('preview6-contract')).toBeVisible()

    // Inspect active transition CSS tokens by probing computed transitions on live mounted overlays
    await page.getByTestId('p6-open-drawer-left-btn').click()
    const drawerOverlay = page.locator('.fsus-drawer-overlay')
    await expect(drawerOverlay).toBeVisible()
    const drawerMotion = await page.evaluate(() => {
      const overlay = document.querySelector<HTMLElement>('.fsus-drawer-overlay')!
      const panel = overlay.querySelector<HTMLElement>('.fsus-drawer')!
      overlay.classList.add('fsus-drawer-overlay-enter-active', 'fsus-drawer-overlay-enter-from')
      const activeDur = getComputedStyle(overlay).transitionDuration
      const panelDur = getComputedStyle(panel).transitionDuration
      const panelTransform = getComputedStyle(panel).transform
      overlay.classList.remove('fsus-drawer-overlay-enter-active', 'fsus-drawer-overlay-enter-from')
      return { activeDur, panelDur, panelTransform, placement: panel.getAttribute('data-placement') }
    })
    expect(drawerMotion.placement).toBe('left')
    expect(parseMs(drawerMotion.activeDur)).toBe(360)
    expect(parseMs(drawerMotion.panelDur)).toBe(360)
    expect(drawerMotion.panelTransform).not.toBe('none')
    await page.keyboard.press('Escape')
    await expect(drawerOverlay).toHaveCount(0)

    await page.getByTestId('p6-open-dialog-btn').click()
    const dialogOverlay = page.locator('.fsus-dialog-overlay')
    await expect(dialogOverlay).toBeVisible()
    const dialogMotion = await page.evaluate(() => {
      const overlay = document.querySelector<HTMLElement>('.fsus-dialog-overlay')!
      const panel = overlay.querySelector<HTMLElement>('.fsus-dialog')!
      overlay.classList.add('fsus-dialog-overlay-enter-active', 'fsus-dialog-overlay-enter-from')
      const activeDur = getComputedStyle(overlay).transitionDuration
      const panelDur = getComputedStyle(panel).transitionDuration
      const panelTransform = getComputedStyle(panel).transform
      overlay.classList.remove('fsus-dialog-overlay-enter-active', 'fsus-dialog-overlay-enter-from')
      return { activeDur, panelDur, panelTransform }
    })
    expect(parseMs(dialogMotion.activeDur)).toBe(300)
    expect(parseMs(dialogMotion.panelDur)).toBe(300)
    expect(dialogMotion.panelTransform).not.toBe('none')
    await page.keyboard.press('Escape')
    await expect(dialogOverlay).toBeHidden()

    await page.getByTestId('p6-dropdown-btn').click()
    const dropdownPopper = page.locator('.fsus-dropdown__popper')
    await expect(dropdownPopper).toBeVisible()
    const ddMotion = await page.evaluate(() => {
      const pop = document.querySelector<HTMLElement>('.fsus-dropdown__popper')!
      pop.classList.add('fsus-floating-enter-active', 'fsus-floating-enter-from')
      const dur = getComputedStyle(pop).transitionDuration
      const tf = getComputedStyle(pop).transform
      pop.classList.remove('fsus-floating-enter-active', 'fsus-floating-enter-from')
      return { dur, tf, placement: pop.getAttribute('data-placement') }
    })
    expect(parseMs(ddMotion.dur)).toBe(140)
    expect(ddMotion.tf).not.toBe('none')
    expect(['bottom-start', 'top-start']).toContain(ddMotion.placement)
    await page.getByTestId('p6-dd-item-inspect').click()
    await expect(dropdownPopper).toHaveCount(0)
    await expect(page.getByTestId('p6-dropdown-btn')).toContainText('inspect')

    await page.getByTestId('p6-popover-btn').click()
    const popover = page.locator('.fsus-popover')
    await expect(popover).toBeVisible()
    const popMotion = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.fsus-popover')!
      el.classList.add('fsus-floating-enter-active', 'fsus-floating-enter-from')
      const dur = getComputedStyle(el).transitionDuration
      const tf = getComputedStyle(el).transform
      el.classList.remove('fsus-floating-enter-active', 'fsus-floating-enter-from')
      return { dur, tf }
    })
    expect(parseMs(popMotion.dur)).toBe(140)
    expect(popMotion.tf).not.toBe('none')
    await page.keyboard.press('Escape')
    await expect(popover).toHaveCount(0)

    await page.getByTestId('p6-tooltip-btn').click()
    const tooltip = page.locator('.fsus-tooltip')
    await expect(tooltip).toBeVisible()
    const tipMotion = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.fsus-tooltip')!
      el.classList.add('fsus-floating-enter-active', 'fsus-floating-enter-from')
      const dur = getComputedStyle(el).transitionDuration
      const tf = getComputedStyle(el).transform
      el.classList.remove('fsus-floating-enter-active', 'fsus-floating-enter-from')
      return { dur, tf }
    })
    expect(parseMs(tipMotion.dur)).toBe(140)
    expect(tipMotion.tf).not.toBe('none')
    await page.getByTestId('p6-tooltip-btn').click()
    await expect(tooltip).toHaveCount(0)

    // 2. ConfigProvider motion="reduced": teleported overlays receive data-fsus-motion="reduced", collapse to 1ms & transform:none
    await page.goto('/preview6?theme=light&locale=en&motion=reduced')
    await expect(page.getByTestId('preview6-contract')).toBeVisible()
    await page.getByTestId('p6-open-drawer-btn').click()
    await expect(drawerOverlay).toBeVisible()
    const configReduced = await page.evaluate(() => {
      const overlay = document.querySelector<HTMLElement>('.fsus-drawer-overlay')!
      const panel = overlay.querySelector<HTMLElement>('.fsus-drawer')!
      overlay.classList.add('fsus-drawer-overlay-enter-active', 'fsus-drawer-overlay-enter-from')
      const res = {
        motionAttr: overlay.getAttribute('data-fsus-motion'),
        activeDur: getComputedStyle(overlay).transitionDuration,
        panelDur: getComputedStyle(panel).transitionDuration,
        panelTransform: getComputedStyle(panel).transform,
      }
      overlay.classList.remove('fsus-drawer-overlay-enter-active', 'fsus-drawer-overlay-enter-from')
      return res
    })
    expect(configReduced.motionAttr).toBe('reduced')
    expect(parseMs(configReduced.activeDur)).toBe(1)
    expect(parseMs(configReduced.panelDur)).toBe(1)
    expect(configReduced.panelTransform).toBe('none')
    await page.keyboard.press('Escape')
    await expect(drawerOverlay).toHaveCount(0)

    // 3. OS prefers-reduced-motion: reduce collapses BOTH overlay & tabs transitions cleanly
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto('/preview6?theme=light&locale=en')
    await expect(page.getByTestId('preview6-contract')).toBeVisible()
    await page.getByTestId('p6-open-dialog-btn').click()
    await expect(dialogOverlay).toBeVisible()
    const mediaReduced = await page.evaluate(() => {
      const overlay = document.querySelector<HTMLElement>('.fsus-dialog-overlay')!
      const panel = overlay.querySelector<HTMLElement>('.fsus-dialog')!
      overlay.classList.add('fsus-dialog-overlay-enter-active', 'fsus-dialog-overlay-enter-from')
      const res = {
        activeDur: getComputedStyle(overlay).transitionDuration,
        panelDur: getComputedStyle(panel).transitionDuration,
        panelTransform: getComputedStyle(panel).transform,
      }
      overlay.classList.remove('fsus-dialog-overlay-enter-active', 'fsus-dialog-overlay-enter-from')
      const ind = document.querySelector<HTMLElement>('.fsus-tabs__indicator')!
      const indDur = getComputedStyle(ind).transitionDuration
      return { ...res, indDur }
    })
    expect(parseMs(mediaReduced.activeDur)).toBe(1)
    expect(parseMs(mediaReduced.panelDur)).toBe(1)
    expect(mediaReduced.panelTransform).toBe('none')
    expect(parseMs(mediaReduced.indDur)).toBeLessThanOrEqual(1)
    await page.keyboard.press('Escape')
    await expect(dialogOverlay).toBeHidden()

    expect(errors).toEqual([])
  })
})
