import { fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { expect, test } from 'vitest'
import App, { ApplicationRoutes } from './App'
import {authenticationRequest} from './test/transactionApi'

test('a verified startup session is reused while returning focus still revalidates it', async () => {
  authenticationRequest.mockClear()
  render(<MemoryRouter><ApplicationRoutes /></MemoryRouter>)
  expect(authenticationRequest).not.toHaveBeenCalled()
  fireEvent.focus(window)
  await waitFor(() => expect(authenticationRequest).toHaveBeenCalledTimes(1))
})

test('renders the application name, tagline, and description', () => {
  render(<App />)

  expect(screen.getByText('FinTrk', { exact: true })).toBeInTheDocument()
  expect(screen.getByRole('heading', { level: 1, name: 'Your money. Your voice.' })).toBeInTheDocument()
  expect(
    screen.getByText('A voice-first personal finance assistant built for India.'),
  ).toBeInTheDocument()
})

test('navigation has five positions in the requested order and Home is active', () => {
  render(<MemoryRouter><ApplicationRoutes /></MemoryRouter>)

  const navigation = screen.getByRole('navigation', { name: 'Main navigation' })
  const controls = Array.from(navigation.querySelectorAll('a, button'))
  expect(controls).toHaveLength(5)
  expect(controls.map(control => control.getAttribute('aria-label') ?? control.textContent)).toEqual([
    'Home', 'Transactions', 'Microphone: open assistant', 'Goals', 'Profile',
  ])
  expect(within(navigation).getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page')
  expect(within(navigation).getByRole('button')).toHaveAttribute('aria-haspopup', 'dialog')
})

test.each([
  ['/profile', 'Profile'],
])('direct route %s renders Profile and its active state', (path, label) => {
  render(<MemoryRouter initialEntries={[path]}><ApplicationRoutes /></MemoryRouter>)

  expect(screen.getByRole('heading', { name: 'Profile' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: label })).toHaveAttribute('aria-current', 'page')
  expect(screen.getByRole('link', { name: 'Home' })).not.toHaveAttribute('aria-current')
  expect(screen.queryByRole('heading', { name: 'Your money. Your voice.' })).not.toBeInTheDocument()
})

test('links navigate between all sections and update active styling', async () => {
  const user = userEvent.setup()
  render(<MemoryRouter><ApplicationRoutes /></MemoryRouter>)

  for (const label of ['Transactions', 'Goals', 'Profile', 'Home']) {
    await user.click(screen.getByRole('link', { name: label }))
    const active = screen.getByRole('link', { name: label })
    expect(active).toHaveAttribute('aria-current', 'page')
    expect(active).toHaveClass('bg-secondary', 'text-primary')
    for (const link of screen.getAllByRole('link').filter(link => link !== active)) {
      expect(link).not.toHaveAttribute('aria-current')
      expect(link).not.toHaveClass('bg-secondary')
    }
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      label === 'Home' ? 'Your money. Your voice.' : label,
    )
  }
})

test('the microphone opens and closes the assistant from every route', async () => {
  const user = userEvent.setup()
  render(<MemoryRouter><ApplicationRoutes /></MemoryRouter>)

  for (const label of ['Home', 'Transactions', 'Goals', 'Profile']) {
    await user.click(screen.getByRole('link', { name: label }))
    const microphone = screen.getByRole('button', { name: 'Microphone: open assistant' })
    await user.click(microphone)
    const dialog = screen.getByRole('dialog', { name: 'FinTrk assistant' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(dialog).toHaveAccessibleDescription(/audio is sent to Groq for transcription/)
    await user.click(within(dialog).getByRole('button', { name: 'Close assistant' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(microphone).toHaveFocus()
    expect(screen.getByRole('link', { name: label })).toHaveAttribute('aria-current', 'page')
  }
})

test('keyboard navigation activates links and keeps focus in the dialog until Escape', async () => {
  const user = userEvent.setup()
  render(<MemoryRouter><ApplicationRoutes /></MemoryRouter>)

  screen.getByRole('link', { name: 'Home' }).focus()
  await user.tab()
  expect(screen.getByRole('link', { name: 'Transactions' })).toHaveFocus()
  await user.keyboard('{Enter}')
  expect(screen.getByRole('link', { name: 'Transactions' })).toHaveAttribute('aria-current', 'page')
  await user.tab()
  const microphone = screen.getByRole('button', { name: 'Microphone: open assistant' })
  expect(microphone).toHaveFocus()
  await user.keyboard(' ')
  const close = screen.getByRole('button', { name: 'Close assistant' })
  expect(close).toHaveFocus()
  expect(screen.getByRole('navigation').closest('[inert]')).toBeInTheDocument()
  expect(document.body.style.overflow).toBe('hidden')
  await user.tab()
  expect(screen.getByRole('button', { name: 'New Conversation' })).toHaveFocus()
  await user.tab({ shift: true })
  expect(close).toHaveFocus()
  await user.tab({ shift: true })
  expect(screen.getByLabelText('Text command')).toHaveFocus()
  await user.tab()
  expect(close).toHaveFocus()
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(microphone).toHaveFocus()
  expect(screen.getByRole('navigation').closest('[inert]')).not.toBeInTheDocument()
  expect(document.body.style.overflow).toBe('')
  await user.tab()
  expect(screen.getByRole('link', { name: 'Goals' })).toHaveFocus()
  await user.tab()
  expect(screen.getByRole('link', { name: 'Profile' })).toHaveFocus()
})
