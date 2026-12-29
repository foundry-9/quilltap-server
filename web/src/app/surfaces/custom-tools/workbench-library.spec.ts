/** The library of definitions, its picker of stores, and the tab they stand in. */

import type { CustomToolLibraryEntry } from '@/lib/pascal/workbench.types';

import { clearBody } from '../../testing/dom';
import { jsonResponse, type RouteAnswer } from '../../testing/query-harness';
import { CustomToolsView } from './custom-tools-view';
import { DestinationPicker } from './destination-picker';
import { allNamed, dialog, named, openAt, press, tool, type, words } from './testing';
import { WorkbenchLibrary } from './workbench-library';

const LIBRARY = 'GET /api/v1/custom-tools';
const VIGOUR = '/api/v1/mount-points/m1/files/Tools/vigour.tool.json';

const entry = (more: Partial<CustomToolLibraryEntry> = {}): CustomToolLibraryEntry => ({
  valid: true, name: 'vigour', title: 'Vigour', description: 'Test the vigour.', disabled: false, gate: null, defaultVisibility: 'public', rollForm: 'range', llm: false,
  triggerCount: 0, intervention: false, effect: 'read', parameterCount: 0, outcomeCount: 1, mountPointId: 'm1', mountName: 'Thornfield Papers', definitionPath: 'Tools/vigour.tool.json',
  attachments: [{ kind: 'project', id: 'p1', label: 'Thornfield' }], ...more,
});
const COIN = entry({
  name: 'coin', title: 'A Coin', description: 'Toss it.', mountPointId: 'm2', mountName: 'The Annex', definitionPath: 'Tools/coin.tool.json', attachments: [{ kind: 'unattached', label: '' }],
  effect: 'write', gate: 'withheld', llm: true, triggerCount: 2, parameterCount: 1, outcomeCount: 3, disabled: true, defaultVisibility: 'whisper', rollForm: 'inventory', intervention: true,
});
const BROKEN = { valid: false, definitionPath: 'Tools/bad.tool.json', mountPointId: 'm2', mountName: 'The Annex', reason: 'name: Required', attachments: [{ kind: 'general', label: '' }] };

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

const cards = () => [...document.querySelectorAll('.qt-card')].map((card) => words(card));

describe('the library', () => {
  const open = async (tools = [entry(), COIN], errors: unknown[] = [BROKEN], routes: Record<string, RouteAnswer> = {}) => {
    const listed = { tools, errors };
    const bench = openAt(WorkbenchLibrary, { [LIBRARY]: () => listed, ...routes });
    await bench.until(() => expect(words()).not.toContain('Consulting Pascal’s ledger…'));
    const asked: unknown[] = [];
    bench.fixture.componentInstance.openAsked.subscribe((place) => asked.push(place));
    bench.fixture.componentInstance.duplicateAsked.subscribe((text) => asked.push(text));
    return { ...bench, asked, listed };
  };

  it('lists every definition by its title, with what it is and where it lives', async () => {
    await open();
    const [coin, vigour, broken] = cards();
    expect(vigour).toContain('Vigourvigour');
    expect(vigour).toContain('Thornfield PapersProject: Thornfieldrangeread1 outcome');
    expect(coin).toContain('The AnnexUnattacheddisabledgatedwhisperobject diceoracle✦ 2 phraseswrite1 param3 outcomes');
    expect(broken).toContain('name: Required');
    expect(broken).toContain('The General Storewill not read');
    expect(document.querySelector('a')!.getAttribute('href')).toBe('/scriptorium/m2');
  });

  it('warns where a name is defined in two places, or a store holds more than a chat can seat', async () => {
    const many = Array.from({ length: 65 }, (_, i) => entry({ name: `t${i}`, title: `T ${i}`, definitionPath: `Tools/t${i}.tool.json` }));
    await open([...many, entry(), entry({ mountPointId: 'm3', mountName: 'Third' })], []);
    expect(words()).toContain('this name is defined in 2 places');
    expect(words()).toMatch(/Thornfield Papers holds 66 tools — more than the \d+ a single chat’s roster seats/);
  });

  it('is searched, and set under its stores', async () => {
    const { until } = await open();
    named('Group by store').click();
    await until(() => expect([...document.querySelectorAll('h2')].map((heading) => words(heading))).toEqual(['The Annex', 'Thornfield Papers', 'Cards that would not read']));
    type(named('Search custom tools'), 'toss');
    await until(() => expect(cards()).toHaveLength(1));
    expect(cards()[0]).toContain('A Coin');
  });

  it('opens one, or a new one from its text', async () => {
    const { asked, until } = await open([entry()], [BROKEN], { [`GET ${VIGOUR}`]: { content: 'the text' } });
    press('Repair');
    press('Duplicate as a new contrivance');
    await until(() => expect(asked).toEqual([{ mountPointId: 'm2', path: 'Tools/bad.tool.json' }, 'the text']));
  });

  it('deletes one only when told to, and the list follows', async () => {
    const { listed, requests, toasts, until } = await open([entry()], [], { [`DELETE ${VIGOUR}`]: { deleted: true } });
    press('Delete the definition file');
    await until(() => expect(words(dialog())).toContain('Clear Vigour from the table? The file Tools/vigour.tool.json will be deleted, and it cannot be undone.'));
    expect(requests.some((request) => request.method === 'DELETE')).toBe(false);
    listed.tools = [];
    press('Delete tool', dialog());
    await until(() => expect(words()).toContain('The baize is bare — not a single contrivance on the table.'));
    expect(toasts.success).toHaveBeenCalledWith('Vigour has been cleared from the table.');
  });

  describe('one attached to a chat', () => {
    const inUse = () =>
      jsonResponse(
        {
          error: 'File is in use',
          details: { code: 'FILE_HAS_ASSOCIATIONS', associations: { characters: [], messages: [{ chatId: 'c1', chatName: 'The Card Room', messageId: 'l1' }] } },
        },
        400,
      );
    const refused = async () => {
      const bench = await open([entry()], [], { [`DELETE ${VIGOUR}`]: inUse, [`DELETE ${VIGOUR}?dissociate=true`]: { deleted: true } });
      press('Delete the definition file');
      await bench.until(() => press('Delete tool', dialog()));
      await bench.until(() => expect(words(dialog())).toContain('“vigour.tool.json” is still in use: • attached to a message in “The Card Room”'));
      const deletes = () => bench.requests.filter((request) => request.method === 'DELETE').map((request) => request.url);
      return { ...bench, deletes };
    };

    it('says what uses it, and goes on a yes', async () => {
      const { deletes, listed, toasts, until } = await refused();
      expect(toasts.success).not.toHaveBeenCalled();
      expect(deletes()).toEqual([VIGOUR]);
      listed.tools = [];
      press('Delete file', dialog());
      await until(() => expect(words()).toContain('The baize is bare — not a single contrivance on the table.'));
      expect(deletes()).toEqual([VIGOUR, `${VIGOUR}?dissociate=true`]);
      expect(toasts.success).toHaveBeenCalledWith('Vigour has been cleared from the table.');
      expect(toasts.error).not.toHaveBeenCalled();
    });

    it('stays on a no, and nothing is said', async () => {
      const { deletes, toasts, until } = await refused();
      press('Cancel', dialog());
      await until(() => expect(named<HTMLButtonElement>('Delete the definition file').disabled).toBe(false));
      expect(deletes()).toEqual([VIGOUR]);
      expect(cards()[0]).toContain('Vigour');
      expect(toasts.success).not.toHaveBeenCalled();
      expect(toasts.error).not.toHaveBeenCalled();
    });
  });
});

describe('the picker of stores', () => {
  const open = async () => {
    const bench = openAt(DestinationPicker);
    bench.fixture.componentRef.setInput('toolName', 'vigour');
    await bench.until(() => expect(words()).toContain('Quilltap General'));
    return bench;
  };

  it('lists every tier, and refuses a store that has the name', async () => {
    const { fixture, until } = await open();
    const picks: unknown[] = [];
    fixture.componentInstance.picked.subscribe((store) => picks.push(store));
    for (const line of ['◈ The General Store — every chat, every character', '▸ Thornfield', 'Official Store ★', 'Cosimatheir vault', '◈ Other stores — not attached to anything — inert until linked']) {
      expect(words()).toContain(line);
    }
    expect(words()).toContain('This name is also on the table at another store');
    const keep = named<HTMLButtonElement>('Keep it here');
    expect(keep.disabled).toBe(true);
    const row = (name: string) => [...document.querySelectorAll('button')].find((one) => words(one).startsWith(name))!;
    row('Quilltap General').click();
    await until(() => expect(words()).toContain('two files with one name in one store would both be refused at deal time.'));
    expect(keep.disabled).toBe(true);
    row('The Annex').click();
    await until(() => expect(keep.disabled).toBe(false));
    keep.click();
    expect(picks).toEqual([{ mountPointId: 'annex', mountName: 'The Annex' }]);
  });

  it('lets go of a store a link named that no list holds (#316)', async () => {
    const { fixture, until } = await open();
    fixture.componentRef.setInput('initialMountPointId', 'nowhere');
    await until(() => expect(named<HTMLButtonElement>('Keep it here').disabled).toBe(true));
    fixture.componentRef.setInput('initialMountPointId', 'annex');
    await until(() => expect(named<HTMLButtonElement>('Keep it here').disabled).toBe(false));
  });
});

describe('the tab', () => {
  const routes = { [LIBRARY]: { tools: [entry()], errors: [] }, [`GET ${VIGOUR}`]: { content: JSON.stringify(tool()), mtime: 1 } };

  it('drills into a definition in place, and is itself again on the way back', async () => {
    const { titles, until } = openAt(CustomToolsView, routes);
    await until(() => press('Open on the workbench'));
    await until(() => expect(named('Name').value).toBe('vigour'));
    expect(titles.at(-1)).toBe('vigour');
    press('Library');
    await until(() => expect(allNamed('Search custom tools')).toHaveLength(1));
    expect(titles.at(-1)).toBe('Custom Tools · Pascal\'s Workbench');
  });

  it('opens on the file its payload names, or on a new one', async () => {
    const { until } = openAt(CustomToolsView, routes, { mountPointId: 'm1', path: 'Tools/vigour.tool.json' });
    await until(() => expect(named('Name').value).toBe('vigour'));
    clearBody();
    const fresh = openAt(CustomToolsView, routes, { create: true, mountPointId: 'annex' });
    await fresh.until(() => expect(words(document.querySelector('h1')!)).toBe('A new contrivance'));
  });

  it('turns to a new definition when it is asked for one while open, and asks first about unsaved work', async () => {
    const { payload, until } = openAt(CustomToolsView, routes);
    await until(() => expect(allNamed('Search custom tools')).toHaveLength(1));
    payload.set({ create: true });
    await until(() => expect(words(document.querySelector('h1')!)).toBe('A new contrivance'));
    type(named('Description'), 'Mine.');
    payload.set({ create: true, mountPointId: 'annex' });
    await until(() => expect(words(dialog())).toContain('Unsaved changes will be lost.'));
    press('Keep editing', dialog());
    await until(() => expect(document.querySelector('[role="alertdialog"], [role="dialog"]')).toBeNull());
    expect(named('Description').value).toBe('Mine.');
  });
});
