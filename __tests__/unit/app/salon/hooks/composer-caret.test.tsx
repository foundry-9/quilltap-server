/** The Salon gives the caret back to the composer through its real handle, and not over somebody typing (#807). */

import { createRef } from 'react'
import { act, renderHook, screen } from '@testing-library/react'
import { renderWithQuery } from '../../../../helpers/renderWithQuery'

jest.mock('@/lib/toast', () => ({ showSuccessToast: jest.fn(), showErrorToast: jest.fn(), showInfoToast: jest.fn() }))
jest.mock('@/hooks/useChatSettingsMutation', () => ({ useChatSettingsMutation: () => ({ save: jest.fn() }) }))

import { useMessageActions } from '@/app/salon/[id]/hooks/useMessageActions'
import { LexicalComposerWrapper } from '@/components/chat/lexical/LexicalComposerWrapper'
import type { ComposerEditorHandle } from '@/components/chat/lexical/types'
import type { Message } from '@/components/chat/types'

const LINE = { id: 'm-1', role: 'USER', content: 'Any news?', createdAt: '2026-12-23T00:00:00Z' } as Message

/** The composer beside another field, and the Resend of the one line above them. */
function salon() {
  const handle = createRef<ComposerEditorHandle>()
  renderWithQuery(
    <>
      <div className="qt-chat-composer">
        <LexicalComposerWrapper ref={handle} input="" onContentChange={jest.fn()} onPersistDraft={jest.fn()} onSubmit={jest.fn()} onImagePaste={jest.fn()} documentEditingMode={false} disabled={false} placeholder="" />
      </div>
      <input aria-label="Caption" />
    </>,
  )
  const { result } = renderHook(() =>
    useMessageActions([LINE], jest.fn(), jest.fn(), jest.fn(), jest.fn(), null, '', new Set(), jest.fn(), jest.fn(), handle, { current: null } as never),
  )
  return { resend: () => act(async () => { await result.current.resendMessage(LINE); jest.advanceTimersByTime(100) }) }
}

describe('Resend', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({}), text: async () => '{}' })) as unknown as typeof fetch
  })
  afterEach(() => jest.useRealTimers())

  it('puts the caret in the composer, where the words are', async () => {
    const { resend } = salon()
    await resend()
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveFocus()
  })

  it('leaves the caret in a field somebody has gone to meanwhile', async () => {
    const { resend } = salon()
    screen.getByRole('textbox', { name: 'Caption' }).focus()
    await resend()
    expect(screen.getByRole('textbox', { name: 'Caption' })).toHaveFocus()
  })
})
