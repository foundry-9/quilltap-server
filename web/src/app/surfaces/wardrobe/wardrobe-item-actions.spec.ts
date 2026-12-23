import { TestBed } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';
import type { TierItem } from '@/lib/ui/wardrobe/tier-item.types';
import type { WardrobeContainer } from '@/lib/wardrobe/wardrobe-container';

import { configureQueryTestBed, createTestQueryClient, inContext, jsonResponse } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { PROJECT, SHIRT, garment, shared, wardrobeFetch } from './wardrobe-fixtures';
import { wardrobeItemActions } from './wardrobe-item-actions';

// Mirrors the write half of
// `__tests__/unit/components/wardrobe/wardrobe-pronoun-guidance-menu.test.tsx`;
// the menu itself is `wardrobe-item-row.spec.ts`.

const HERS: WardrobeContainer = { scope: 'character', id: 'c1' };
const OVERALLS = garment('overalls', 'Denim Overalls');
const FLANNEL = garment('flannel', 'Plaid Flannel', { pronounGuidance: ['he', 'she'] });
const BANDANA = garment('bandana', 'Red Bandana', { pronounGuidance: ['she'] });
const CAPE = shared('cape', 'Project Cape', PROJECT);
const ROMP = garment('romp', 'Orchard Romp', { componentItemIds: ['overalls', 'flannel', 'bandana'] });
const MATCHED = garment('matched', 'Matched Set', { componentItemIds: ['flannel', 'bandana'] });
const TRAVELLER = garment('traveller', 'Travelling Rig', { componentItemIds: ['overalls', 'cape'] });
const POOL = [OVERALLS, FLANNEL, BANDANA, CAPE, ROMP, MATCHED, TRAVELLER];
const ADD_SHE = { op: 'add', subject: 'she' } as const;

const toasts = { success: vi.fn(), error: vi.fn() };
const confirm = vi.fn(async () => true);
let server: ReturnType<typeof wardrobeFetch>;
let queryClient: QueryClient;

function setup(answers: Record<string, unknown> = {}, container: WardrobeContainer = HERS, chat: string | null = null) {
  server = wardrobeFetch(answers);
  vi.stubGlobal('fetch', server.fetchImpl);
  queryClient = createTestQueryClient();
  configureQueryTestBed(queryClient, [{ provide: ToastService, useValue: toasts }]);
  return inContext(() =>
    wardrobeItemActions({ container: () => container, chatId: () => chat, requestConfirmation: confirm }),
  );
}
const written = () => server.writes().map(({ method, url, body }) => [method, url, body]);

afterEach(() => {
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('the wardrobe’s row actions', () => {
  it('write a borrowed item where it hangs, and any item of a shared wardrobe there', async () => {
    const hers = setup();
    await hers.toggleDefault(CAPE);
    await hers.toggleArchived(SHIRT);
    expect(written()).toEqual([
      ['PUT', '/api/v1/projects/p1/wardrobe/cape', { isDefault: true }],
      ['PUT', '/api/v1/characters/c1/wardrobe/shirt', { archived: true }],
    ]);
    TestBed.resetTestingModule();
    const general = setup({}, { scope: 'general', id: null });
    await general.toggleArchived({ ...CAPE, archivedAt: '2026-01-01' });
    expect(written()).toEqual([['PUT', '/api/v1/wardrobe/cape', { archived: false }]]);
  });

  it('refresh the lists and folders and, in a chat, what is worn', async () => {
    const actions = setup({}, HERS, 'chat1');
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    await actions.toggleArchived(SHIRT);
    expect(invalidate.mock.calls.map(([filters]) => filters!.queryKey)).toEqual([
      queryKeys.wardrobe.lists,
      queryKeys.wardrobe.folderLists,
      queryKeys.wardrobe.outfit('chat1'),
    ]);
  });

  it('delete only when told to, and duplicate in place', async () => {
    const actions = setup();
    confirm.mockResolvedValueOnce(false);
    await actions.remove(SHIRT);
    expect(server.writes()).toEqual([]);
    await actions.remove(SHIRT);
    expect(confirm).toHaveBeenLastCalledWith({
      body: 'Delete "Linen Shirt"? This cannot be undone.',
      confirmLabel: 'Delete item',
      tone: 'danger',
    });
    await actions.duplicate(SHIRT);
    expect(written()).toEqual([
      ['DELETE', '/api/v1/characters/c1/wardrobe/shirt', undefined],
      ['POST', '/api/v1/characters/c1/wardrobe?action=duplicate', { itemId: 'shirt' }],
    ]);
    expect(toasts.success.mock.calls.flat()).toEqual(['Deleted "Linen Shirt"', 'Duplicated "Linen Shirt"']);
  });

  it('report a refusal in the server’s words', async () => {
    const actions = setup({ 'DELETE /api/v1/characters/c1/wardrobe/shirt': () => jsonResponse({ error: 'Worn by a set' }, 409) });
    await actions.remove(SHIRT);
    expect(toasts.error).toHaveBeenCalledWith('Worn by a set');
    expect(toasts.success).not.toHaveBeenCalled();
  });

  it('draw a picture once at a time for each item', async () => {
    let paint!: () => void;
    const easel = new Promise<void>((resolve) => (paint = resolve));
    const actions = setup({
      'POST /api/v1/wardrobe/shirt/images': async () => (await easel, { rerouted: true, image: { fileId: 'f1' } }),
    });
    const address = () => server.writes().map(({ url }) => url);
    const drawing = actions.generateImage(SHIRT);
    expect(actions.generatingImageIds()).toEqual(new Set(['shirt']));
    await actions.generateImage(SHIRT);
    expect(address()).toHaveLength(1);
    paint();
    await drawing;
    expect(actions.generatingImageIds().size).toBe(0);
  });

  it('open a picture only where there is one', () => {
    const actions = setup();
    actions.openImage(CAPE);
    expect(actions.imageView()).toBeNull();
    actions.openImage({ ...CAPE, imageFileId: 'f1' });
    expect(actions.imageView()!.container).toEqual({ scope: 'project', id: 'p1' });
    expect(actions.overlayOpen()).toBe(true);
  });

  describe('pronoun guidance', () => {
    const GUIDE = 'POST /api/v1/characters/c1/wardrobe?action=pronoun-guidance';
    const settled = () => vi.waitFor(() => expect(toasts.success).toHaveBeenCalled());

    it('writes a garment’s change at once', async () => {
      const actions = setup({ [GUIDE]: { items: [], componentsChanged: 0 } });
      actions.requestPronounGuidance(OVERALLS, ADD_SHE, { pool: POOL });
      await settled();
      expect(actions.guidancePrompt()).toBeNull();
      expect(written()[0][2]).toEqual({ itemIds: ['overalls'], change: ADD_SHE, components: 'none' });
    });

    it('says so when the list will now drop the item', async () => {
      const actions = setup({ [GUIDE]: { items: [] } });
      const shows = (item: { pronounGuidance?: readonly string[] | null }) =>
        !item.pronounGuidance?.length || item.pronounGuidance.includes('he');
      actions.requestPronounGuidance(OVERALLS, ADD_SHE, { pool: POOL, shows });
      await settled();
      const [plain] = toasts.success.mock.calls[0] as string[];
      toasts.success.mockClear();
      actions.requestPronounGuidance(OVERALLS, { op: 'add', subject: 'he' }, { pool: POOL, shows });
      await settled();
      expect(plain.length).toBeGreaterThan((toasts.success.mock.calls[0] as string[])[0].length);
    });

    it('asks about an outfit’s pieces, counting only those that would change', async () => {
      const actions = setup({ [GUIDE]: { items: [], componentsChanged: 1 } });
      actions.requestPronounGuidance(ROMP, ADD_SHE, { pool: POOL });
      expect(actions.guidancePrompt()).toMatchObject({ changing: 1, elsewhere: 0 });
      expect(actions.overlayOpen()).toBe(true);
      actions.answerGuidancePrompt('apply');
      await settled();
      expect(written()[0][2]).toEqual({ itemIds: ['romp'], change: ADD_SHE, components: 'apply' });
      expect(actions.overlayOpen()).toBe(false);
    });

    it('writes nothing on Cancel, and only the outfit when told so', async () => {
      const actions = setup({ [GUIDE]: { items: [] } });
      actions.requestPronounGuidance(ROMP, ADD_SHE, { pool: POOL });
      actions.answerGuidancePrompt(null);
      expect(server.writes()).toEqual([]);
      actions.requestPronounGuidance(ROMP, ADD_SHE, { pool: POOL });
      actions.answerGuidancePrompt('none');
      await settled();
      expect(written()[0][2]).toMatchObject({ components: 'none' });
    });

    it('does not ask when no piece would change, and counts one elsewhere apart', async () => {
      const actions = setup({ [GUIDE]: { items: [] } });
      actions.requestPronounGuidance(MATCHED as TierItem, ADD_SHE, { pool: POOL });
      expect(actions.guidancePrompt()).toBeNull();
      await settled();
      actions.requestPronounGuidance(TRAVELLER, ADD_SHE, { pool: POOL });
      expect(actions.guidancePrompt()).toMatchObject({ changing: 1, elsewhere: 1 });
    });
  });
});
