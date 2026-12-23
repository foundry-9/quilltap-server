import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearBody } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { ChatScenarioControl } from './chat-scenario-control';
import { SALON_PROVIDERS } from './salon-session';
import { CHAT_ID, SalonServer, button, connectSession, openSalon } from './testing';

// Mirrors `__tests__/unit/components/chat/chat-scenario-control.test.tsx`.

@Component({
  selector: 'qt-scened-salon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ChatScenarioControl],
  template: `<qt-chat-scenario-control [enabled]="enabled()" />`,
  providers: SALON_PROVIDERS,
})
class ScenedSalon {
  readonly session = connectSession();
  readonly enabled = signal(true);
}

const preset = (path: string, name: string, body: string) => ({ path, filename: path.split('/').at(-1), name, isDefault: false, body });
const SAVE = `POST /api/v1/chats/${CHAT_ID}?action=scenario`;
const FROM_ATRIUM = {
  source: { mountPointId: 'mp-proj', path: 'project/atrium.md', bodySha256: 'abc' },
  owner: { scope: 'project', id: 'proj-1', name: 'Glasshouse' },
  scenarioName: 'The Atrium',
  scenarioId: null,
  exists: true,
  changed: false,
  notes: null,
};

async function show(scenarioText: string | null, source: object = { source: null, owner: null }, answers: Record<string, unknown> = {}) {
  const server = new SalonServer([], { projectId: 'proj-1', scenarioText } as object, {
    'GET /api/v1/scenarios': { scenarios: [preset('general/masquerade.md', 'A Masquerade', 'Masks are worn.')] },
    'GET /api/v1/projects/proj-1/scenarios': { scenarios: [preset('project/atrium.md', 'The Atrium', 'Glass overhead.')] },
    'GET /api/v1/groups?action=scenarios&characterIds=character-seat-percival': { groupScenarios: [] },
    'GET /api/v1/characters/character-seat-percival/scenarios': { scenarios: [{ id: 'sc-1', title: 'Her Study', content: 'Books to the ceiling.' }] },
    [`GET /api/v1/chats/${CHAT_ID}?action=scenario-source`]: source,
    [SAVE]: { message: 'Scenario updated' },
    ...answers,
  });
  const salon = await openSalon(ScenedSalon);
  const select = () => salon.element.querySelector<HTMLSelectElement>('#chat-scenario-select')!;
  const box = (name: string) => salon.element.querySelector<HTMLTextAreaElement>(`[aria-label="${name}"]`);
  await salon.until(() => expect(select().querySelectorAll('optgroup').length).toBeGreaterThan(1));
  const pick = async (value: string) => {
    select().value = value;
    select().dispatchEvent(new Event('change'));
    await salon.until(() => expect(select().value).toBe(value));
  };
  const write = (name: string, text: string) => {
    box(name)!.value = text;
    box(name)!.dispatchEvent(new Event('input'));
  };
  const saved = () => server.asked('POST', `/api/v1/chats/${CHAT_ID}?action=scenario`).map((r) => r.body);
  return { ...salon, server, select, box, pick, write, saved };
}

afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the scene a chat runs on', () => {
  it('is Custom, with its words ready to edit, when no shelf has it', async () => {
    const { box, element } = await show('A scene nobody wrote down.');
    expect(box('Custom scenario text')?.value).toBe('A scene nobody wrote down.');
    expect(element.textContent).not.toContain('From:');
    expect(element.textContent).toContain('Changing the scene rewrites every character’s standing instructions, and the Host announces the revision to the company.');
  });

  it('is the preset whose words it is', async () => {
    const { select, box, element, until } = await show('  Glass overhead.\n');
    await until(() => expect(select().value).toBe('project:project/atrium.md'));
    expect(element.textContent).toContain('Glass overhead.');
    expect(box('Notes beneath the scene')?.value).toBe('');
  });

  it('is the source it was taken from, though the words have changed, with the notes beneath', async () => {
    const { select, box, element, until } = await show('Glass overhead, once.', { ...FROM_ATRIUM, notes: 'It rains.' });
    await until(() => expect(select().value).toBe('project:project/atrium.md'));
    expect(box('Notes beneath the scene')?.value).toBe('It rains.');
    expect(element.textContent?.replace(/\s+/g, ' ')).toContain('From: Glasshouse › The Atrium');
    expect(() => button(element, 'Reload from source')).toThrow();
  });

  // A save reads the file again: a gone one would leave the chat with the notes alone.
  it('stays the words it has when its source is gone from the shelf', async () => {
    const { box, element, until } = await show('A scene since lost.', { ...FROM_ATRIUM, exists: false, notes: 'A note.' });
    await until(() => expect(element.textContent).toContain('the shelf copy is gone'));
    expect(box('Custom scenario text')?.value).toBe('A scene since lost.');
  });

  it('is reloaded from a revised source with the same notes', async () => {
    const { element, until, saved } = await show('Glass overhead.', { ...FROM_ATRIUM, changed: true, notes: 'It rains.' });
    await until(() => expect(button(element, 'Reload from source')).toBeDefined());
    button(element, 'Reload from source').click();
    await until(() => expect(saved()).toEqual([{ scenarioRef: { mountPointId: 'mp-proj', path: 'project/atrium.md' }, scenario: 'It rains.', reload: true }]));
  });
});

describe('changing the scene', () => {
  it('does not carry the old scene beneath a preset, and saves the notes with it', async () => {
    const { pick, box, write, element, until, saved, toasts } = await show('A long old scene.');
    await pick('general:general/masquerade.md');
    expect(box('Notes beneath the scene')?.value).toBe('');
    write('Notes beneath the scene', 'At midnight.');
    button(element, 'Change scenario').click();
    await until(() => expect(toasts.success).toHaveBeenCalledWith('Scenario updated'));
    expect(saved()).toHaveLength(1);
    expect(saved()[0]).toMatchObject({ scenario: 'At midnight.' });
    expect(JSON.stringify(saved()[0])).toContain('general/masquerade.md');
  });

  it('keeps what was written when the server refuses it, and says why', async () => {
    const { write, box, element, until, toasts } = await show(null, undefined, { [SAVE]: () => jsonResponse({ error: 'The stage is in use.' }, 409) });
    write('Custom scenario text', 'A new scene.');
    button(element, 'Change scenario').click();
    await until(() => expect(toasts.error).toHaveBeenCalledWith('The stage is in use.'));
    expect(box('Custom scenario text')?.value).toBe('A new scene.');
    expect(button(element, 'Change scenario').disabled).toBe(false);
  });

  it('reads the archived scenes too when asked, from their own addresses', async () => {
    const { element, server, until } = await show(null);
    element.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await until(() => expect(server.asked('GET', '/api/v1/scenarios?includeArchived=true')).toHaveLength(1));
    expect(server.asked('GET', '/api/v1/projects/proj-1/scenarios?includeArchived=true')).toHaveLength(1);
  });

  it('opens the browser of every shelf, and the Host’s builder', async () => {
    const { select, element, until } = await show(null);
    select().value = '__browse__';
    select().dispatchEvent(new Event('change'));
    const dialogs = () => document.querySelectorAll('[role="dialog"]').length;
    await until(() => expect(dialogs()).toBe(1));
    button(element, 'Ask the Host to set the scene').click();
    await until(() => expect(dialogs()).toBe(2));
  });
});
