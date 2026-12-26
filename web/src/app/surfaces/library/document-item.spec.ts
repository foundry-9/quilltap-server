import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { LibraryEntry } from '@/lib/library/source';

import { clearBody, pressKey, settle } from '../../testing/dom';
import { IMAGES_HIDDEN } from '../../ui/avatar';
import { DocumentRow } from './document-row';
import { DocumentTile } from './document-tile';

const ENTRY = {
  id: 'link-1',
  mountPointId: 'mp-1',
  relativePath: 'drafts/hat.webp',
  fileName: 'hat.webp',
  folder: 'drafts',
  fileType: 'blob',
  originalMimeType: 'image/webp',
  fileSizeBytes: 2048,
  lastModified: '2026-11-02T12:00:00.000Z',
} as LibraryEntry;

function show(component: typeof DocumentTile | typeof DocumentRow, hidden: boolean, more: Record<string, unknown> = {}) {
  TestBed.configureTestingModule({ providers: [{ provide: IMAGES_HIDDEN, useValue: () => hidden }] });
  const fixture = TestBed.createComponent<DocumentTile | DocumentRow>(component);
  for (const [name, value] of Object.entries({ entry: ENTRY, actions: ['open'], rename: async () => true, ...more })) fixture.componentRef.setInput(name, value);
  fixture.detectChanges();
  return fixture;
}

const draw = (...args: Parameters<typeof show>) => show(...args).nativeElement as HTMLElement;

describe('a file in the Library', () => {
  it('shows the picture on its tile, and a stand-in naming it while images are hidden', () => {
    expect(draw(DocumentTile, false).querySelector('img')!.getAttribute('src')).toContain('drafts/hat.webp');
    TestBed.resetTestingModule();
    const hidden = draw(DocumentTile, true);
    expect(hidden.querySelector('img')).toBeNull();
    expect(hidden.querySelector('[role="img"]')!.getAttribute('aria-label')).toBe('Image hidden: hat.webp');
  });

  it('shows no thumbnail in its row while images are hidden', () => {
    expect(draw(DocumentRow, false).querySelector('img')).not.toBeNull();
    TestBed.resetTestingModule();
    expect(draw(DocumentRow, true).querySelector('img')).toBeNull();
  });

  it('says how a roll is used in place of its folder', () => {
    const roll = { isPortrait: true, inAlbum: true, albumLinkId: 'a', usedInChatCount: 2 };
    const text = draw(DocumentTile, false, { entry: { ...ENTRY, roll }, showFolder: true }).textContent!;
    expect(text).toMatch(/portrait/i);
    expect(text).toContain('2');
    expect(text).not.toContain('drafts');
  });

  it.each([
    ['row', DocumentRow],
    ['tile', DocumentTile],
  ])('sends one rename from its %s when the box is left before the answer, and can try again if it is refused', async (_where, component) => {
    const answers: ((renamed: boolean) => void)[] = [];
    const rename = vi.fn((_entry: LibraryEntry, _name: string) => new Promise<boolean>((resolve) => answers.push(resolve)));
    const fixture = show(component, true, { actions: ['open', 'rename'], rename });
    const element = fixture.nativeElement as HTMLElement;
    const box = () => element.querySelector<HTMLInputElement>('input[aria-label="Rename hat.webp"]');

    element.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.click();
    await settle(fixture);
    element.querySelector<HTMLButtonElement>('[data-action="rename"]')!.click();
    await settle(fixture);
    box()!.value = 'cap.webp';
    box()!.dispatchEvent(new Event('input', { bubbles: true }));
    pressKey('Enter', box()!);
    box()!.dispatchEvent(new Event('blur'));
    await settle(fixture);
    expect(rename.mock.calls).toEqual([[ENTRY, 'cap.webp']]);

    answers[0](false);
    await settle(fixture);
    expect(box()!.value).toBe('cap.webp');
    pressKey('Enter', box()!);
    expect(rename).toHaveBeenCalledTimes(2);
    answers[1](true);
    await settle(fixture);
    expect(box()).toBeNull();
    expect(rename).toHaveBeenCalledTimes(2);
  });

  describe.each([
    ['row', DocumentRow],
    ['tile', DocumentTile],
  ])('while a rename from its %s is being saved', (_where, component) => {
    afterEach(clearBody);

    /** Send `cap.webp` from the box and leave it unanswered. */
    async function sent() {
      const answers: ((renamed: boolean) => void)[] = [];
      const rename = vi.fn((_entry: LibraryEntry, _name: string) => new Promise<boolean>((resolve) => answers.push(resolve)));
      const fixture = show(component, true, { actions: ['open', 'rename'], rename });
      const element = fixture.nativeElement as HTMLElement;
      document.body.append(element);
      const box = () => element.querySelector<HTMLInputElement>('input[aria-label="Rename hat.webp"]');
      const action = (name: string) => element.querySelector<HTMLButtonElement>(`[data-action="${name}"]`);
      const openMenu = async () => {
        element.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.click();
        await settle(fixture);
      };
      const type = (value: string) => {
        box()!.value = value;
        box()!.dispatchEvent(new Event('input', { bubbles: true }));
      };
      const answer = async (renamed: boolean) => {
        answers.shift()!(renamed);
        await settle(fixture);
      };
      await openMenu();
      action('rename')!.click();
      await settle(fixture);
      expect(box()!.readOnly).toBe(false);
      type('cap.webp');
      pressKey('Enter', box()!);
      await settle(fixture);
      return { fixture, rename, box, action, openMenu, type, answer };
    }

    it('holds the box read-only with its focus, and frees it for another name if refused', async () => {
      const { rename, box, type, answer } = await sent();
      expect(box()!.readOnly).toBe(true);
      expect(box()!.disabled).toBe(false);
      expect(document.activeElement).toBe(box());

      await answer(false);
      expect(box()!.readOnly).toBe(false);
      type('bonnet.webp');
      pressKey('Enter', box()!);
      expect(rename.mock.calls.map(([, name]) => name)).toEqual(['cap.webp', 'bonnet.webp']);
      await answer(true);
      expect(box()).toBeNull();
    });

    it.each([true, false])('does not offer Rename again after Escape until the answer (%s) arrives', async (renamed) => {
      const { fixture, box, action, openMenu, answer } = await sent();
      pressKey('Escape', box()!);
      await settle(fixture);
      expect(box()).toBeNull();
      await openMenu();
      expect(action('open')).not.toBeNull();
      expect(action('rename')).toBeNull();

      await answer(renamed);
      expect(box()).toBeNull();
      action('rename')!.click();
      await settle(fixture);
      expect(box()!.readOnly).toBe(false);
      expect(box()!.value).toBe('hat.webp');
    });
  });
});
