/**
 * @jest-environment node
 *
 * A restored layout takes static tab titles from the label table
 * (docs/developer/features/complete/refactor-4-17-dialogs-feedback-wording.md §5.5,
 * Phase 5). A saved title for a tab whose view does not name it is a cache of
 * the table; a tab whose view names it (a chat, a character, a document, a
 * terminal, a standalone document, a Workbench tool) keeps its saved title,
 * the only one it has until the view mounts.
 */

import { hydrateWorkspaceState, serializeWorkspaceState } from '@/lib/workspace/workspace-persistence'
import type { WorkspaceState, WorkspaceTab } from '@/lib/workspace/types'

function layout(tabs: WorkspaceTab[]): string {
  const state: WorkspaceState = {
    tabs: Object.fromEntries(tabs.map((t) => [t.id, t])),
    panes: { left: { order: tabs.map((t) => t.id), activeTabId: tabs[0]?.id ?? null }, right: null },
    focusedPane: 'left',
    splitRatio: 0.5,
  }
  return serializeWorkspaceState(state)
}

function restoredTitles(tabs: WorkspaceTab[]): Record<string, string> {
  const state = hydrateWorkspaceState(layout(tabs), {}, 'home-fallback')
  return Object.fromEntries(Object.values(state.tabs).map((t) => [t.id, t.title]))
}

describe('restoring a saved layout', () => {
  it('retitles static tabs from the label table', () => {
    expect(
      restoredTitles([
        { id: 'settings', kind: 'settings', title: 'The Foundry', icon: 'settings' },
        { id: 'inventory', kind: 'inventory', title: 'The Inventory', icon: 'inventory' },
        { id: 'atlas', kind: 'atlas', title: 'The Atlas', icon: 'atlas' },
        { id: 'brahma', kind: 'brahma', title: 'Brahma Console', icon: 'brahma-console' },
        { id: 'atelier', kind: 'theme-editor', title: "Calliope's Atelier", icon: 'themes' },
        {
          id: 'settings-link',
          kind: 'settings',
          payload: { group: 'connections' },
          title: 'The Foundry · Connections',
          icon: 'settings',
        },
      ]),
    ).toEqual({
      settings: 'Settings · The Foundry',
      inventory: 'Inventory',
      atlas: 'Atlas',
      brahma: 'Console · Brahma',
      atelier: "Theme Editor · Calliope's Atelier",
      'settings-link': 'Settings · Connections',
    })
  })

  it('refreshes a static tab’s icon from the table too', () => {
    const state = hydrateWorkspaceState(
      layout([{ id: 'atlas', kind: 'atlas', title: 'The Atlas', icon: 'map' }]),
      {},
      'home-fallback',
    )
    expect(state.tabs.atlas.icon).toBe('atlas')
  })

  it('keeps the saved titles of tabs their views name', () => {
    const tabs: WorkspaceTab[] = [
      { id: 'chat', kind: 'salon', payload: { chatId: 'c1' }, title: 'Tea at the Observatory', icon: 'chat' },
      { id: 'char', kind: 'character', payload: { characterId: 'k1' }, title: 'Mirabel Quince', icon: 'characters' },
      {
        id: 'doc',
        kind: 'document',
        payload: { chatId: 'c1', chatDocumentId: 'd1' },
        title: 'Harbour Notes',
        icon: 'file',
        parentTabId: 'chat',
      },
      { id: 'term', kind: 'terminal', payload: { chatId: 'c1' }, title: 'Terminal: Tea at the Observatory', icon: 'code', parentTabId: 'chat' },
      {
        id: 'standalone',
        kind: 'document-standalone',
        payload: { docKey: 'k', scope: 'general', filePath: 'Notes/draft.md' },
        title: 'draft.md',
        icon: 'file',
      },
    ]
    expect(restoredTitles(tabs)).toEqual({
      chat: 'Tea at the Observatory',
      char: 'Mirabel Quince',
      doc: 'Harbour Notes',
      term: 'Terminal: Tea at the Observatory',
      standalone: 'draft.md',
    })
  })

  it('keeps a Workbench tool’s title and refreshes the Workbench library', () => {
    expect(
      restoredTitles([
        {
          id: 'tool',
          kind: 'custom-tools',
          payload: { mountPointId: 'm1', path: 'Tools/dice.tool.json' },
          title: 'Dice of Fortune',
          icon: 'wrench',
        },
        { id: 'library', kind: 'custom-tools', title: "Pascal's Workbench", icon: 'wrench' },
      ]),
    ).toEqual({ tool: 'Dice of Fortune', library: "Custom Tools · Pascal's Workbench" })
  })
})
