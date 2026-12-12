import { test, expect, transactions, openTextAssistant } from './helpers.mjs'
import AxeBuilder from '@axe-core/playwright'

test('fake browser microphone → mocked transcription/interpretation → editable review → real SQLite save', async ({ page }) => {
  await page.addInitScript(() => {
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    window.recordingTracks = []
    navigator.mediaDevices.getUserMedia = async constraints => {
      const stream = await original(constraints)
      window.recordingTracks.push(...stream.getTracks())
      return stream
    }
  })
  const text = 'Received 5000 as salary and spent 40 on chai and paid 20 for metro'
  let uploaded = false
  await page.route('**/api/voice/transcribe', async route => {
    expect(route.request().headers()['content-type']).toContain('multipart/form-data')
    expect(route.request().postDataBuffer().byteLength).toBeGreaterThan(500)
    uploaded = true
    await route.fulfill({ json: { text } })
  })
  await page.route('**/api/assistant/interpret', async route => {
    expect(route.request().postDataJSON()).toMatchObject({ text, source: 'voice' })
    const common = { paymentMethod: 'Unspecified', dateTime: new Date().toISOString(), source: 'voice' }
    await route.fulfill({ json: {
      mode: 'groq', status: 'proposals', notice: 'Mocked provider response for automated regression only.',
      proposals: [
        { ...common, type: 'income', amountPaise: 500000, description: 'Salary', category: 'Salary' },
        { ...common, type: 'expense', amountPaise: 4000, description: 'Chai', category: 'Food & Drink' },
        { ...common, type: 'expense', amountPaise: 2000, description: 'Metro', category: 'Transport' },
      ],
    } })
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'Try speaking', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'FinTrk assistant' })
  await expect(dialog.getByText('Listening · Recording', { exact: true })).toBeVisible()
  await expect(dialog.getByLabel('Recording duration', { exact: true })).toContainText('00:01')
  await dialog.getByRole('button', { name: 'Stop recording', exact: true }).click()
  await expect(dialog.getByRole('region', { name: 'Transaction proposals' })).toBeVisible()
  expect(uploaded).toBeTruthy()
  await expect(dialog.getByLabel('Transcription', { exact: true })).toHaveValue(text)
  await expect(dialog.getByLabel('Recorded audio playback')).toBeVisible()
  expect(await page.evaluate(() => window.recordingTracks.every(track => track.readyState === 'ended'))).toBeTruthy()
  expect(await transactions(page)).toEqual([])
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  await dialog.getByRole('button', { name: 'Remove proposal 3', exact: true }).click()
  const expense = dialog.getByRole('group', { name: 'Transaction 2', exact: true })
  await expense.getByLabel('Amount (₹)', { exact: true }).fill('45')
  await expense.getByLabel('Description', { exact: true }).fill('Reviewed voice chai')
  await expense.getByRole('combobox', { name: 'Payment method', exact: true }).selectOption('UPI')
  await dialog.getByRole('button', { name: 'Confirm and save all', exact: true }).click()
  await expect(page.getByText('Saved 2 transactions successfully.', { exact: false })).toBeVisible()
  expect(await transactions(page)).toMatchObject([
    { source: 'voice', amountPaise: 500000, type: 'income' },
    { source: 'voice', amountPaise: 4500, description: 'Reviewed voice chai', paymentMethod: 'UPI' },
  ])
  await expect(dialog).toBeHidden()

 await expect(dialog).toBeHidden()
  await expect(page.getByRole('region', { name: 'Financial overview', exact: true })).toContainText('₹4,955.00')
  await page.getByRole('button', { name: 'Microphone: open assistant' }).click()
  await expect(dialog.getByText('Listening · Recording', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  expect(await transactions(page)).toHaveLength(2)
  expect(await page.evaluate(() => window.recordingTracks.every(track => track.readyState === 'ended'))).toBeTruthy()
})

test('missing voice credentials explain the limitation and preserve text and manual entry', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Microphone: open assistant' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Listening · Recording', { exact: true })).toBeVisible()
  await expect(dialog.getByLabel('Recording duration')).toContainText('00:01')
  await dialog.getByRole('button', { name: 'Stop recording', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('type your command instead')
  await dialog.getByLabel('Text command', { exact: true }).fill('spent 40 on tea')
  await dialog.getByRole('button', { name: 'Interpret command', exact: true }).click()
  await expect(dialog.getByRole('region', { name: 'Transaction proposals' })).toContainText('Limited deterministic parser')
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  expect(await transactions(page)).toEqual([])
})

test('one thousand voice clarification uses real interpretation and remains unsaved until confirmation',async({page})=>{
 // Only transcription is stubbed: interpretation, context and SQLite writes are real.
 await page.route('**/api/voice/transcribe',route=>route.fulfill({json:{text:'One thousand'}}))
 await page.goto('/')
 const dialog=await openTextAssistant(page,'Today I spent on food.')
 await expect(dialog.getByRole('region',{name:'Clarification needed',exact:true})).toBeVisible()
 await dialog.getByRole('button',{name:'Answer by voice',exact:true}).click()
 await expect(dialog.getByText('Listening · Recording',{exact:true})).toBeVisible()
 await expect(dialog.getByLabel('Recording duration',{exact:true})).toContainText('00:01')
 await dialog.getByRole('button',{name:'Stop recording',exact:true}).click()
 await expect(dialog.getByRole('region',{name:'Transaction proposals',exact:true})).toBeVisible()
 await expect(dialog.getByLabel('Amount (₹)',{exact:true})).toHaveValue('1000.00')
 expect(await transactions(page)).toEqual([])
 await dialog.getByRole('button',{name:'Confirm and save all',exact:true}).click()
 await expect(page.getByText('Saved 1 transaction successfully.',{exact:false})).toBeVisible()
 expect(await transactions(page)).toMatchObject([{amountPaise:100000,description:'food',source:'voice'}])
})
