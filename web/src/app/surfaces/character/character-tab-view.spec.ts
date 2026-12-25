import { signal } from '@angular/core';

import type { WorkspaceTab } from '@/lib/workspace/types';

import { clearBody } from '../../testing/dom';
import { WorkspaceTabRef } from '../../workspace/workspace-tab';
import { WorkspaceService } from '../../workspace/workspace.service';
import { button, mountAurora, text } from '../aurora/spec-harness';
import { CharacterTabView } from './character-tab-view';
import { card, server } from './spec-harness';

async function show(payload: object) {
  const at = signal(payload);
  const tab = () => ({ id: 'tab-c1', kind: 'character', title: 'Character', icon: 'characters', payload: at() }) as unknown as WorkspaceTab;
  const bed = await mountAurora(CharacterTabView, {
    routes: server().routes,
    providers: [{ provide: WorkspaceTabRef, useValue: { id: 'tab-c1', visible: signal(true), tab } }],
  });
  await bed.until(() => expect(text(document.querySelector('h1'))).toBe('Ada'));
  return { bed, at };
}

describe('qt-character-tab-view', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('opens on the section a deep link asks for, and moves when another arrives', async () => {
    const { bed, at } = await show({ characterId: 'c1', section: 'abilities' });
    expect(card('Trust & perception')).toBeTruthy();
    at.set({ characterId: 'c1', section: 'history' });
    await bed.until(() => expect(card('Conversations')).toBeTruthy());
  });

  it('opens on Details for a section there is not', async () => {
    await show({ characterId: 'c1', section: 'cellar' });
    expect(card('Facts')).toBeTruthy();
  });

  it('Back closes the tab', async () => {
    const { bed } = await show({ characterId: 'c1' });
    const close = vi.spyOn(bed.fixture.debugElement.injector.get(WorkspaceService), 'closeTab').mockReturnValue(undefined as never);
    button('← Back to Characters').click();
    expect(close.mock.calls[0]?.[0]).toBe('tab-c1');
  });
});
