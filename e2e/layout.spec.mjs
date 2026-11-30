import AxeBuilder from '@axe-core/playwright'
import { randomUUID } from 'node:crypto'
import { test, expect, addTransaction, checkLayout } from './helpers.mjs'

test('responsive light/dark pages and dialogs have accessible controls, contrast and keyboard focus', async ({ page }, testInfo) => {
  test.setTimeout(120_000)
  await addTransaction(page, { description: 'Layout review tea' })
  const goalId = randomUUID()
  const goal = { id: goalId, name: 'Visual review savings', type: 'savings', period: 'custom', targetPaise: 100000, startDate: '2000-01-01', endDate: '2099-12-31', category: null }
  expect((await page.request.post('/api/goals', { data: goal })).ok()).toBeTruthy()
  expect((await page.request.post(`/api/goals/${goalId}/contributions`, { data: { id: randomUUID(), goalId, amountPaise: 25000, date: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()) } })).ok()).toBeTruthy()
  expect((await page.request.post('/api/goals', { data: { ...goal, id: randomUUID(), name: 'Visual food limit', type: 'spending', category: 'Food & Drink', targetPaise: 10000 } })).ok()).toBeTruthy()
  for (const [name, path] of [['home', '/'], ['transactions', '/transactions'], ['goals', '/goals'], ['profile', '/profile']]) {
    await page.goto(path)
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible()
    // Wait for actual API-backed content before auditing or capturing evidence.
    await expect(page.getByText(/Loading (dashboard transactions|transactions|goals|profile)…/)).toHaveCount(0)
    await checkLayout(page)
    const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()
    expect(results.violations, `${name}: ${JSON.stringify(results.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) })))}`).toEqual([])
    await page.screenshot({ path: testInfo.outputPath(`${name}-light.png`), fullPage: true })
  }
  await page.getByRole('combobox', { name: 'Appearance', exact: true }).selectOption('dark')
  await page.getByRole('button', { name: 'Save preferences' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  for (const [name, path] of [['home', '/'], ['transactions', '/transactions'], ['goals', '/goals'], ['profile', '/profile']]) {
    await page.goto(path)
    await expect(page.getByText(/Loading (dashboard transactions|transactions|goals|profile)…/)).toHaveCount(0)
    await checkLayout(page)
    expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations, `${name} dark accessibility`).toEqual([])
    // axe treats charts as images, so verify the actual SVG label contrast too.
    const chartLabelContrasts = await page.locator('.recharts-cartesian-axis-tick-value').evaluateAll(elements => {
      const luminance = color => {
        const channels = color.match(/[\d.]+/g).slice(0, 3).map(Number).map(value => {
          const channel = value / 255
          return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
        })
        return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
      }
      return elements.map(element => {
        const foreground = luminance(getComputedStyle(element).fill)
        const background = luminance(getComputedStyle(element.closest('section')).backgroundColor)
        return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05)
      })
    })
    expect(chartLabelContrasts.every(contrast => contrast >= 4.5), `${name} dark chart labels meet 4.5:1`).toBeTruthy()
    await page.screenshot({ path: testInfo.outputPath(`${name}-dark.png`), fullPage: true })
  }
  await page.getByRole('link', { name: 'Transactions', exact: true }).click()
  const trigger = page.getByRole('button', { name: 'Add transaction', exact: true })
  await trigger.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('button', { name: 'Close add transaction' })).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(dialog.getByRole('button', { name: 'Save transaction' })).toBeFocused()
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBeTruthy()
  await page.screenshot({ path: testInfo.outputPath('transaction-dialog-dark.png'), fullPage: true })
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(trigger).toBeFocused()
  await page.getByRole('link', { name: 'Goals', exact: true }).click()
  await page.getByRole('button', { name: 'Create goal', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Create goal', exact: true })).toBeVisible()
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  await page.keyboard.press('Escape')
})
