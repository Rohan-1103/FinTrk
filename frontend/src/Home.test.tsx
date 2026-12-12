import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { expect, test } from 'vitest'
import { ApplicationRoutes } from './App'

function renderHome() {
  return render(<MemoryRouter><ApplicationRoutes /></MemoryRouter>)
}

test('wake phrase controls appear only in Profile settings', async () => {
  const user=userEvent.setup();renderHome()
  expect(screen.queryByRole('region',{name:'Foreground wake phrase'})).not.toBeInTheDocument()
  expect(screen.queryByText('Planned feature')).not.toBeInTheDocument()
  await user.click(screen.getByRole('link',{name:'Profile'}))
  expect(screen.getByRole('region',{name:'Foreground wake phrase'})).toBeInTheDocument()
  await user.click(screen.getByRole('link',{name:'Transactions'}))
  expect(screen.queryByRole('region',{name:'Foreground wake phrase'})).not.toBeInTheDocument()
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
