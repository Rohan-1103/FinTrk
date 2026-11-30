import { createServer } from 'node:net'
import { rm } from 'node:fs/promises'
import { test, expect } from './helpers.mjs'
import { startServer, temporaryDatabase } from './server.mjs'

test('real SQLite records and guest identity survive production process restart on a hosting-assigned port', async ({ page }) => {
  const probe = createServer()
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise(resolve => probe.close(resolve))
  const directory = await temporaryDatabase()
  let server = await startServer(directory, port)
  const baseURL = `http://127.0.0.1:${port}`
  try {
    await page.goto(`${baseURL}/profile`)
    await page.getByLabel('Display name').fill('Restart verification')
    await page.getByRole('button', { name: 'Save preferences' }).click()
    await expect(page.getByText('Preferences saved.', { exact: true })).toBeVisible()
    await page.getByRole('link', { name: 'Transactions', exact: true }).click()
    await page.getByRole('button', { name: 'Add transaction', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Amount (₹)', { exact: true }).fill('12.34')
    await dialog.getByLabel('Description', { exact: true }).fill('Isolated persistence test')
    await dialog.getByLabel('Category', { exact: true }).selectOption('Other')
    await dialog.getByRole('button', { name: 'Save transaction' }).click()
    await expect(dialog).toBeHidden()
    const before = await (await page.request.get(`${baseURL}/api/transactions`)).json()
    expect(before).toHaveLength(1)
    await server.stop()
    server = await startServer(directory, port)
    await page.reload()
    await expect(page.getByText('Isolated persistence test', { exact: true })).toBeVisible()
    expect(await (await page.request.get(`${baseURL}/api/transactions`)).json()).toEqual(before)
    await page.getByRole('link', { name: 'Profile', exact: true }).click()
    await expect(page.getByLabel('Display name')).toHaveValue('Restart verification')
  } finally {
    await server.stop()
    await rm(directory, { recursive: true, force: true })
  }
})
