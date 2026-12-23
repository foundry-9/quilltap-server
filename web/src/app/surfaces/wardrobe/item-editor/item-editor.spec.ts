import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import type { TierItem } from '@/lib/ui/wardrobe/tier-item.types';
import type { WardrobeContainer } from '@/lib/wardrobe/wardrobe-container';

import '../../../editor/spec-harness';
import { clearBody, mount, nextFrame, pressMouse, settle } from '../../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, jsonResponse } from '../../../testing/query-harness';
import { DialogService } from '../../../ui/dialog.service';
import { ToastService } from '../../../ui/toast.service';
import { BOOTS, GENERAL, HAT, PROJECT, RAMBLER, SHIRT, button, buttons, field, garment, person, shared, wardrobeFetch } from '../wardrobe-fixtures';
import { WardrobeItemEditor, type WardrobeEditorMode } from './item-editor';

// Mirrors `__tests__/unit/components/wardrobe/wardrobe-item-editor-dirty.test.tsx`
// and the component picker's half of `wardrobe-picker-rows.test.tsx`.

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [WardrobeItemEditor],
  template: `
    <qt-wardrobe-item-editor
      [characterId]="characterId()"
      [item]="item()"
      [projectId]="projectId()"
      [container]="container()"
      containerLabel="Project: Blackwood"
      [initialMode]="mode()"
      [initialComponentItemIds]="components()"
      [initialFolder]="folder()"
      (closed)="closed()"
      (saved)="saved()"
    />
  `,
})
class Host {
  readonly characterId = signal<string | null>('c1');
  readonly item = signal<TierItem | null>(null);
  readonly projectId = signal<string | null>(null);
  readonly container = signal<WardrobeContainer>({ scope: 'character', id: 'c1' });
  readonly mode = signal<WardrobeEditorMode | undefined>(undefined);
  readonly components = signal<string[] | undefined>(undefined);
  readonly folder = signal('');
  readonly closed = vi.fn();
  readonly saved = vi.fn();
}

const toasts = { success: vi.fn(), error: vi.fn() };
const dialogs = { confirm: vi.fn(async () => false) };
let fixture: ComponentFixture<Host>;
let server: ReturnType<typeof wardrobeFetch>;
const { click, type } = person(() => fixture);
const POOL = [SHIRT, HAT, BOOTS, RAMBLER, shared('cape', 'Project Cape', PROJECT)];

async function show(change: (host: Host) => void = () => {}, answers: Record<string, unknown> = {}) {
  server = wardrobeFetch({
    'GET /api/v1/characters/c1/wardrobe': { wardrobeItems: POOL },
    'GET /api/v1/characters/c1/wardrobe?action=folders': { folders: [{ path: 'Formal', name: 'Formal', itemCount: 0 }] },
    'GET /api/v1/projects/p1/wardrobe?action=folders': { folders: [] },
    'POST /api/v1/characters/c1/wardrobe': { wardrobeItem: { id: 'new' } },
    ...answers,
  });
  vi.stubGlobal('fetch', server.fetchImpl);
  configureQueryTestBed(createTestQueryClient(), [
    { provide: ToastService, useValue: toasts },
    { provide: DialogService, useValue: dialogs },
  ]);
  ({ fixture } = mount(Host));
  change(fixture.componentInstance);
  await settle(fixture);
  await nextFrame();
  await vi.waitFor(() => expect(server.requests.length).toBeGreaterThan(1));
  await settle(fixture);
  await settle(fixture);
}
const title = () => document.querySelector<HTMLInputElement>('#wardrobe-title')!;
const picker = () => document.querySelector<HTMLElement>('qt-wardrobe-component-picker')!;
const written = () => server.writes()[0];

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('the wardrobe item editor', () => {
  it('makes a garment where it is told to', async () => {
    await show((host) => {
      host.projectId.set('p1');
      host.folder.set('Formal');
    });
    expect(button('Create').disabled).toBe(true);
    await type(title(), 'Velvet Coat');
    await click(field('Top', document.querySelector('qt-slot-checkbox-group')!));
    expect(field('Part of this character').checked).toBe(false);
    await click(button('Shared — this project'));
    expect(document.body.textContent).toContain("Every character in this project's chats can wear it.");
    expect(field('Worn by default by every character in this project')).toBeTruthy();
    await click(button('This character'));
    await click(field('Part of this character'));
    await click(button('Create'));
    await vi.waitFor(() => expect(fixture.componentInstance.saved).toHaveBeenCalled());
    expect(written()).toMatchObject({ method: 'POST', url: '/api/v1/characters/c1/wardrobe' });
    expect(written().body).toMatchObject({ title: 'Velvet Coat', types: ['top'], isDefault: true, folder: 'Formal', componentItemIds: [] });
    expect(toasts.success).toHaveBeenCalledWith('Wardrobe item created');
  });

  it('is pinned to a shared wardrobe', async () => {
    await show((host) => {
      host.characterId.set(null);
      host.container.set({ scope: 'project', id: 'p1' });
    });
    expect(document.querySelector('[role="radiogroup"]')).toBeNull();
    expect(document.body.textContent).toContain('Project: Blackwood');
    expect(field('Worn by default by every character in this project')).toBeTruthy();
  });

  it('saves a borrowed item where it hangs, and says who else it is for', async () => {
    await show((host) => host.item.set(shared('cape', 'Project Cape', PROJECT, { types: ['top'], folder: 'Capes' })), {
      'PUT /api/v1/projects/p1/wardrobe/cape': { wardrobeItem: { id: 'cape' } },
    });
    expect(document.querySelector('.qt-dialog-title')!.textContent).toBe('Edit Wardrobe Item');
    expect(document.body.textContent).toContain('Changes to shared items affect all characters');
    await type(title(), 'Long Cape');
    await click(button('Update'));
    await vi.waitFor(() => expect(written()).toMatchObject({ method: 'PUT', url: '/api/v1/projects/p1/wardrobe/cape' }));
    expect(written().body).toMatchObject({ title: 'Long Cape' });
    // The folder was left alone, so it is not sent.
    expect(written().body).not.toHaveProperty('folder');
  });

  it('keeps what was typed when the page behind it is pressed (#516), and closes when nothing was', async () => {
    await show();
    pressMouse(document.querySelector('.qt-dialog-overlay')!);
    await settle(fixture);
    expect(fixture.componentInstance.closed).toHaveBeenCalledTimes(1);
    clearBody();
    await show();
    await type(title(), 'Velvet Coat');
    pressMouse(document.querySelector('.qt-dialog-overlay')!);
    await settle(fixture);
    expect(fixture.componentInstance.closed).not.toHaveBeenCalled();
    expect(title().value).toBe('Velvet Coat');
  });

  it('says what is missing once a field is left', async () => {
    await show();
    expect(document.body.textContent).not.toContain('Enter a title');
    title().dispatchEvent(new Event('blur'));
    await settle(fixture);
    expect(document.body.textContent).toContain('Enter a title');
  });

  it('keeps the form when the server refuses it', async () => {
    await show((host) => host.item.set(SHIRT), {
      'PUT /api/v1/characters/c1/wardrobe/shirt': () => jsonResponse({ error: 'That title is taken' }, 409),
    });
    await click(button('Update'));
    await vi.waitFor(() => expect(toasts.error).toHaveBeenCalledWith('That title is taken'));
    expect(fixture.componentInstance.saved).not.toHaveBeenCalled();
    expect(button('Update').disabled).toBe(false);
  });

  it('counts the short texts and says what the portrait cue is for', async () => {
    await show((host) => host.item.set(garment('a', 'Coat', { imagePrompt: 'a red coat' })));
    expect(document.body.textContent).toContain('10/200');
    expect(document.body.textContent).toContain('used in place of the title above');
    expect(document.body.textContent).toContain(
      "the wardrobe will tactfully keep it out of everyone else's offerings --- no gentleman need be handed a ball gown he never asked for.",
    );
    expect(document.querySelector('[role="group"][aria-label="Wardrobe item description"]')).toBeTruthy();
  });

  describe('an outfit', () => {
    const outfit = (change: (host: Host) => void = () => {}) =>
      show((host) => {
        host.mode.set('bundle');
        host.components.set(['hat']);
        change(host);
      });

    it('covers what its pieces cover, and may claim more', async () => {
      await outfit();
      await vi.waitFor(() => expect(picker().textContent).toContain('Straw Hat'));
      expect(picker().textContent).toContain("Off by default this outfit layers onto whatever's already worn.");
      const slots = picker().querySelector<HTMLElement>('qt-slot-checkbox-group')!;
      expect(field('Accessories', slots).checked).toBe(true);
      expect(field('Accessories', slots).disabled).toBe(true);
      await click(field('Hair', slots));
      await click(field('Walking Boots', picker()));
      await type(title(), 'Rambling Set');
      await click(field('Replace everything', picker()));
      await click(button('Create'));
      await vi.waitFor(() => expect(written().body).toMatchObject({ componentItemIds: ['hat', 'boots'], replace: true }));
      expect((written().body as { types: string[] }).types).toEqual(['footwear', 'accessories', 'hair']);
    });

    it('offers what may be bundled, naming where a borrowed piece hangs, outside its title', async () => {
      await outfit();
      await vi.waitFor(() => expect(picker().textContent).toContain('Project Cape'));
      const cape = [...picker().querySelectorAll('li')].find((line) => line.textContent!.includes('Project Cape'))!;
      expect(cape.querySelector('.break-words')!.textContent).toBe('Project Cape');
      expect(cape.querySelector('.qt-badge-wardrobe-shared')!.textContent).toContain('Blackwood');
      await type(field('Search items to add as components', picker()), 'boots');
      expect([...picker().querySelectorAll('li .break-words')].map((line) => line.textContent)).toEqual(['Walking Boots']);
    });

    it('never offers itself, an outfit that holds it, or a retired piece it does not already have', async () => {
      const mine = garment('mine', 'My Set', { types: ['accessories'], componentItemIds: ['retired'] });
      const pool = [
        mine,
        garment('holder', 'Holds My Set', { componentItemIds: ['mine'] }),
        garment('retired', 'Retired Sash', { archivedAt: '2026-01-01' }),
        garment('gone', 'Gone Sash', { archivedAt: '2026-01-01' }),
        HAT,
      ];
      await show((host) => host.item.set({ ...mine, componentItemIds: ['retired', 'lost'] }), {
        'GET /api/v1/characters/c1/wardrobe': { wardrobeItems: pool },
      });
      await vi.waitFor(() => expect(picker().textContent).toContain('Straw Hat'));
      expect([...picker().querySelectorAll('li .break-words')].map((line) => line.textContent)).toEqual(['Retired Sash', 'Straw Hat']);
      expect(buttons('Remove A garment beyond this wardrobe’s reach', picker())).toHaveLength(1);
    });

    it('asks what becomes of its slots when it is made a single garment', async () => {
      await outfit();
      await vi.waitFor(() => expect(picker().textContent).toContain('Straw Hat'));
      await click(button('Single garment'));
      await click(button('Keep types'));
      expect(picker()).toBeNull();
      expect(field('Accessories').checked).toBe(true);
      await click(button('Outfit bundle'));
      expect(button('Create').disabled).toBe(true);
    });
  });

  it('reads the item’s wear history from its own wardrobe', async () => {
    const answer = {
      history: {
        wearCount: 4,
        firstWornAt: '2026-03-14T00:00:00.000Z',
        lastWornAt: '2026-10-06T00:00:00.000Z',
        lastWornChatId: 'chat9',
        wearers: [
          { characterId: 'c1', wearCount: 3, firstWornAt: '2026-03-14T00:00:00.000Z', lastWornAt: '2026-10-06T00:00:00.000Z', lastWornChatId: 'chat9' },
          { characterId: 'c9', wearCount: 1, firstWornAt: '2026-04-01T00:00:00.000Z', lastWornAt: '2026-04-01T00:00:00.000Z', lastWornChatId: null },
        ],
      },
      wearers: [{ characterId: 'c1', name: 'Cosima', avatarUrl: '/avatar.webp' }],
      lastWornChat: { id: 'chat9', title: 'A Long Dinner' } as { id: string; title: string } | null,
    };
    const read = async (body: unknown, item: TierItem) => {
      await show((host) => host.item.set(item), { [`GET /api/v1/wardrobe/${item.id}?action=wear-history`]: body });
      const section = document.querySelector<HTMLElement>('qt-wardrobe-wear-history-section')!;
      await vi.waitFor(() => expect(section.textContent).toContain('Times worn'));
      return section;
    };
    let section = await read(answer, shared('hat', 'Straw Hat', GENERAL));
    expect(section.querySelector('a')!.getAttribute('href')).toBe('/salon/chat9');
    expect(section.querySelector('a')!.textContent).toBe('“A Long Dinner”');
    expect([...section.querySelectorAll('li')].map((line) => line.textContent!.replace(/\s+/g, ' ').trim())).toEqual([
      expect.stringMatching(/^Cosima ?3×, last /),
      expect.stringMatching(/^A departed character ?1×, last /),
    ]);
    expect(section.textContent).not.toContain('also counts a wear');
    clearBody();

    section = await read({ ...answer, lastWornChat: null }, shared('set', 'Set', GENERAL, { componentItemIds: ['hat'] }));
    expect(section.textContent).toContain('in a chat since deleted');
    expect(section.textContent).toContain('Wearing this outfit also counts a wear for each garment it put on.');
    clearBody();

    const never = { wearCount: 0, firstWornAt: null, lastWornAt: null, lastWornChatId: null, wearers: [] };
    section = await read({ history: never, wearers: [], lastWornChat: null }, shared('hat', 'Straw Hat', GENERAL));
    expect(section.textContent).not.toContain('First worn');
  });
});
