import type { CascadePreview, CharacterDeleteOptions } from '@/lib/characters/delete-character';

import { clearBody, nextFrame, settle } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { CharacterDeleteDialog } from './character-delete-dialog';
import { button, dialog, field, mountAurora, text } from './spec-harness';

const PREVIEW: CascadePreview = {
  characterId: 'c1',
  characterName: 'Ada',
  exclusiveChats: [{ id: 'ch1', title: 'Tea', messageCount: 3, lastMessageAt: null }],
  exclusiveCharacterImageCount: 2,
  exclusiveChatImageCount: 0,
  totalExclusiveImageCount: 2,
  imagesUnchecked: null,
  memoryCount: 1,
};

const tick = (label: string) => field<HTMLInputElement>(label).click();

async function show(preview: object, deleteWith: (options: CharacterDeleteOptions) => Promise<void> = async () => undefined) {
  const bed = await mountAurora(CharacterDeleteDialog, {
    routes: { 'GET /api/v1/characters/c1?action=cascade-preview': preview },
    inputs: { characterId: 'c1', characterName: 'Ada', deleteWith },
  });
  await bed.until(() => expect(text(dialog())).not.toContain('Loading...'));
  return bed;
}

describe('qt-character-delete-dialog', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('is an alert dialog that says what goes with the character', async () => {
    await show(PREVIEW);
    const shell = dialog()!;
    expect(shell.getAttribute('role')).toBe('alertdialog');
    expect(text(document.getElementById(shell.getAttribute('aria-labelledby')!))).toBe('Delete Character');
    expect(text(shell)).toContain('Ada is to be shown the door for good, with every memory they hold, and no butler in the land can fetch them back.');
    expect(text(shell.querySelector('.qt-alert-warning'))).toBe(
      'This character has associated data: 1 exclusive chat (only with this character): Tea (3 messages) 2 exclusive images (not used elsewhere): 2 of the character’s own portraits Whatever was merely attached or chosen from the Library, an album or a document store stays upon its shelf. 1 memory (will always be deleted)',
    );
  });

  it('starts with both boxes unticked and takes the character alone', async () => {
    const chosen: CharacterDeleteOptions[] = [];
    const { fixture } = await show(PREVIEW, async (options) => void chosen.push(options));
    expect(field<HTMLInputElement>('Delete exclusive chats').checked).toBe(false);
    expect(field<HTMLInputElement>('Delete exclusive images').checked).toBe(false);
    button('Delete character').click();
    await settle(fixture);
    expect(chosen).toEqual([{ cascadeChats: false, cascadeImages: false }]);
  });

  it('names what each ticked box adds on the red button, and takes that', async () => {
    const chosen: CharacterDeleteOptions[] = [];
    const { fixture } = await show(PREVIEW, async (options) => void chosen.push(options));
    tick('Delete exclusive chats');
    await settle(fixture);
    expect(button('Delete character and 1 chat')).toBeTruthy();
    tick('Delete exclusive images');
    await settle(fixture);
    expect(button('Delete character, 1 chat and 2 images')).toBeTruthy();
    tick('Delete exclusive chats');
    await settle(fixture);
    button('Delete character and 2 images').click();
    await settle(fixture);
    expect(chosen).toEqual([{ cascadeChats: false, cascadeImages: true }]);
  });

  it('counts the chats’ own images only when the chats go too', async () => {
    const chosen: CharacterDeleteOptions[] = [];
    const preview = { ...PREVIEW, exclusiveCharacterImageCount: 1, exclusiveChatImageCount: 4, totalExclusiveImageCount: 5 };
    const { fixture } = await show(preview, async (options) => void chosen.push(options));
    expect(text(dialog())).toContain('4 made in the exclusive chats or uploaded there, which leave only when the chats do');
    tick('Delete exclusive images');
    await settle(fixture);
    expect(button('Delete character and 1 image')).toBeTruthy();
    tick('Delete exclusive chats');
    await settle(fixture);
    button('Delete character, 1 chat and 5 images').click();
    await settle(fixture);
    expect(chosen).toEqual([{ cascadeChats: true, cascadeImages: true }]);
  });

  it('says why no image can go, and still takes the character and its chats', async () => {
    const chosen: CharacterDeleteOptions[] = [];
    const preview = { ...PREVIEW, exclusiveCharacterImageCount: 0, totalExclusiveImageCount: 0, imagesUnchecked: 'the list of chat avatars of "Tobiah" is damaged' };
    const { fixture } = await show(preview, async (options) => void chosen.push(options));
    expect(text(dialog())).toContain(
      'The pictures could not be accounted for, so not one of them will be touched. The trouble: the list of chat avatars of "Tobiah" is damaged.',
    );
    expect(document.querySelectorAll('input')).toHaveLength(1);
    tick('Delete exclusive chats');
    await settle(fixture);
    button('Delete character and 1 chat').click();
    await settle(fixture);
    expect(chosen).toEqual([{ cascadeChats: true, cascadeImages: false }]);
  });

  it('offers no choice when nothing is the character’s alone', async () => {
    await show({ ...PREVIEW, exclusiveChats: [], totalExclusiveImageCount: 0, memoryCount: 0 });
    expect(text(dialog())).toContain('This character has no exclusive chats or images that would be deleted.');
    expect(document.querySelector('input')).toBeNull();
  });

  it('claims nothing about images it could not check when there is nothing else to list', async () => {
    await show({ ...PREVIEW, exclusiveChats: [], exclusiveCharacterImageCount: 0, totalExclusiveImageCount: 0, memoryCount: 0, imagesUnchecked: 'a list is damaged' });
    expect(text(dialog())).toContain('The pictures could not be accounted for');
    expect(text(dialog())).toContain('This character has no exclusive chats that would be deleted.');
    expect(text(dialog())).not.toContain('or images');
  });

  it('cascades nothing when the preview failed (#241)', async () => {
    const chosen: CharacterDeleteOptions[] = [];
    const { fixture } = await show(jsonResponse({ error: 'boom' }, 500), async (options) => void chosen.push(options));
    expect(text(dialog())).toContain('Failed to load preview');
    expect(text(dialog())).toContain('Deleting Ada now removes the character only; its chats and images are kept.');
    button('Delete character').click();
    await settle(fixture);
    expect(chosen).toEqual([{ cascadeChats: false, cascadeImages: false }]);
  });

  it('puts focus on Cancel', async () => {
    await show(PREVIEW);
    await nextFrame();
    expect(document.activeElement).toBe(button('Cancel'));
  });

  it('sends the delete once and holds the buttons while it runs (#271)', async () => {
    let finish!: () => void;
    const deleteWith = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const { fixture } = await show(PREVIEW, deleteWith);
    const red = button('Delete character');
    red.click();
    red.click();
    expect(deleteWith).toHaveBeenCalledTimes(1);
    await settle(fixture);
    expect(red.disabled).toBe(true);
    expect(button('Cancel').disabled).toBe(true);
    // A failed delete leaves the dialog open; the buttons come back.
    finish();
    await settle(fixture);
    expect(red.disabled).toBe(false);
  });
});
