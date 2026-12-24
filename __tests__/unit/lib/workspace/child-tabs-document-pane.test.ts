/**
 * `documentPaneFor` (`lib/workspace/child-tabs`); `createInitialState`,
 * `workspaceReducer` (`lib/workspace/workspace-reducer`).
 */

import { documentPaneFor } from '@/lib/workspace/child-tabs'
import { createInitialState, workspaceReducer } from '@/lib/workspace/workspace-reducer'

describe('documentPaneFor', () => {
  it('is the pane opposite the chat tab, and right when the chat tab is in no pane', () => {
    let s = createInitialState('home')
    expect(documentPaneFor(s, 'home')).toBe('right')
    expect(documentPaneFor(s, 'missing')).toBe('right')
    s = workspaceReducer(s, { type: 'OPEN_TAB', id: 'chat', kind: 'salon', payload: { chatId: 'c1' }, pane: 'right' })
    expect(documentPaneFor(s, 'chat')).toBe('left')
  })
})
