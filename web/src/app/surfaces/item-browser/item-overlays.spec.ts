import { signal } from '@angular/core';

import { itemOverlays } from './item-overlays';

describe('itemOverlays', () => {
  it('opens and closes each overlay, ignores an empty selection, and counts the extra', () => {
    const extra = signal(false);
    const overlays = itemOverlays<{ id: string }, { kind: 'edit' }>(extra);
    expect(overlays.overlayOpen()).toBe(false);
    overlays.openFolderPicker([]);
    expect(overlays.folderPicker()).toBeNull();
    overlays.openFolderPicker([{ id: 'a' }], 'copy');
    expect(overlays.folderPicker()).toEqual({ items: [{ id: 'a' }], mode: 'copy' });
    expect(overlays.overlayOpen()).toBe(true);
    overlays.closeFolderPicker();
    overlays.openTransfer({ id: 'a' }, 'move');
    expect(overlays.transfer()).toEqual({ item: { id: 'a' }, mode: 'move' });
    overlays.closeTransfer();
    overlays.openEditorWith({ kind: 'edit' });
    expect(overlays.editor()).toEqual({ kind: 'edit' });
    overlays.closeEditor();
    overlays.openImageView({ item: { id: 'a' }, container: { scope: 'general', id: null } });
    expect(overlays.overlayOpen()).toBe(true);
    overlays.closeImage();
    expect(overlays.overlayOpen()).toBe(false);
    extra.set(true);
    expect(overlays.overlayOpen()).toBe(true);
  });
});
