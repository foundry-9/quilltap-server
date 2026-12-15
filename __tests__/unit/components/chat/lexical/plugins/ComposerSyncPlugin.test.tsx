/**
 * The composer's draft bridge keeps what was typed when the composer is taken
 * away mid-sentence.
 *
 * The draft is saved on an 800 ms debounce. When the composer unmounts — the
 * operator's last seat released, so the Salon swaps it for the seatless notice
 * (#671) — a pending save is flushed, not dropped: the saved draft is what the
 * composer is seeded from when it comes back.
 */
import React from 'react'
import { act } from '@testing-library/react'

import { ComposerSyncPlugin } from '@/components/chat/lexical/plugins/ComposerSyncPlugin'
import { renderPluginEditor, seedParagraph } from '../../../../../helpers/lexicalPluginHarness'

describe('ComposerSyncPlugin draft persistence', () => {
  it('flushes a pending draft when the composer unmounts', () => {
    const onPersistDraft = jest.fn()
    const harness = renderPluginEditor(
      <ComposerSyncPlugin value="" onContentChange={() => {}} onPersistDraft={onPersistDraft} />,
    )

    act(() => {
      seedParagraph(harness.editor, 'A line typed just before the seat was released')
    })
    // Inside the debounce window: nothing saved yet.
    expect(onPersistDraft).not.toHaveBeenCalled()

    act(() => {
      harness.unmount()
    })

    expect(onPersistDraft).toHaveBeenCalledTimes(1)
    expect(onPersistDraft).toHaveBeenCalledWith('A line typed just before the seat was released')
  })
})
