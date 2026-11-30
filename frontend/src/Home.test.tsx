import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { expect, test } from 'vitest'
import { ApplicationRoutes } from './App'

function renderHome() {
  return render(<MemoryRouter><ApplicationRoutes /></MemoryRouter>)
}

test('distinguishes the planned Android wake word from the current web prototype', () => {
  renderHome()

  expect(screen.getByText('Web prototype')).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: '“Hey FinTrack”' })).toBeInTheDocument()
  expect(screen.getByText('Planned feature')).toBeInTheDocument()
  expect(screen.getByText(/A future native Android app would listen/)).toBeInTheDocument()
  expect(screen.getByText(/Background wake-word detection is not available in this web prototype/)).toBeInTheDocument()
})

test('shows daily expense commands as illustrative examples', () => {
  renderHome()

  expect(screen.getByRole('list').children).toHaveLength(3)
  expect(screen.getByText('“Spent 80 rupees on chai and snacks.”')).toBeInTheDocument()
  expect(screen.getByText('“Paid 150 rupees for an auto ride.”')).toBeInTheDocument()
  expect(screen.getByText('“Spent 650 rupees on groceries.”')).toBeInTheDocument()
  expect(screen.getByText('Illustrative examples only. No expenses are being recorded.')).toBeInTheDocument()
})

test('the Home voice CTA opens the shared assistant dialog and restores focus on close', async () => {
  const user = userEvent.setup()
  renderHome()

  const cta = screen.getByRole('button', { name: 'Try speaking' })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  await user.click(cta)
  const dialog = screen.getByRole('dialog', { name: 'FinTrk assistant' })
  expect(dialog).toHaveTextContent(
    'Transactions are saved only after you explicitly confirm.',
  )
  await user.click(within(dialog).getByRole('button', { name: 'Close assistant' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(cta).toHaveFocus()
})
