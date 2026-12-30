import { TestBed } from '@angular/core/testing';
import { signal, type WritableSignal } from '@angular/core';

import { makeEmptyEquippedSlots, type EquippedSlots } from '@/lib/schemas/wardrobe.types';
import type { StagedGesture } from '@/lib/wardrobe/staged-live-outfits';

import { configureQueryTestBed, createTestQueryClient, inContext, jsonResponse } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { fittingRoom } from './fitting-room';
import { WORN_WAIT_MS, stagedLiveOutfits } from './staged-live-outfits';
import { BARE, BOOTS, HAT, RAMBLER, SHIRT, WORN as SHIRT_ON, garment, wardrobeFetch } from './wardrobe-fixtures';

// Pins the fitting room.

const WORN: EquippedSlots = { ...makeEmptyEquippedSlots(), top: ['dress'] };
const ROLLED_BACK: EquippedSlots = { ...makeEmptyEquippedSlots(), footwear: ['boots'] };
const ENTRY = {
  index: 1,
  slots: {
    footwear: [{ itemId: 'boots', archived: false, missing: false }],
    accessories: [{ itemId: 'gone', archived: false, missing: true }],
  },
};
const addScarf: StagedGesture = {
  mutate: (previous) => ({ ...previous, accessories: [...previous.accessories, 'scarf'] }),
  wornBundleIds: [],
};

const toasts = { success: vi.fn(), error: vi.fn() };
const confirm = vi.fn(async () => true);
let server: ReturnType<typeof wardrobeFetch>;

function configure(answers: Record<string, unknown> = {}) {
  server = wardrobeFetch(answers);
  vi.stubGlobal('fetch', server.fetchImpl);
  configureQueryTestBed(createTestQueryClient(), [{ provide: ToastService, useValue: toasts }]);
}

afterEach(() => {
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('staged Live outfits', () => {
  const EQUIP = 'POST /api/v1/chats/chat1?action=equip';
  const ROLLBACK = 'POST /api/v1/chats/chat1?action=wardrobe-rollback';
  let character: WritableSignal<string | null>;
  let worn: WritableSignal<EquippedSlots | undefined>;
  let loading: WritableSignal<boolean>;

  function setup(answers: Record<string, unknown> = {}, seeded: EquippedSlots | null = WORN) {
    configure({ [EQUIP]: { equippedSlots: ROLLED_BACK }, [ROLLBACK]: { restoredIndex: 1, skipped: [] }, ...answers });
    character = signal<string | null>('c1');
    worn = signal(seeded ?? undefined);
    loading = signal(false);
    const live = inContext(() =>
      stagedLiveOutfits({
        chatId: () => 'chat1',
        characterId: character,
        wornSlots: worn,
        wornLoading: loading,
        characterName: () => 'Bertie',
        requestConfirmation: confirm,
      }),
    );
    TestBed.tick();
    return live;
  }

  it('is clean when seeded, dirty after a gesture, and clean again when discarded', () => {
    const live = setup();
    expect(live.isDirty('c1')).toBe(false);
    live.apply(addScarf);
    expect(live.isDirty('c1')).toBe(true);
    live.discard('c1');
    TestBed.tick();
    expect(live.isDirty('c1')).toBe(false);
    expect(live.displaySlots()).toEqual(WORN);
  });

  it('does not lose what is staged to a later snapshot', () => {
    const live = setup();
    live.apply(addScarf);
    worn.set({ ...WORN, hair: ['ribbon'] });
    TestBed.tick();
    expect(live.displaySlots()).toEqual({ ...WORN, accessories: ['scarf'] });
  });

  it('stages an earlier outfit and sends nothing until Done, which rolls back', async () => {
    const live = setup();
    live.apply(addScarf);
    live.stageRollback(ENTRY);
    expect(live.displaySlots()).toEqual(ROLLED_BACK);
    expect(live.stagedRollbackIndex('c1')).toBe(1);
    expect(server.writes()).toEqual([]);
    expect(await live.flush()).toBe(true);
    expect(server.writes().map(({ url, body }) => [url.split('=')[1], body])).toEqual([
      ['wardrobe-rollback', { characterId: 'c1', index: 1 }],
    ]);
    expect(live.stagedRollbackIndex('c1')).toBeNull();
    expect(toasts.success).not.toHaveBeenCalled();
  });

  it('says what a return could not put back on, and keeps a refused one staged', async () => {
    const live = setup({
      [ROLLBACK]: { restoredIndex: 1, skipped: [{ itemId: 'gone', title: 'Lost Glove', reason: 'missing' }] },
    });
    live.stageRollback(ENTRY);
    await live.flush();
    expect(toasts.success).toHaveBeenCalledWith('Back in outfit 1. 1 item could not be put back on: Lost Glove');
    TestBed.resetTestingModule();

    const refused = setup({ [ROLLBACK]: () => jsonResponse({ error: 'No such outfit' }, 404) });
    refused.stageRollback(ENTRY);
    expect(await refused.flush()).toBe(false);
    expect(toasts.error).toHaveBeenCalledWith('No such outfit');
    expect(refused.stagedRollbackIndex('c1')).toBe(1);
  });

  it('sends a return that was edited afterwards as an ordinary outfit', async () => {
    const live = setup();
    live.stageRollback(ENTRY);
    live.apply(addScarf);
    expect(live.stagedRollbackIndex('c1')).toBeNull();
    await live.flush();
    expect(server.writes().map(({ body }) => body)).toEqual([
      { characterId: 'c1', mode: 'set_all', slots: { ...ROLLED_BACK, accessories: ['scarf'] } },
    ]);
  });

  it('has nothing to send once a return is discarded', async () => {
    const live = setup();
    live.stageRollback(ENTRY);
    live.discard('c1');
    TestBed.tick();
    expect(live.displaySlots()).toEqual(WORN);
    expect(live.stagedRollbackIndex('c1')).toBeNull();
    expect(await live.flush()).toBe(true);
    expect(server.writes()).toEqual([]);
  });

  it('replays a gesture made before the snapshot onto the real outfit', async () => {
    const live = setup({}, null);
    live.apply(addScarf);
    expect(live.displaySlots()).toEqual({ ...makeEmptyEquippedSlots(), accessories: ['scarf'] });
    worn.set(WORN);
    TestBed.tick();
    expect(live.displaySlots()).toEqual({ ...WORN, accessories: ['scarf'] });
  });

  it('asks before letting go of edits whose snapshot never came', async () => {
    const live = setup({}, null);
    live.apply(addScarf);
    confirm.mockResolvedValueOnce(false);
    expect(await live.flush()).toBe(false);
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ body: expect.stringContaining('Bertie'), confirmLabel: 'Discard changes' }),
    );
    expect(await live.flush()).toBe(true);
    expect(server.writes()).toEqual([]);
  });

  it('waits at Done for a snapshot still on its way, and saves onto it without asking', async () => {
    const live = setup({}, null);
    loading.set(true);
    live.apply(addScarf);
    const flushed = live.flush();
    await Promise.resolve();
    expect(confirm).not.toHaveBeenCalled();
    worn.set(WORN);
    loading.set(false);
    TestBed.tick();
    expect(await flushed).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(server.writes().map(({ body }) => body)).toEqual([
      { characterId: 'c1', mode: 'set_all', slots: { ...WORN, accessories: ['scarf'] } },
    ]);
  });

  it('asks once a read that was waited for fails, or takes too long', async () => {
    const failed = setup({}, null);
    loading.set(true);
    failed.apply(addScarf);
    const afterFailure = failed.flush();
    loading.set(false);
    TestBed.tick();
    expect(await afterFailure).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(1);
    TestBed.resetTestingModule();

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const slow = setup({}, null);
      loading.set(true);
      slow.apply(addScarf);
      const afterWait = slow.flush();
      await vi.advanceTimersByTimeAsync(WORN_WAIT_MS - 1);
      expect(confirm).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(await afterWait).toBe(true);
      expect(confirm).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
    expect(server.writes()).toEqual([]);
  });

  it('seeds a character staged before the snapshot and since left for another', async () => {
    const live = setup({}, null);
    live.apply(addScarf);
    character.set('c2');
    TestBed.tick();
    worn.set(WORN);
    TestBed.tick();
    expect(await live.flush()).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(server.writes().map(({ body }) => body)).toEqual([
      { characterId: 'c1', mode: 'set_all', slots: { ...WORN, accessories: ['scarf'] } },
    ]);
  });

  it('keeps each character’s staging, and sends one outfit apiece', async () => {
    const live = setup();
    live.apply(addScarf);
    character.set('c2');
    TestBed.tick();
    live.apply({ mutate: (previous) => ({ ...previous, hair: ['ribbon'] }), wornBundleIds: ['set'] });
    await live.flush();
    expect(server.writes().map(({ body }) => body)).toEqual([
      { characterId: 'c1', mode: 'set_all', slots: { ...WORN, accessories: ['scarf'] } },
      { characterId: 'c2', mode: 'set_all', slots: { ...WORN, hair: ['ribbon'] }, wornBundleIds: ['set'] },
    ]);
    expect(live.isDirty('c1') || live.isDirty('c2')).toBe(false);
  });
});

describe('the fitting room', () => {
  const DEFAULT_SHIRT = { ...SHIRT, isDefault: true };

  function setup(chat: string | null, wornSlots?: EquippedSlots | (() => EquippedSlots | undefined), items = [DEFAULT_SHIRT, HAT, garment('b', 'Boots')], reachable: () => typeof items = () => items, reachableReady = () => true) {
    configure({ 'POST /api/v1/chats/chat1?action=equip': { equippedSlots: SHIRT_ON } });
    const room = inContext(() =>
      fittingRoom({
        chatId: () => chat,
        characterId: () => 'c1',
        wornSlots: typeof wornSlots === 'function' ? wornSlots : () => wornSlots,
        items: () => items,
        reachable,
        reachableReady,
        requestConfirmation: confirm,
      }),
    );
    TestBed.tick();
    return room;
  }

  it('starts from the defaults out of a chat, and from what is worn in one', () => {
    expect(setup(null).slots()).toEqual(SHIRT_ON);
    TestBed.resetTestingModule();
    expect(setup('chat1', WORN).slots()).toEqual(WORN);
  });

  it('keeps what was tried before the worn outfit arrived, and will not wear it until then', async () => {
    const worn = signal<EquippedSlots | undefined>(undefined);
    const room = setup('chat1', worn);
    room.apply(addScarf);
    expect(room.ready()).toBe(false);
    expect(await room.wear()).toBe(false);
    expect(server.writes()).toEqual([]);
    worn.set(WORN);
    TestBed.tick();
    expect(room.ready()).toBe(true);
    expect(room.slots()).toEqual({ ...WORN, accessories: ['scarf'] });
  });

  it('leaves off a default outfit whose pieces are all archived, once that can be told', async () => {
    const outfit = { ...RAMBLER, isDefault: true };
    const everything = [outfit, ...[HAT, BOOTS].map((item) => ({ ...item, archivedAt: '2026-01-01' }))];
    const read = signal(false);
    const room = setup(null, undefined, [DEFAULT_SHIRT, outfit], () => (read() ? everything : []), read);
    expect(room.slots()).toEqual(BARE);
    read.set(true);
    TestBed.tick();
    expect(room.slots()).toEqual(SHIRT_ON);
    await room.clearAll();
    await room.resetToDefaults();
    expect(room.slots()).toEqual(SHIRT_ON);
  });

  it('asks before a reset throws work away, and not when there is none', async () => {
    const room = setup(null);
    await room.resetToDefaults();
    expect(confirm).not.toHaveBeenCalled();
    room.apply(addScarf);
    expect(room.componentIds()).toEqual(['shirt', 'scarf']);
    confirm.mockResolvedValueOnce(false);
    await room.clearAll();
    expect(room.componentIds()).toEqual(['shirt', 'scarf']);
    await room.clearAll();
    expect(room.componentIds()).toEqual([]);
  });

  it('tries the composition on whole, crediting the outfits put on in it', async () => {
    const room = setup('chat1', SHIRT_ON);
    room.apply({ mutate: (previous) => ({ ...previous, accessories: ['hat'], footwear: ['boots'] }), wornBundleIds: [RAMBLER.id] });
    expect(await room.wear()).toBe(true);
    expect(server.writes()[0].body).toEqual({
      characterId: 'c1',
      mode: 'set_all',
      slots: { ...SHIRT_ON, accessories: ['hat'], footwear: ['boots'] },
      wornBundleIds: ['rambler'],
    });
    expect(toasts.success).toHaveBeenCalledWith('Worn!');
    await room.resetToWorn();
    expect(room.slots()).toEqual(SHIRT_ON);
  });
});
