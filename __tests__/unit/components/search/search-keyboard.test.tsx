/**
 * Search by keyboard (#517): the search bar's input and the search dialog's
 * input are comboboxes over a listbox of results. Down and Up move the active
 * row (wrapping), Enter opens it, and Enter with no active row opens the first
 * shown result — or searches, when no results for the term are shown yet.
 */
import React from 'react'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { SearchBar } from '@/components/search/search-bar'
import { SearchDialog } from '@/components/search/search-dialog'

const mockNavigate = jest.fn()

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockNavigate }),
  usePathname: () => '/workspace',
}))

jest.mock('next/link', () => {
  return function MockLink({
    children,
    href,
    onClick,
    ...rest
  }: {
    children: React.ReactNode
    href: string
  } & React.AnchorHTMLAttributes<HTMLAnchorElement>) {
    return (
      <a
        href={href}
        {...rest}
        onClick={(e) => {
          onClick?.(e)
          e.preventDefault()
          mockNavigate(href)
        }}
      >
        {children}
      </a>
    )
  }
})

const mockFetch = global.fetch as jest.Mock

function chat(id: string, title: string) {
  return {
    id, type: 'chats', name: title, matchedField: 'title', matchedValue: title, snippet: title,
    url: `/salon/${id}`, matchPriority: 1, createdAt: '', updatedAt: '', characterNames: [], messageCount: 3,
  }
}

function memory(id: string, summary: string) {
  return {
    id, type: 'memories', name: summary, matchedField: 'summary', matchedValue: summary, snippet: summary,
    url: `/aurora/char-1?tab=memories`, matchPriority: 2, createdAt: '', updatedAt: '',
    characterId: 'char-1', characterName: 'Ada', importance: 0.5, source: 'AUTO',
  }
}

const RESPONSE = {
  query: 'lighthouse',
  groups: [
    { type: 'chats', total: 1, hasMore: false, results: [chat('chat-1', 'Lighthouse')] },
    {
      type: 'memories', total: 9, hasMore: true,
      results: [memory('mem-1', 'The lighthouse at dusk'), memory('mem-2', 'A lighthouse keeper')],
    },
  ],
  totalCount: 10,
  countsByType: { chats: 1, memories: 9 },
}

beforeEach(() => {
  mockNavigate.mockReset()
  mockFetch.mockReset()
  mockFetch.mockImplementation(async () => ({ ok: true, status: 200, json: async () => RESPONSE }))
})

async function typeInBar(term: string) {
  renderWithQuery(<SearchBar />)
  const input = screen.getByRole('combobox', { name: 'Search' })
  fireEvent.focus(input)
  fireEvent.change(input, { target: { value: term } })
  const listbox = await screen.findByRole('listbox', {}, { timeout: 4000 })
  await waitFor(() => expect(within(listbox).getAllByRole('option').length).toBeGreaterThan(0), { timeout: 4000 })
  return { input, listbox }
}

describe('the search bar', () => {
  it('ArrowDown then Enter opens the first result', async () => {
    const { input } = await typeInBar('lighthouse')

    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(mockNavigate).toHaveBeenCalledWith('/salon/chat-1')
  })

  it('names the active option in aria-activedescendant and marks it selected', async () => {
    const { input, listbox } = await typeInBar('lighthouse')
    expect(input.getAttribute('aria-activedescendant') ?? '').toBe('')

    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'ArrowDown' })

    const active = input.getAttribute('aria-activedescendant')
    expect(active).toBeTruthy()
    const option = document.getElementById(active as string)
    expect(option).not.toBeNull()
    expect(within(listbox).getAllByRole('option')[1]).toBe(option)
    expect(option?.getAttribute('aria-selected')).toBe('true')
    expect(option?.textContent).toContain('The lighthouse at dusk')
  })

  it('ArrowUp from no active row wraps to the last option', async () => {
    const { input, listbox } = await typeInBar('lighthouse')
    const options = within(listbox).getAllByRole('option')

    fireEvent.keyDown(input, { key: 'ArrowUp' })

    expect(input.getAttribute('aria-activedescendant')).toBe(options[options.length - 1].id)
  })

  it('ArrowDown past the last option wraps to the first', async () => {
    const { input, listbox } = await typeInBar('lighthouse')
    const options = within(listbox).getAllByRole('option')

    for (let i = 0; i <= options.length; i++) fireEvent.keyDown(input, { key: 'ArrowDown' })

    expect(input.getAttribute('aria-activedescendant')).toBe(options[0].id)
  })

  it('Enter with no active row opens the first shown result', async () => {
    const { input } = await typeInBar('lighthouse')

    fireEvent.keyDown(input, { key: 'Enter' })

    expect(mockNavigate).toHaveBeenCalledWith('/salon/chat-1')
  })

  it('groups the listbox by type, labelled by its heading, with a Show all row', async () => {
    const { listbox } = await typeInBar('lighthouse')

    const groups = within(listbox).getAllByRole('group')
    expect(groups.map((g) => g.getAttribute('aria-label') ?? document.getElementById(g.getAttribute('aria-labelledby') ?? '')?.textContent))
      .toEqual([expect.stringContaining('Chats'), expect.stringContaining('Memories')])
    expect(within(groups[1]).getByRole('option', { name: /show all 9 memories/i })).toBeTruthy()
  })
})

describe('the search dialog', () => {
  it('ArrowDown then Enter opens the first result', async () => {
    const onClose = jest.fn()
    renderWithQuery(<SearchDialog isOpen onClose={onClose} initialQuery="lighthouse" />)
    const input = screen.getByRole('combobox', { name: 'Search' })
    const listbox = await screen.findByRole('listbox', {}, { timeout: 4000 })
    await waitFor(() => expect(within(listbox).getAllByRole('option').length).toBeGreaterThan(0), { timeout: 4000 })

    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(mockNavigate).toHaveBeenCalledWith('/salon/chat-1')
    expect(onClose).toHaveBeenCalled()
  })

  it('Enter searches now when no results for the term are shown', async () => {
    renderWithQuery(<SearchDialog isOpen onClose={jest.fn()} />)
    const input = screen.getByRole('combobox', { name: 'Search' })

    fireEvent.change(input, { target: { value: 'lighthouse' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => expect(mockFetch).toHaveBeenCalled(), { timeout: 4000 })
    expect(mockNavigate).not.toHaveBeenCalled()
  })

  it('a Show all row, opened by keyboard, pages that one type 20 at a time', async () => {
    renderWithQuery(<SearchDialog isOpen onClose={jest.fn()} initialQuery="lighthouse" />)
    const input = screen.getByRole('combobox', { name: 'Search' })
    const listbox = await screen.findByRole('listbox', {}, { timeout: 4000 })
    const showAll = await within(listbox).findByRole('option', { name: /show all 9 memories/i }, { timeout: 4000 })
    expect(String(mockFetch.mock.calls[0][0])).toContain('perType=5')
    expect(String(mockFetch.mock.calls[0][0])).not.toContain('offset')

    fireEvent.keyDown(input, { key: 'End' })
    expect(input.getAttribute('aria-activedescendant')).toBe(showAll.id)
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => {
      const urls = mockFetch.mock.calls.map((call) => String(call[0]))
      expect(urls.some((u) => u.includes('types=memories&perType=20&offset=0'))).toBe(true)
    }, { timeout: 4000 })
    expect(screen.getByRole('button', { name: /memories/i }).getAttribute('aria-pressed')).toBe('true')
  })
})
