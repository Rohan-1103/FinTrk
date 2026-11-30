import { test as base, expect } from '@playwright/test'

export { expect }
export const test = base.extend({
  page: async ({ page }, use) => {
    const crashes = []
    page.on('pageerror', error => crashes.push(error.message))
    await use(page)
    expect(crashes, 'No unhandled browser exceptions').toEqual([])
  },
})

export async function addTransaction(page, { description = 'Regression tea', amount = '40', type = 'Expense', category = 'Food & Drink' } = {}) {
  await page.goto('/transactions')
  await page.getByRole('button', { name: 'Add transaction', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Add transaction', exact: true })
  await dialog.getByRole('radio', { name: type, exact: true }).check()
  await dialog.getByLabel('Amount (₹)', { exact: true }).fill(amount)
  await dialog.getByLabel('Description', { exact: true }).fill(description)
  await dialog.getByLabel('Category', { exact: true }).selectOption(category)
  await dialog.getByRole('button', { name: 'Save transaction', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByText(description, { exact: true })).toBeVisible()
}

export async function openTextAssistant(page, command) {
  await page.getByRole('button', { name: 'Microphone: open assistant', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'FinTrk assistant' })
  await dialog.getByLabel('Text command', { exact: true }).fill(command)
  await dialog.getByRole('button', { name: 'Interpret command', exact: true }).click()
  return dialog
}

export async function transactions(page) {
  const response = await page.request.get('/api/transactions')
  expect(response.ok()).toBeTruthy()
  return response.json()
}

export async function checkLayout(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'No horizontal page overflow').toBeTruthy()
  await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }))
  const content = await page.locator('main').boundingBox()
  const navigation = await page.getByRole('navigation', { name: 'Main navigation' }).boundingBox()
  expect(content.y + content.height, 'Bottom navigation leaves room for the final content').toBeLessThanOrEqual(navigation.y + 1)
}
