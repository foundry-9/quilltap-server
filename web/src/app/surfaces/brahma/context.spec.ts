import { describe, expect, it } from 'vitest';

import { chipsFromResolved, type ContextChip, type PendingContextItem } from '@/lib/ui/brahma-console/context-chips';

import { settle } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { ConsoleContextBar } from './context-bar';
import { ConsoleContextDialog } from './context-dialog';
import { buttonNamed, configure, mountPiece, seen, server, tidy, type, words, type Answer } from './testing';

tidy();

const CHAT = '11111111-1111-4111-8111-111111111111';
const chat = (id: string, title: string, chatType: string, cast: string[] = []) => ({
  id,
  title,
  chatType,
  lastMessageAt: null,
  updatedAt: '2026-10-19T12:00:00Z',
  participants: cast.map((name) => ({ character: { name } })),
});
const LISTS: Record<string, Answer> = {
  'GET /api/v1/chats?includeAutonomous=true&limit=50': { chats: [chat(CHAT, 'The Night Train', 'salon', ['Vivienne']), chat('h', 'Help me', 'help')] },
  'GET /api/v1/chats?includeAutonomous=true&limit=50&q=ferry': { chats: [] },
  'GET /api/v1/projects': { projects: [{ id: 'p1', name: 'Ashfall' }] },
  'GET /api/v1/mount-points': { mountPoints: [{ id: 's1', name: 'House Style', enabled: true }, { id: 's2', name: 'Unopened', mountType: 'filesystem', enabled: false, lastScannedAt: null }, { id: 's3', name: 'Ada Vault', storeType: 'character', mountType: 'database', enabled: false }] },
};
const labels = () => [...document.querySelectorAll('[role="dialog"] li label')].map(words);
const box = (start: string) => {
  const label = [...document.querySelectorAll<HTMLLabelElement>('[role="dialog"] li label')].find((one) => words(one).startsWith(start));
  return document.getElementById(label?.htmlFor ?? '') as HTMLInputElement;
};

describe('Add to the Context', () => {
  async function open(routes: Record<string, Answer> = {}, existing: string[] = []) {
    server({ ...LISTS, ...routes });
    configure();
    const { fixture } = await mountPiece(ConsoleContextDialog, { existingKeys: new Set(existing) });
    const added: PendingContextItem[][] = [];
    fixture.componentInstance.added.subscribe((items) => added.push(items));
    return { fixture, added };
  }

  it('lists what may be drawn upon, and hands back what is picked with its name', async () => {
    const { fixture, added } = await open({}, ['store:s1']);
    await seen(() => expect(labels()).toHaveLength(5));
    expect(labels()).toEqual([
      expect.stringMatching(/^The Night TrainVivienne · last stirred /),
      'Ashfall',
      'Ada Vaultcharacter vault',
      'House Style (already named)',
      'Quilltap GeneralThe instance-wide store',
    ]);
    expect(box('House Style').disabled).toBe(true);
    expect(buttonNamed('Add').disabled).toBe(true);
    for (const label of ['The Night Train', 'Ashfall', 'Quilltap General']) box(label).click();
    box('Quilltap General').click();
    await settle(fixture);
    buttonNamed('Add 2').click();
    expect(added).toEqual([[{ ref: { kind: 'chat', id: CHAT }, label: 'The Night Train', detail: 'Vivienne' }, { ref: { kind: 'project', id: 'p1' }, label: 'Ashfall' }]]);
  });

  it('searches by title, keeping what is picked', async () => {
    const { fixture } = await open();
    await seen(() => box('The Night Train').click());
    type(document.querySelector<HTMLInputElement>('input[type="search"]')!, 'ferry ');
    await seen(() => expect(words(document.body)).toContain('No conversation answers to that description.'));
    await settle(fixture);
    expect(buttonNamed('Add 1').disabled).toBe(false);
  });

  it('says a list could not be read, rather than that there is nothing', async () => {
    await open({ 'GET /api/v1/projects': () => jsonResponse({ error: 'The shelves are shut.' }, 500) });
    await seen(() => expect(words(document.querySelector('[role="alert"]'))).toBe('The shelves are shut.'));
    expect(words(document.body)).not.toContain('No projects on the books.');
  });
});

describe('the sources of a piece', () => {
  const resolved = {
    conversations: [{ ref: { kind: 'chat' as const, id: CHAT }, title: 'The Night Train', chatType: 'salon' as const, messageCount: 1, firstMessageAt: null, lastMessageAt: null, cast: [{ characterId: 'v', name: 'Vivienne', archived: false, vaultStoreName: 'V' }, { characterId: 'o', name: 'Odo', archived: true, vaultStoreName: null }] }],
    projects: [],
    stores: [],
    general: null,
    characterVaults: [],
    missing: [{ kind: 'project' as const, id: 'p9' }],
  };

  it('has a chip for each, with the cast’s vaults, and one that is gone struck through', async () => {
    server(LISTS);
    configure();
    const chips = chipsFromResolved([{ kind: 'chat', id: CHAT }, { kind: 'project', id: 'p9' }], resolved);
    const { fixture, element } = await mountPiece(ConsoleContextBar, { chips });
    const removed: ContextChip[] = [];
    fixture.componentInstance.removed.subscribe((chip) => removed.push(chip));
    expect([...element.querySelectorAll('[aria-label="Characters in The Night Train"] li')].map(words)).toEqual(['Vivienne — vault', 'Odo (archived)']);
    expect(words(element.querySelector('s'))).toBe('A project no longer on the books');
    expect(element.querySelector('.qt-console-context-chip-missing')?.getAttribute('title')).toBe('Project — no longer on the books');
    buttonNamed('Remove A project no longer on the books from the context').click();
    expect(removed.map((chip) => chip.key)).toEqual(['project:p9']);
    fixture.componentRef.setInput('disabled', true);
    await settle(fixture);
    expect([...element.querySelectorAll('button')].every((button) => button.disabled)).toBe(true);
  });
});
