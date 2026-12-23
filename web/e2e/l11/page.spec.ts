/**
 * The character page (L11): a field saves itself, a broken vault is repaired,
 * and the page sits inside the Characters tab.
 */

import { expect, recordedDifference, test } from '../support/harness';
import { card, makeCharacter, openPage, read, saveStatus, section } from './arrange';

test('a field saves itself: a word when it is left, prose when the typing rests', async ({ page, instance }) => {
  const made = await makeCharacter(instance, 'Ottilie Crane');
  await openPage(page, made, 'Ottilie Crane');
  await expect(saveStatus(page)).toHaveText('All changes saved');

  await test.step('a word', async () => {
    const title = page.getByLabel('Title', { exact: true });
    await title.fill('The ferrywoman');
    await expect(saveStatus(page)).toContainText('saved when you leave the field');
    expect((await read(instance, made.id)).title ?? null).toBeNull();
    await title.press('Tab');
    await expect(saveStatus(page)).toHaveText('All changes saved');
    await expect.poll(async () => (await read(instance, made.id)).title).toBe('The ferrywoman');
    await expect(page.locator('.qt-character-header')).toContainText('The ferrywoman');
  });

  await test.step('prose, with the caret still in it', async () => {
    const personality = page.getByRole('textbox', { name: 'Personality', exact: true });
    await personality.click();
    await page.keyboard.type('Patient with fog.');
    await expect.poll(async () => (await read(instance, made.id)).personality).toBe('Patient with fog.');
    await expect(personality).toBeFocused();
    await page.keyboard.type(' Short with gulls.');
    await personality.blur();
    await expect.poll(async () => (await read(instance, made.id)).personality).toBe('Patient with fog. Short with gulls.');
  });

  await test.step('and is there after a reload', async () => {
    await page.reload();
    await expect(page.getByLabel('Title', { exact: true })).toHaveValue('The ferrywoman');
    await expect(page.getByRole('textbox', { name: 'Personality', exact: true })).toHaveText('Patient with fog. Short with gulls.');
  });
});

test('an empty name is not saved', async ({ page, instance }) => {
  const made = await makeCharacter(instance, 'Cormac Weir');
  await openPage(page, made, 'Cormac Weir');
  const name = card(page, 'Facts').getByLabel(/^Name/);
  await name.fill('');
  await name.press('Tab');
  await expect(card(page, 'Facts').getByRole('alert')).toHaveText('A character must have a name.');
  expect((await read(instance, made.id)).name).toBe('Cormac Weir');
  await name.fill('Cormac Weir the younger');
  await name.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Cormac Weir the younger' })).toBeVisible();
});

test.describe('typing back to what is stored', () => {
  recordedDifference("web/port/L11/divergences.md, 'Typed back to the stored value': React puts the last draft back in the field");

  test('leaves what was typed', async ({ page, instance }) => {
    const made = await makeCharacter(instance, 'Hester Bly', { title: 'Lamplighter' });
    await openPage(page, made, 'Hester Bly');
    const title = page.getByLabel('Title', { exact: true });
    await title.press('End');
    await page.keyboard.type('x');
    await page.keyboard.press('Backspace');
    await expect(title).toHaveValue('Lamplighter');
    await expect(saveStatus(page)).toHaveText('All changes saved');
  });
});

test('a vault with a file missing is reported, repaired, and the page opens', async ({ page, instance }) => {
  const made = await makeCharacter(instance, 'Silas Marrow');
  await instance.api(`/api/v1/mount-points/${made.storeId}/files/properties.json`, { method: 'DELETE' });
  await instance.api(`/api/v1/characters/${made.id}`, { expect: 503 });

  await page.goto(`/aurora/${made.id}`);
  await expect(page.getByRole('heading', { name: 'This character’s vault is in disarray' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Vault files' }).getByRole('listitem').filter({ hasText: 'properties.json' })).toContainText('missing');
  await page.getByRole('button', { name: 'Restore properties.json' }).click();
  await expect(page.getByText('Restored properties.json to their factory settings.')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Silas Marrow' })).toBeVisible();
  // What the other files held is as it was.
  await expect(page.getByRole('textbox', { name: 'Description', exact: true })).toHaveText('Keeps the ferry timetable by heart.');
});

test('the shelf opens the page in its own tab, and Back returns to it', async ({ page, instance }) => {
  await makeCharacter(instance, 'Leopold Finch');
  await page.goto('/workspace?open=aurora');
  await page.getByRole('link', { name: 'Leopold Finch', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Leopold Finch' })).toBeVisible();
  await expect(page).toHaveURL(/open=aurora$/);
  // Home and the shelf, which now has the character's name.
  await expect(page.getByRole('tab')).toHaveCount(2);
  await expect(page.getByRole('tab', { name: 'Leopold Finch' })).toBeVisible();

  await page.getByRole('button', { name: '← Back to Characters' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Characters · Aurora' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Leopold Finch', exact: true })).toBeVisible();
});

test('an address opens a tab of its own, at the section and card it names', async ({ page, instance }) => {
  const made = await makeCharacter(instance, 'Rosalind Tarn');
  await openPage(page, made, 'Rosalind Tarn', '?section=history&anchor=conversations');
  // The card starts shut; the address opens it.
  await expect(card(page, 'Conversations').getByText('No conversations with Rosalind Tarn yet')).toBeVisible();
  await expect(page).toHaveURL(/open=character&/);
  await page.getByRole('button', { name: '← Back to Characters' }).click();
  await expect(page.getByRole('tab', { name: 'Rosalind Tarn' })).toHaveCount(0);
});

test('a switch in Abilities saves at once, and shows in the header', async ({ page, instance }) => {
  const made = await makeCharacter(instance, 'Barnaby Rook');
  await openPage(page, made, 'Barnaby Rook');
  await section(page, 'Abilities');
  await page.getByLabel('You play this character').click();
  await expect(page.locator('.qt-character-header')).toContainText('Played by you');
  await expect.poll(async () => (await read(instance, made.id)).controlledBy).toBe('user');
  await page.getByLabel('Manages inventory').selectOption({ index: 2 });
  await expect.poll(async () => (await read(instance, made.id)).canManageInventory).toBe(false);
});

test('archiving makes the page a record; rehydrating wakes it', async ({ page, instance }) => {
  const made = await makeCharacter(instance, 'Philippa Sedge');
  await openPage(page, made, 'Philippa Sedge');
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Archive…' }).click();
  await page.getByRole('dialog').or(page.getByRole('alertdialog')).getByRole('button', { name: /^Archive/ }).click();
  await expect(page.getByText('Philippa Sedge rests in the archive.', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Title', { exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Start Chat' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Rehydrate' }).click();
  await expect(page.getByText(/^Philippa Sedge is awake again/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByLabel('Title', { exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Start Chat' })).toBeVisible();
});
