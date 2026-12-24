/** What a run writes back. The counterpart of `workbench-inventory`, `workbench-research-file` and the reference rows of `shared-parts`. */

import { MAX_EFFECTS } from '@/lib/pascal/custom-tool.types';

import { clearBody } from '../../testing/dom';
import { inventoryFetch, BOW, LAMP } from '../inventory/inventory-fixtures';
import { SideEffectsSection } from './side-effects-section';
import { DESTINATIONS, allNamed, choose, dialog, named, openSection, press, spell, tool, type, words } from './testing';

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

const open = async (effects: unknown[], routes = {}) => {
  const bench = await openSection(SideEffectsSection, tool({ effects }), routes);
  return { ...bench, effect: () => bench.draft().effects[0] };
};

const garment = (id: string, title: string, types = ['top']) => ({
  id, title, types, characterId: 'c1', description: null, isDefault: false, componentItemIds: [], replace: false, folder: '', archivedAt: null, imageFileId: null,
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', origin: { scope: 'character', id: 'c1', name: 'Cosima' },
});

describe('a value written', () => {
  it('begins with a prefix, takes a number as it is typed, and keeps the other kinds’ words', async () => {
    const { draft, effect, redraw } = await openSection(SideEffectsSection, tool()).then((bench) => ({ ...bench, effect: () => bench.draft().effects[0] }));
    expect(words()).toContain('None declared.');
    press(`Add effect (0/${MAX_EFFECTS})`);
    await redraw();
    expect(draft().effects).toHaveLength(1);
    press('state.');
    await redraw();
    expect(named('Effect target').value).toBe('state.');
    choose(named('Value kind'), 'literal-number');
    await redraw();
    await spell(named('Effect value'), '1.5', redraw);
    expect(named('Effect value').value).toBe('1.5');
    choose(named('Effect kind'), 'log');
    await redraw();
    type(named('Log line'), 'Rolled.');
    await redraw();
    choose(named('Effect kind'), 'write');
    await redraw();
    expect(effect()).toMatchObject({ kind: 'write', target: 'state.', value: '1.5', log: 'Rolled.' });
    choose(named('When this effect applies'), 'failure');
    await redraw();
    expect(effect().when).toEqual({ kind: 'outcome-state', state: 'failure' });
  });

  it('carries what was typed to the kind that can hold it', async () => {
    const { effect, redraw } = await open([{ target: 'state.x', value: '7' }]);
    choose(named('Value kind'), 'literal-number');
    await redraw();
    expect(effect()).toMatchObject({ valueKind: 'literal-number', value: '7' });
    expect(named('Effect value').value).toBe('7');
    choose(named('Value kind'), 'expression');
    await redraw();
    expect(named('Effect value').value).toBe('7');
  });

  it('shows a condition it does not write, and leaves it', async () => {
    await open([{ when: { gte: 3 }, target: 'state.x', value: 1 }]);
    expect(words()).toContain('{"gte":3}');
    expect(allNamed('When this effect applies')).toHaveLength(0);
  });
});

describe('a document filed', () => {
  it('marks the field a fault names', async () => {
    const { effect, redraw } = await open([{ file: { store: 'project', folder: 'Answers', title: '{{value}}', content: 'x' } }]);
    type(named('Folder'), '../up');
    await redraw();
    expect(named('Folder').classList).toContain('qt-input-error');
    expect(named('Title').classList).not.toContain('qt-input-error');
    choose(named('Store'), 'general');
    await redraw();
    expect(effect().file).toMatchObject({ store: 'general', folder: '../up', title: '{{value}}' });
  });
});

describe('a change of outfit', () => {
  const WARDROBE = 'GET /api/v1/characters/c1/wardrobe?shared=true&includeArchived=true';
  const POOL = { wardrobeItems: [garment('shirt', 'Linen'), garment('coat', 'Linen Coat')], projectId: null };
  /** A row that wears `items`, which may be ones a file could not hold. */
  const wear = async (items: string[]) => {
    const bench = await open([{ wardrobe: { action: 'wear', items: ['Linen'] } }], { [WARDROBE]: POOL });
    bench.store.change((draft) => ({ ...draft, effects: draft.effects.map((one) => ({ ...one, wardrobe: { ...one.wardrobe, items } })) }));
    await bench.redraw();
    return bench;
  };

  it('asks whose wardrobe to browse, and reads none before a row wants one', async () => {
    const { requests, store, until } = await wear(['Linen Coat']);
    expect(words()).toContain('Choose whose wardrobe to browse before picking garments.');
    await until(() => expect(store.destinations()).toBeTruthy());
    expect(requests.map((request) => request.url).filter((url) => url.includes('wardrobe'))).toEqual([]);
    choose(named('Whose wardrobe to browse'), 'char:c1');
    await until(() => expect(document.querySelector('[data-testid="wardrobe-reference-chip"]')).toBeTruthy());
    expect(words(document.querySelector('[data-testid="wardrobe-reference-chip"]')!)).toContain('Linen Coat');
    expect(words()).toContain('What Cosima can reach: Cosima’s own wardrobe');
  });

  it('keeps the box a longer name is being typed in, though a shorter one is in reach', async () => {
    const { effect, redraw, store, until } = await wear(['']);
    store.chooseVantage({ kind: 'character', characterId: 'c1' });
    await until(() => expect(allNamed('Item 1')).toHaveLength(1));
    await redraw();
    const box = named('Item 1');
    await spell(box, 'Linen Coat', redraw);
    expect(box.isConnected).toBe(true);
    expect(effect().wardrobe.items).toEqual(['Linen Coat']);
    box.blur();
    await until(() => expect(document.querySelector('[data-testid="wardrobe-reference-chip"]')).toBeTruthy());
    press('Reference by id instead');
    await redraw();
    expect(effect().wardrobe.items).toEqual(['coat']);
  });

  it('says what is out of reach, and what is chosen when the tool is run', async () => {
    const { store, until } = await wear(['Cloak', '{{params.garment}}']);
    store.chooseVantage({ kind: 'character', characterId: 'c1' });
    await until(() => expect(words(document.querySelector('[data-testid="wardrobe-reference-unresolved"]')!)).toBe('not in Cosima’s reach'));
    expect(document.querySelectorAll('[data-testid="wardrobe-reference-unresolved"]')).toHaveLength(1);
    expect(words()).toContain('chosen at run time');
  });

  it('warns when the slot is not one the piece covers', async () => {
    const { store, until, redraw } = await wear(['Linen']);
    store.chooseVantage({ kind: 'character', characterId: 'c1' });
    choose(named('Wear mode'), 'add_to_slot');
    await redraw();
    choose(named('Wardrobe slot'), 'footwear');
    await until(() => expect(words(document.querySelector('[data-testid="wardrobe-slot-advisory"]')!)).toMatch(/^⚠ “Linen” covers Tops? — not Footwear$/));
  });

  it('is filled from the picker', async () => {
    const { effect, store, until } = await wear(['']);
    store.chooseVantage({ kind: 'character', characterId: 'c1' });
    await until(() => expect(allNamed('Item 1')).toHaveLength(1));
    press('Choose…');
    await until(() => expect(named('Pick Linen Coat', dialog())).toBeTruthy());
    press('Pick Linen Coat', dialog());
    await until(() => expect(effect().wardrobe.items).toEqual(['Linen Coat']));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});

describe('a change of what is carried', () => {
  it('names an object by its label or its id, and says when it will not do', async () => {
    const { store, effect, redraw, until } = await open([{ inventory: { action: 'equip', items: ['lantern', 'magic bow'] } }]);
    const server = inventoryFetch({ 'GET /api/v1/characters/c1/inventory': { items: [LAMP, BOW] } });
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) =>
      url.includes('destinations') ? new Response(JSON.stringify(DESTINATIONS)) : server.fetchImpl(url, init),
    );
    store.chooseVantage({ kind: 'character', characterId: 'c1' });
    await until(() => expect(document.querySelectorAll('[data-testid="inventory-reference-chip"]')).toHaveLength(2));
    expect(words()).toContain('⚠ An archetype is picked up, not equipped');
    press('by name');
    await redraw();
    expect(effect().inventory.items).toEqual(['lamp', 'magic bow']);
    choose(named('Inventory action'), 'pick_up');
    await redraw();
    expect(words()).toContain('equip it at once');
  });
});
