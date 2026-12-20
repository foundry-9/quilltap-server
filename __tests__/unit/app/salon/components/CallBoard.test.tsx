/**
 * The Call Board (#780): the column of Staff announcements beside a wide
 * chat. Its cell caps a tall stack, keeps one entry open at a time, carries
 * the ids reveal and delete-next-focus look for, folds to a count, and offers
 * a wide dialog for a document change or a diff.
 */

import React, { useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'

import {
  CallBoardCell,
  CallBoardHeader,
  capStack,
  offersWideView,
  stackImportance,
  type CallBoardCellState,
} from '@/app/salon/[id]/components/CallBoard'
import type { NoticeEntry } from '@/app/salon/[id]/announcement-render-items'
import type { Message } from '@/components/chat/types'

// react-markdown and remark-gfm are ESM-only; the mention cards render through them.
jest.mock('react-markdown', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => {} }))
jest.mock('@/hooks/useChatMentions', () => ({ useChatMentions: () => [] }))
jest.mock('@/app/salon/[id]/components/CallBoardDialog', () => ({
  CallBoardDialog: ({ isOpen, title, children }: { isOpen: boolean; title: React.ReactNode; children: React.ReactNode }) =>
    isOpen ? <div role="dialog" aria-label={String(title)}>{children}</div> : null,
}))

function notice(n: number, extra: Partial<Message> = {}): NoticeEntry {
  return {
    message: {
      id: `n${n}`,
      role: 'ASSISTANT',
      content: `Notice ${n}`,
      createdAt: '2026-12-19T12:00:00.000Z',
      systemSender: 'host',
      systemKind: 'add',
      ...extra,
    } as Message,
    messageIndex: n,
  }
}

const body = (entry: NoticeEntry) => <p>Body of {entry.message.id}</p>

/** The cell with its own Call Board state, as SalonView keeps it. */
function Harness({ notices, collapsed = false, onShow = jest.fn() }: { notices: NoticeEntry[]; collapsed?: boolean; onShow?: jest.Mock }) {
  const [openNoticeId, setOpen] = useState<string | null>(null)
  const [uncapped, setUncapped] = useState<ReadonlySet<string>>(new Set())
  const board: CallBoardCellState = {
    collapsed,
    openNoticeId,
    uncapped,
    toggleNotice: (id) => setOpen(prev => (prev === id ? null : id)),
    toggleUncapped: (anchorId) => setUncapped(prev => {
      const next = new Set(prev)
      if (next.has(anchorId)) next.delete(anchorId)
      else next.add(anchorId)
      return next
    }),
    showBoardAt: onShow,
  }
  return <CallBoardCell anchorId="m1" anchorName="Miss Fennimore" notices={notices} board={board} renderBody={body} />
}

describe('capStack', () => {
  it('shows five or fewer in full and caps a longer stack at four', () => {
    expect(capStack([1, 2, 3, 4, 5], false)).toEqual({ shown: [1, 2, 3, 4, 5], hidden: 0 })
    expect(capStack([1, 2, 3, 4, 5, 6], false)).toEqual({ shown: [1, 2, 3, 4], hidden: 2 })
    expect(capStack([1, 2, 3, 4, 5, 6], true).hidden).toBe(0)
  })
})

describe('CallBoardCell', () => {
  it('draws an empty cell when there are no notices', () => {
    const { container } = render(<Harness notices={[]} />)
    expect(container.querySelector('.qt-call-board-cell')?.childElementCount).toBe(0)
  })

  it('labels the stack by the message it precedes and caps it with "and N more"', () => {
    render(<Harness notices={[1, 2, 3, 4, 5, 6, 7].map(n => notice(n))} />)
    expect(screen.getByRole('group', { name: 'Announcements before Miss Fennimore’s message' })).toBeTruthy()
    expect(document.querySelectorAll('.qt-call-board-entry')).toHaveLength(4)
    fireEvent.click(screen.getByRole('button', { name: 'and 3 more' }))
    expect(document.querySelectorAll('.qt-call-board-entry')).toHaveLength(7)
    fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }))
    expect(document.querySelectorAll('.qt-call-board-entry')).toHaveLength(4)
  })

  it('keeps one entry open at a time, with aria-expanded, aria-controls and the message id', () => {
    render(<Harness notices={[notice(1), notice(2)]} />)
    const first = document.getElementById('message-n1')!
    const second = document.getElementById('message-n2')!
    expect(first.getAttribute('data-message-id')).toBe('n1')
    expect(first.getAttribute('data-staff')).toBe('host')
    expect(first.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(first)
    expect(first.getAttribute('aria-expanded')).toBe('true')
    const region = document.getElementById(first.getAttribute('aria-controls')!)!
    expect(region.getAttribute('role')).toBe('region')
    expect(region.textContent).toContain('Body of n1')

    fireEvent.click(second)
    expect(first.getAttribute('aria-expanded')).toBe('false')
    expect(second.getAttribute('aria-expanded')).toBe('true')
    expect(screen.queryByText('Body of n1')).toBeNull()

    fireEvent.click(second)
    expect(screen.queryByText('Body of n2')).toBeNull()
  })

  it('folded, shows one count pip that displays the board', () => {
    const onShow = jest.fn()
    render(<Harness collapsed onShow={onShow} notices={[notice(1), notice(2), notice(3)]} />)
    const pip = screen.getByRole('button', { name: '3 announcements before Miss Fennimore’s message. Show the Call Board.' })
    expect(pip.textContent).toBe('3')
    expect(document.querySelector('.qt-call-board-entry')).toBeNull()
    fireEvent.click(pip)
    expect(onShow).toHaveBeenCalledWith(pip)
  })

  it('offers "Open larger" on a document change and opens the same body in a dialog', () => {
    render(<Harness notices={[notice(1, { systemSender: 'librarian', systemKind: 'edited-by-character', content: 'Edited.\n```diff\n-a\n+b\n```' })]} />)
    fireEvent.click(document.getElementById('message-n1')!)
    fireEvent.click(screen.getByRole('button', { name: 'Open larger' }))
    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).toContain('Body of n1')
  })
})

describe('offersWideView', () => {
  it('is true for Librarian changes and diffs, not for openings or terminals', () => {
    expect(offersWideView({ systemSender: 'librarian', systemKind: 'edited-by-user', content: '' })).toBe(true)
    expect(offersWideView({ systemSender: 'librarian', systemKind: 'saved', content: '' })).toBe(true)
    expect(offersWideView({ systemSender: 'librarian', systemKind: 'opened-by-user', content: 'Opened.' })).toBe(false)
    expect(offersWideView({ systemSender: 'host', systemKind: 'add', content: 'x\n```diff\n+y\n```' })).toBe(true)
    expect(offersWideView({ systemSender: 'ariel', systemKind: 'session-opened', content: '```diff\n```' })).toBe(false)
  })
})

describe('stackImportance', () => {
  it('counts a Pascal outcome as high', () => {
    const roll = { systemSender: 'pascal', systemKind: 'custom-tool-result', pascalMeta: { state: 'success' } } as unknown as Message
    expect(stackImportance([roll])).toBe('high')
  })
})

describe('CallBoardHeader', () => {
  it('names its button by what it does', () => {
    const onToggle = jest.fn()
    const { rerender } = render(<CallBoardHeader collapsed={false} onToggle={onToggle} />)
    expect(screen.getByRole('heading', { name: 'The Call Board' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Fold the Call Board away' }))
    expect(onToggle).toHaveBeenCalled()
    rerender(<CallBoardHeader collapsed onToggle={onToggle} />)
    expect(screen.queryByRole('heading')).toBeNull()
    expect(screen.getByRole('button', { name: 'Show the Call Board' })).toBeTruthy()
  })
})
