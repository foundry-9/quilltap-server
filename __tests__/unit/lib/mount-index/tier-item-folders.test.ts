/**
 * The one list of item folders (#1164).
 *
 * Search & Replace and the conversion's album re-file both ask it. This fails
 * when either stops asking, or keeps a list of its own beside it.
 */

import fs from 'fs';
import path from 'path';

import { fixedFolderOf, isStateFolderPath, itemFolderFamilyOf } from '@/lib/mount-index/tier-item-folders';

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

describe('the folders of code and state', () => {
  it('are Tools/ and Themes/, and what is under them', () => {
    expect(isStateFolderPath('Tools')).toBe(true);
    expect(isStateFolderPath('tools/dice.json')).toBe(true);
    expect(isStateFolderPath('Themes/abc/theme.json')).toBe(true);
    expect(isStateFolderPath('notes/Tools/dice.json')).toBe(false);
    expect(isStateFolderPath('Atlas/Old Town.md')).toBe(false);
  });

  it('are fixed folders with the families\' own', () => {
    expect(fixedFolderOf('Tools')).toBe('state');
    expect(fixedFolderOf('Themes/abc')).toBe('state');
    expect(fixedFolderOf('Atlas/coast')).toBe('atlas');
    expect(fixedFolderOf('kept/maps')).toBeNull();
    expect(fixedFolderOf('photos')).toBeNull();
  });
});

describe('the callers that need to know a fixed folder', () => {
  const callers: Array<[string, string]> = [
    ['lib/search-replace/global/store-documents.ts', 'itemFolderFamilyOf('],
    ['lib/mount-index/store-admin.ts', 'fixedFolderOf('],
  ];

  it.each(callers)('%s asks the one list, and names no fixed folder itself', (file, asks) => {
    const text = read(file);
    expect(text).toContain(asks);
    expect(text).not.toMatch(
      /\b(ATLAS_FOLDER|INVENTORY_FOLDER|DISGUISES_FOLDER|MAIL_FOLDER|SCENARIOS_FOLDER|CHARACTER_WARDROBE_FOLDER|TOOLS_FOLDER|THEME_DRAFTS_FOLDER)\b/,
    );
  });
});
