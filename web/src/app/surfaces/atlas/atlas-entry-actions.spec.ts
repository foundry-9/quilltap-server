import { TestBed } from '@angular/core/testing';

import { configureQueryTestBed, createTestQueryClient, inContext } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { atlasEntryActions } from './atlas-entry-actions';
import { CONVERTIBLE, PROJECT, atlasFetch, entry, refusal } from './atlas-fixtures';

const toasts = { success: vi.fn(), error: vi.fn() };
const confirm = vi.fn(async (_options: { body: string; confirmLabel: string; tone?: string }) => true);

function make(answers: Record<string, unknown> = {}) {
  const server = atlasFetch(answers);
  vi.stubGlobal('fetch', server.fetchImpl);
  configureQueryTestBed(createTestQueryClient(), [{ provide: ToastService, useValue: toasts }]);
  const actions = inContext(() => atlasEntryActions({ container: () => ({ scope: 'character', id: 'c1' }), requestConfirmation: confirm }));
  return { actions, writes: server.writes };
}

afterEach(() => {
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('atlasEntryActions', () => {
  it('a delete asks first, then addresses the entry at its own tier', async () => {
    const { actions, writes } = make();
    const lent = entry('lent', { name: 'The Yacht', origin: PROJECT });
    confirm.mockResolvedValueOnce(false);
    await actions.remove(lent);
    expect(writes()).toEqual([]);
    await actions.remove(lent);
    expect(confirm).toHaveBeenLastCalledWith({
      body: 'Strike "The Yacht" from the Atlas? Its pictures go with it, and nobody will be told of it again.',
      confirmLabel: 'Delete entry',
      tone: 'danger',
    });
    expect(writes()[0]).toMatchObject({ url: '/api/v1/projects/p1/atlas/lent', method: 'DELETE' });
    expect(toasts.success).toHaveBeenCalledWith('"The Yacht" has been struck from the Atlas');
  });

  it('archives, restores and duplicates, and says why it could not', async () => {
    const { actions, writes } = make({
      'POST /api/v1/atlas?action=duplicate': { entry: entry('two', { name: 'Convertible (2)' }) },
    });
    await actions.toggleArchived(CONVERTIBLE);
    expect(writes()[0]).toMatchObject({ url: '/api/v1/atlas/car', method: 'PUT', body: { archived: true } });
    expect(toasts.success).toHaveBeenLastCalledWith('"Convertible" is folded away');
    await actions.toggleArchived({ ...CONVERTIBLE, archivedAt: '2026-11-11T00:00:00.000Z' });
    expect(writes()[1].body).toEqual({ archived: false });
    expect(toasts.success).toHaveBeenLastCalledWith('"Convertible" is back on the map');
    await actions.duplicate(CONVERTIBLE);
    expect(writes()[2].body).toEqual({ entryId: 'car' });
    expect(toasts.success).toHaveBeenLastCalledWith('"Convertible (2)" is inked beside the original');
  });

  it('words a refusal', async () => {
    const { actions } = make({ 'PUT /api/v1/atlas/car': () => refusal('taken', 'NAME_TAKEN', { name: 'Convertible' }) });
    await actions.toggleArchived(CONVERTIBLE);
    expect(toasts.error.mock.calls[0][0]).toContain('An entry called "Convertible" is already filed in this atlas.');
  });

  it('the wizard’s draft opens the editor in the wizard’s folder, and either overlay holds the dialog open', () => {
    const { actions } = make();
    actions.openLoreWizard('Vehicles');
    expect(actions.overlayOpen()).toBe(true);
    const draft = { name: 'Yacht', aliases: [], graphicPrompt: null, knowledge: null };
    actions.openCreateFromDraft(draft);
    expect(actions.loreWizard()).toBeNull();
    expect(actions.editor()).toEqual({ kind: 'create', folder: 'Vehicles', draft });
    actions.closeEditor();
    expect(actions.overlayOpen()).toBe(false);
    actions.openLorebookImport({ kind: 'file' });
    expect(actions.overlayOpen()).toBe(true);
    actions.closeLorebookImport();
    expect(actions.overlayOpen()).toBe(false);
  });

  it('opens a picture only where there is one', () => {
    const { actions } = make();
    actions.openImage(entry('bare'));
    expect(actions.imageView()).toBeNull();
    actions.openImage(CONVERTIBLE);
    expect(actions.imageView()).toEqual({ item: CONVERTIBLE, container: { scope: 'general', id: null } });
  });
});
