/**
 * The Aurora shelf (L10): the list is filtered, a card's switches hold, and a
 * character is deleted after its cascade is seen.
 */

import { expect, test } from '../support/harness';
import { archiveCharacter, cardOf, makeCharacter, makeChat, namesShown, openShelf } from './arrange';

test('the shelf leaves archived characters out until asked, then puts them last', async ({ page, instance }) => {
  await makeCharacter(instance, 'Peregrine Slate', { title: 'Lamplighter', description: '{{char}} walks the lanes at dusk.' });
  const resting = await makeCharacter(instance, 'Araminta Quill');
  await archiveCharacter(instance, resting);

  await openShelf(page);
  const peregrine = cardOf(page, 'Peregrine Slate');
  await expect(peregrine).toContainText('Lamplighter');
  await expect(peregrine).toContainText('0 chats');
  await expect(peregrine).toContainText('Peregrine Slate walks the lanes at dusk.');
  await expect(cardOf(page, 'Araminta Quill')).toHaveCount(0);

  await page.getByRole('button', { name: 'Show Archived' }).click();
  const araminta = cardOf(page, 'Araminta Quill');
  await expect(araminta).toContainText('Resting in the archive');
  await expect(araminta.getByRole('link', { name: 'Chat' })).toHaveCount(0);
  await expect(araminta.getByRole('button', { name: 'Delete Araminta Quill' })).toBeVisible();
  expect((await namesShown(page)).at(-1)).toMatch(/^Araminta Quill\s*Archived$/);

  await page.getByRole('button', { name: 'Hide Archived' }).click();
  await expect(araminta).toHaveCount(0);
  await expect(peregrine).toBeVisible();
});

test('a favourite comes to the front, and is one still after a reload', async ({ page, instance }) => {
  await makeCharacter(instance, 'Zebedee Marl');
  await openShelf(page);
  const star = page.getByRole('button', { name: 'Favorite Zebedee Marl' });
  await expect(star).toHaveAttribute('aria-pressed', 'false');
  await star.click();
  await expect(star).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await namesShown(page))[0]).toBe('Zebedee Marl');

  await page.reload();
  await expect(star).toHaveAttribute('aria-pressed', 'true');
});

test('deleting a character shows what goes with it, and takes what was ticked', async ({ page, instance }) => {
  const id = await makeCharacter(instance, 'Lucasta Fen');
  const chat = await makeChat(instance, 'Tea at the boathouse', id);
  await openShelf(page);
  await cardOf(page, 'Lucasta Fen').getByRole('button', { name: 'Delete Lucasta Fen' }).click();

  const dialog = page.getByRole('alertdialog', { name: 'Delete Character' });
  await expect(dialog).toContainText('Lucasta Fen is to be shown the door for good');
  await expect(dialog).toContainText('1 exclusive chat (only with this character):');
  await expect(dialog.getByRole('listitem')).toContainText('Tea at the boathouse');
  const chats = dialog.getByRole('checkbox', { name: 'Delete exclusive chats' });
  await expect(chats).not.toBeChecked();
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();

  // Cancel takes nothing.
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await instance.api(`/api/v1/characters/${id}`);

  await page.getByRole('button', { name: 'Delete Lucasta Fen' }).click();
  await expect(dialog.getByRole('button', { name: 'Delete character', exact: true })).toBeEnabled();
  await chats.check();
  await dialog.getByRole('button', { name: 'Delete character and 1 chat' }).click();
  await expect(page.getByText(/^Character deleted\. 1 chat deleted/)).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(cardOf(page, 'Lucasta Fen')).toHaveCount(0);
  await instance.api(`/api/v1/characters/${id}`, { expect: 404 });
  await instance.api(`/api/v1/chats/${chat}`, { expect: 404 });
});

test('the name and the card open the character in place of the shelf', async ({ page, instance }) => {
  await makeCharacter(instance, 'Osric Thimble');
  await openShelf(page);
  const osric = page.getByRole('heading', { level: 1, name: 'Osric Thimble', exact: true });
  for (const target of [
    cardOf(page, 'Osric Thimble').getByRole('link', { name: 'Osric Thimble', exact: true }),
    cardOf(page, 'Osric Thimble').getByText('0 chats'),
  ]) {
    await target.click();
    await expect(osric).toBeVisible();
    await expect(page).toHaveURL(/open=aurora/);
    // Home and the shelf: the character has no tab of its own.
    await expect(page.getByRole('tab')).toHaveCount(2);
    await page.getByRole('button', { name: '← Back to Characters' }).click();
    await expect(osric).toBeHidden();
    await expect(cardOf(page, 'Osric Thimble')).toBeVisible();
  }
});
