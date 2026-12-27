/**
 * The one list of item folders (#1164).
 *
 * Search & Replace and the conversion's album re-file both ask it. This fails
 * when either stops asking, or keeps a list of its own beside it.
 */

import fs from 'fs';
import path from 'path';

import { itemFolderFamilyOf } from '@/lib/mount-index/tier-item-folders';

const ROOT = path.resolve(__dirname, '../../../..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

describe('itemFolderFamilyOf', () => {
  it('names the family of a path at or under an item folder, by the store\'s fold', () => {
    expect(itemFolderFamilyOf('Atlas')).toBe('atlas');
    expect(itemFolderFamilyOf('atlas/Old Town.md')).toBe('atlas');
    expect(itemFolderFamilyOf('Atlas/images/abc/view.png')).toBe('atlas');
    expect(itemFolderFamilyOf('WARDROBE/Coats')).toBe('wardrobe');
    expect(itemFolderFamilyOf('Inventory/lamp.json')).toBe('inventory');
    expect(itemFolderFamilyOf('Disguises/The Stranger.md')).toBe('disguises');
    expect(itemFolderFamilyOf('Mail/2026-01-01 letter.md')).toBe('mail');
    expect(itemFolderFamilyOf('./Scenarios/Arrival.md')).toBe('scenarios');
  });

  it('answers null for any other path', () => {
    expect(itemFolderFamilyOf('')).toBeNull();
    expect(itemFolderFamilyOf('notes/Atlas/Old Town.md')).toBeNull();
    expect(itemFolderFamilyOf('Atlas of the coast/map.md')).toBeNull();
    expect(itemFolderFamilyOf('photos/quay.png')).toBeNull();
  });
});

describe('the callers that need to know an item folder', () => {
  const callers = ['lib/search-replace/global/store-documents.ts', 'lib/mount-index/store-admin.ts'];

  it.each(callers)('%s asks the one list, and names no item folder itself', (file) => {
    const text = read(file);
    expect(text).toContain('itemFolderFamilyOf(');
    expect(text).not.toMatch(/\b(ATLAS_FOLDER|INVENTORY_FOLDER|DISGUISES_FOLDER|MAIL_FOLDER|SCENARIOS_FOLDER|CHARACTER_WARDROBE_FOLDER)\b/);
  });
});
