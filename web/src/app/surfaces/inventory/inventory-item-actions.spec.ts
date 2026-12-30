import { TestBed } from '@angular/core/testing';

import { configureQueryTestBed, createTestQueryClient, inContext, jsonResponse } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { BOW, LAMP, inventoryFetch, refusal, thing } from './inventory-fixtures';
import { describeInventoryRefusal, inventoryItemActions } from './inventory-item-actions';
import { InventoryRequestError } from '@/lib/inventory/request';


const toasts = { success: vi.fn(), error: vi.fn() };
const confirm = vi.fn(async (_options: { body: string; confirmLabel: string; tone?: string }) => true);
const alert = vi.fn(async () => undefined);

function make(answers: Record<string, unknown> = {}) {
  const server = inventoryFetch(answers);
  vi.stubGlobal('fetch', server.fetchImpl);
  configureQueryTestBed(createTestQueryClient(), [{ provide: ToastService, useValue: toasts }]);
  const actions = inContext(() =>
    inventoryItemActions({ container: () => ({ scope: 'character', id: 'c1' }), requestConfirmation: confirm, requestAlert: alert }),
  );
  return { actions, writes: server.writes };
}

const BOW_URL = '/api/v1/projects/p1/inventory/bow';

afterEach(() => {
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  confirm.mockImplementation(async () => true);
});

describe('inventoryItemActions', () => {
  it('detach warns that later archetype edits will not reach it', async () => {
    const { actions, writes } = make({ 'PUT /api/v1/characters/c1/inventory/copy': { item: LAMP } });
    await actions.detach(thing('copy', { parentId: 'bow', parentName: 'Magic bow' }));
    expect(confirm.mock.calls[0][0]).toMatchObject({ confirmLabel: 'Detach' });
    expect(confirm.mock.calls[0][0].body).toContain('stop following "Magic bow"');
    expect(writes()[0].url).toBe('/api/v1/characters/c1/inventory/copy?action=detach');
    expect(toasts.success).toHaveBeenCalledWith('"copy" now stands on its own');
  });

  it('a delete asks first, then addresses the object at its own tier', async () => {
    const { actions, writes } = make();
    confirm.mockResolvedValueOnce(false);
    await actions.remove(BOW);
    expect(writes()).toEqual([]);
    await actions.remove(BOW);
    expect(confirm).toHaveBeenLastCalledWith({
      body: 'Delete "magic bow"? Its pictures go with it, and it cannot be undone.',
      confirmLabel: 'Delete object',
      tone: 'danger',
    });
    expect(writes()[0]).toMatchObject({ url: BOW_URL, method: 'DELETE' });
    expect(toasts.success).toHaveBeenCalledWith('"magic bow" is gone from the table');
  });

  it('an archetype in use names the count and holders, then detaches all and deletes', async () => {
    const { actions, writes } = make({
      [`DELETE ${BOW_URL}`]: () =>
        refusal('in use', 'ARCHETYPE_IN_USE', { dependents: 2, holders: [{ ownerName: 'Bertram' }, { ownerName: null }] }),
      [`DELETE ${BOW_URL}?force=true`]: { success: true },
    });
    await actions.remove(BOW);
    expect(confirm).toHaveBeenLastCalledWith({
      body: '2 objects derive from "magic bow" (held by Bertram, somewhere). Detach them all — each keeps its current values and stands on its own — and delete the archetype?',
      confirmLabel: 'Detach all and delete',
      tone: 'danger',
    });
    expect(alert).not.toHaveBeenCalled();
    expect(writes().map((write) => write.url)).toEqual([BOW_URL, `${BOW_URL}?force=true`]);
    expect(toasts.success).toHaveBeenCalledWith('"magic bow" is gone; 2 objects now stand on their own');
  });

  it('an archetype in use stays when that is declined', async () => {
    const { actions, writes } = make({
      [`DELETE ${BOW_URL}`]: () => refusal('in use', 'ARCHETYPE_IN_USE', { dependents: 1, holders: [] }),
    });
    confirm.mockImplementation(async (options) => options.confirmLabel !== 'Detach all and delete');
    await actions.remove(BOW);
    expect(writes()).toHaveLength(1);
  });

  it('archived holders block the delete, by name', async () => {
    const { actions, writes } = make({
      [`DELETE ${BOW_URL}`]: () => refusal('sealed', 'ARCHIVED_DEPENDENTS', { characters: [{ name: 'Old Wilfred' }, {}] }),
    });
    await actions.remove(BOW);
    expect(alert).toHaveBeenCalledWith(
      '"magic bow" cannot be deleted while archived characters hold instances of it: Old Wilfred, an archived character. Their vaults are sealed; restore them first.',
      ['Understood'],
    );
    expect(writes()).toHaveLength(1);
  });

  it('stars and unstars quietly, and words a failure', async () => {
    const { actions, writes } = make({
      'PUT /api/v1/characters/c1/inventory/lamp': { item: LAMP },
      'PUT /api/v1/characters/c1/inventory/old': () => jsonResponse({}, 500),
    });
    await actions.toggleStarred(LAMP);
    expect(writes()[0].body).toEqual({ starred: true });
    await actions.toggleStarred({ ...LAMP, starred: true });
    expect(writes()[1].body).toEqual({ starred: false });
    expect(toasts.success).not.toHaveBeenCalled();
    await actions.toggleStarred(thing('old'));
    expect(toasts.error).toHaveBeenCalledWith('The Inventory would not oblige');
  });

  it('archives, restores and duplicates, and words a failure', async () => {
    const { actions, writes } = make({
      'PUT /api/v1/characters/c1/inventory/lamp': { item: LAMP },
      'POST /api/v1/characters/c1/inventory?action=duplicate': { item: thing('lamp-2', { title: 'Lantern (copy)' }) },
      'PUT /api/v1/characters/c1/inventory/old': () => jsonResponse({}, 500),
    });
    await actions.toggleArchived(LAMP);
    expect(writes()[0].body).toEqual({ archived: true });
    expect(toasts.success).toHaveBeenCalledWith('"lantern" is put away');
    await actions.duplicate(LAMP);
    expect(writes()[1].body).toEqual({ itemId: 'lamp' });
    expect(toasts.success).toHaveBeenCalledWith('"Lantern (copy)" is laid beside the original');
    await actions.toggleArchived(thing('old', { archivedAt: '2026-01-01' }));
    expect(writes()[2].body).toEqual({ archived: false });
    expect(toasts.error).toHaveBeenCalledWith('The Inventory would not oblige');
  });

  it('counts the instantiate picker among the open overlays', () => {
    const { actions } = make();
    expect(actions.overlayOpen()).toBe(false);
    actions.openInstantiateArchetype(BOW);
    expect(actions.overlayOpen()).toBe(true);
    actions.closeInstantiate();
    expect(actions.overlayOpen()).toBe(false);
  });
});

describe('describeInventoryRefusal', () => {
  const refused = (code: string, details: Record<string, unknown>, message = 'x') =>
    describeInventoryRefusal(new InventoryRequestError(message, 409, code, details), '');

  it('says each coded refusal in words, never in ids', () => {
    expect(refused('CAP_EXCEEDED', { itemName: 'ring', cap: 2 })).toBe(
      '"ring" can be carried at most 2 at a time — set one down before taking up another.',
    );
    expect(refused('NOT_COPYABLE', { itemIds: ['a1'] })).toMatch(/^That object is one of a kind/);
    expect(refused('NOT_COPYABLE', { itemIds: ['a1', 'b2'] })).toMatch(/^2 of those objects/);
    expect(refused('TITLE_SHADOW', {}, 'one\n two')).toBe('one; two');
  });
});
