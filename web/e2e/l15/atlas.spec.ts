/**
 * The Atlas (5.0 port, lane L15): an entry is made and edited, given a
 * picture, filed, moved to another tier and struck out; Brahma drafts one from
 * the lore; a SillyTavern lorebook comes in and goes out. Each is checked on
 * the screen and in what the server kept.
 */

import { readFileSync } from 'node:fs';

import type { Locator, Page } from '@playwright/test';

import { expect, test } from '../support/harness';
import type { Instance } from '../support/instance';
import { PICTURE } from './picture';

const KEEPER = 'Percival Dunmore';
const GENERAL = 'Quilltap General';

interface Kept {
  id: string;
  name: string;
  folder: string;
  imageFileId: string | null;
}

let keeperId = '';

async function kept(instance: Instance, base = '/api/v1'): Promise<Kept[]> {
  const answer = await instance.api<{ entries: Kept[] }>(`${base}/atlas`);
  return answer.json?.entries ?? [];
}
const named = async (instance: Instance, name: string) => (await kept(instance)).find((entry) => entry.name === name);
const file = (instance: Instance, body: Record<string, unknown>) => instance.api('/api/v1/atlas', { method: 'POST', body });

const whose = (page: Page) => page.getByRole('combobox', { name: 'Atlas:' });
const row = (page: Page, name: string): Locator =>
  page.locator('.qt-card').filter({ has: page.getByRole('button', { name: 'More actions' }), hasText: name });

async function choose(page: Page, name: string, action: string): Promise<void> {
  await row(page, name).getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: action, exact: true }).click();
}

/** Open the Atlas on Quilltap General, where a tab with nothing named opens. */
async function openAtlas(page: Page): Promise<void> {
  await page.goto('/workspace?open=atlas');
  await expect(page.getByRole('tab', { name: 'Atlas' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('A shared atlas — every character who can reach this library')).toBeVisible();
  await expect(page.getByText('Loading…')).toBeHidden();
}

test.beforeEach(async ({ instance }) => {
  if (keeperId) return;
  const answer = await instance.api<{ character: { id: string } }>('/api/v1/characters', {
    method: 'POST',
    body: { name: KEEPER, description: 'A careful man with a good map.' },
  });
  keeperId = answer.json?.character.id ?? '';
  expect(keeperId).not.toBe('');
});

test('an entry is made, edited, and given a picture', async ({ page, instance }) => {
  await openAtlas(page);
  await page.getByRole('button', { name: '+ New Entry' }).click();
  const editor = page.getByRole('dialog', { name: 'New Atlas entry' });
  await expect(editor.getByText(/^Will be kept in /)).toBeVisible();
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect(editor.getByRole('alert')).toHaveText('Every entry needs a name to be found by.');

  await editor.getByRole('textbox', { name: 'Name', exact: true }).fill('Blue Yacht');
  const aliases = editor.getByRole('textbox', { name: 'Aliases' });
  await aliases.pressSequentially('the boat,');
  await expect(editor.getByRole('button', { name: 'Remove alias the boat' })).toBeVisible();
  await aliases.fill('dinghy');
  await aliases.press('Enter');
  await editor.getByRole('textbox', { name: 'Graphic prompt' }).fill('A blue yacht with a brass rail');
  await editor.getByRole('textbox', { name: 'Knowledge', exact: true }).click();
  await page.keyboard.type('It leaks at the stern.');
  await editor.getByRole('checkbox', { name: 'Always on' }).check();
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('"Blue Yacht" is inked into the Atlas')).toBeVisible();
  await expect(editor).toBeHidden();
  await expect(row(page, 'Blue Yacht')).toContainText('also the boat, dinghy');
  await expect(row(page, 'Blue Yacht')).toContainText('Always on · A blue yacht with a brass rail');
  expect(await named(instance, 'Blue Yacht')).toMatchObject({
    aliases: ['the boat', 'dinghy'],
    graphicPrompt: 'A blue yacht with a brass rail',
    knowledge: 'It leaks at the stern.',
    alwaysOn: true,
    folder: '',
  });

  await choose(page, 'Blue Yacht', 'Edit');
  const again = page.getByRole('dialog', { name: 'Edit Blue Yacht' });
  await expect(again.getByRole('textbox', { name: 'Knowledge', exact: true })).toHaveText('It leaks at the stern.');
  await expect(again.getByText('No pictures yet.')).toBeVisible();
  const chooser = page.waitForEvent('filechooser');
  await again.getByRole('button', { name: 'Upload a picture of Blue Yacht' }).click();
  await (await chooser).setFiles(PICTURE);
  await expect(again.getByRole('button', { name: 'View picture 1 of Blue Yacht full screen' })).toBeVisible();
  await expect(again.getByRole('button', { name: 'Current' })).toBeDisabled();
  await again.getByRole('button', { name: 'Remove alias dinghy' }).click();
  await again.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  const yacht = await named(instance, 'Blue Yacht');
  expect(yacht).toMatchObject({ aliases: ['the boat'], knowledge: 'It leaks at the stern.' });
  expect(yacht?.imageFileId).toBeTruthy();

  await row(page, 'Blue Yacht').getByRole('button', { name: 'View the picture of Blue Yacht full size' }).click();
  const viewer = page.getByRole('dialog', { name: 'Picture of Blue Yacht' });
  await expect(viewer.getByRole('img', { name: 'Picture of Blue Yacht' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(viewer).toBeHidden();
  await expect(row(page, 'Blue Yacht')).toBeVisible();
});

test('a taken name is refused under the name', async ({ page, instance }) => {
  await file(instance, { name: 'Clock Tower' });
  await openAtlas(page);
  await page.getByRole('button', { name: '+ New Entry' }).click();
  const editor = page.getByRole('dialog', { name: 'New Atlas entry' });
  const name = editor.getByRole('textbox', { name: 'Name', exact: true });
  await name.fill('clock tower');
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect(editor.getByRole('alert')).toContainText('is already filed in this atlas. Choose another name');
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await name.fill('Bell Tower');
  await expect(editor.getByRole('alert')).toBeHidden();
});

test('an entry is found by its look, filed in a folder, and moved to a character', async ({ page, instance }) => {
  await file(instance, { name: 'Night Mail', aliases: ['the express'], graphicPrompt: 'A black locomotive' });
  await openAtlas(page);
  const search = page.getByRole('searchbox', { name: 'Search the atlas by name, alias or look' });
  await search.fill('LOCOMOTIVE');
  await expect(page.getByText('Searching everywhere')).toBeVisible();
  await expect(row(page, 'Night Mail')).toBeVisible();
  await search.fill('');

  await page.getByRole('button', { name: 'New folder' }).click();
  await expect(page.getByRole('textbox', { name: 'New folder name' })).toBeFocused();
  await page.keyboard.type('Engines');
  await page.keyboard.press('Enter');
  await expect(page.getByText('The folder "Engines" is bound into the atlas')).toBeVisible();
  await choose(page, 'Night Mail', 'Move to folder…');
  const picker = page.getByRole('dialog', { name: 'Move "Night Mail" to a folder' });
  await picker.getByRole('option', { name: 'Engines' }).click();
  await picker.getByRole('button', { name: 'Move' }).click();
  await expect(page.getByText('"Night Mail" now rests in "Engines"')).toBeVisible();
  await page.getByRole('button', { name: 'Engines', exact: true }).click();
  await expect(row(page, 'Night Mail')).toBeVisible();
  const before = await named(instance, 'Night Mail');
  expect(before?.folder).toBe('Engines');

  await choose(page, 'Night Mail', 'Move to another atlas…');
  const transfer = page.getByRole('dialog', { name: 'Move "Night Mail" to another atlas' });
  await transfer.getByRole('combobox', { name: 'Destination' }).selectOption({ label: KEEPER });
  await transfer.getByRole('button', { name: 'Move' }).click();
  await expect(page.getByText('"Night Mail" has been re-charted')).toBeVisible();
  await expect(page.getByText('Terra incognita — nothing charted here yet.')).toBeVisible();
  // The same entry, in the same folder.
  expect(await kept(instance, `/api/v1/characters/${keeperId}`)).toMatchObject([{ id: before?.id, folder: 'Engines' }]);
  await whose(page).selectOption({ label: KEEPER });
  await page.getByRole('button', { name: 'Engines', exact: true }).click();
  await expect(row(page, 'Night Mail')).toBeVisible();
});

test('an entry is folded away, brought back, and struck out only when that is confirmed', async ({ page, instance }) => {
  await file(instance, { name: 'Old Pier' });
  await openAtlas(page);
  await choose(page, 'Old Pier', 'Archive');
  await expect(page.getByText('"Old Pier" is folded away')).toBeVisible();
  await expect(row(page, 'Old Pier')).toBeHidden();
  await page.getByRole('checkbox', { name: 'Show archived' }).check();
  await expect(row(page, 'Old Pier')).toContainText('archived');
  await choose(page, 'Old Pier', 'Restore');
  await expect(page.getByText('"Old Pier" is back on the map')).toBeVisible();

  await choose(page, 'Old Pier', 'Delete');
  const ask = page.getByRole('alertdialog');
  await expect(ask).toContainText('Strike "Old Pier" from the Atlas? Its pictures go with it, and nobody will be told of it again.');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(row(page, 'Old Pier')).toBeVisible();
  await choose(page, 'Old Pier', 'Delete');
  await ask.getByRole('button', { name: 'Delete entry' }).click();
  await expect(page.getByText('"Old Pier" has been struck from the Atlas')).toBeVisible();
  expect(await named(instance, 'Old Pier')).toBeUndefined();
});

test('Brahma drafts an entry from the lore, which the editor files', async ({ page, instance, provider }) => {
  await openAtlas(page);
  provider.reply = '---\nname: Blackmoor Hall\naliases:\n  - the Hall\ngraphicPrompt: Grey stone and ivy\n---\n\nShut up since the winter.';
  await page.getByRole('button', { name: 'New Entry from Lore…' }).click();
  const wizard = page.getByRole('dialog', { name: 'Draft an entry from the lore' });
  await expect(wizard.getByRole('button', { name: 'Draft the entry' })).toBeDisabled();
  await wizard.getByRole('textbox', { name: 'What shall Brahma write up?' }).fill('the old house on the moor');
  await expect(wizard.getByRole('combobox', { name: 'Model' })).toContainText('stand-in-chat');
  await wizard.getByRole('button', { name: 'Draft the entry' }).click();
  await expect(wizard.getByText('Here is the draft.')).toBeVisible();
  await expect(wizard.getByRole('definition').first()).toHaveText('Blackmoor Hall');
  await expect(wizard.getByRole('definition').nth(1)).toHaveText('the Hall');
  // Nothing is filed until the editor files it.
  expect(await named(instance, 'Blackmoor Hall')).toBeUndefined();

  await wizard.getByRole('button', { name: 'Open in the editor' }).click();
  await expect(wizard).toBeHidden();
  const editor = page.getByRole('dialog', { name: 'New Atlas entry' });
  await expect(editor.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Blackmoor Hall');
  await expect(editor.getByRole('textbox', { name: 'Knowledge', exact: true })).toHaveText('Shut up since the winter.');
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('"Blackmoor Hall" is inked into the Atlas')).toBeVisible();
  expect(await named(instance, 'Blackmoor Hall')).toMatchObject({ aliases: ['the Hall'], graphicPrompt: 'Grey stone and ivy' });
});

test('a SillyTavern lorebook comes in, and its folder goes out as one', async ({ page, instance }) => {
  await openAtlas(page);
  await page.getByRole('button', { name: 'Import Lorebook…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import a SillyTavern lorebook' });
  await expect(dialog.getByRole('button', { name: 'Import', exact: true })).toBeDisabled();
  const entries = {
    0: { uid: 0, key: ['gulls'], comment: 'Gull Rock', content: 'Noisy.', constant: true },
    1: { uid: 1, key: ['fog'], comment: 'The Fog', content: '' },
  };
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Choose file…' }).click();
  await (await chooser).setFiles({ name: 'harbour.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ entries })) });
  await expect(dialog.getByText('"harbour.json": 2 entries in the book; 1 entry to file.')).toBeVisible();
  await expect(dialog.getByText('The Fog — had no text')).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: 'Folder' })).toHaveValue('harbour');
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(dialog.getByText('1 entry filed in the folder "harbour".')).toBeVisible();
  await dialog.getByRole('button', { name: 'Done' }).click();
  expect(await named(instance, 'Gull Rock')).toMatchObject({ aliases: ['gulls'], knowledge: 'Noisy.', alwaysOn: true, folder: 'harbour' });

  await page.getByRole('button', { name: 'harbour', exact: true }).click();
  await expect(row(page, 'Gull Rock')).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export Lorebook' }).click();
  const saved = await (await download).path();
  await expect(page.getByText('1 entry bound up as a SillyTavern lorebook')).toBeVisible();
  const book = JSON.parse(readFileSync(saved, 'utf8')) as { entries: Record<string, unknown> };
  expect(Object.values(book.entries)).toMatchObject([{ comment: 'Gull Rock', key: ['gulls'] }]);
});

test('the rows and the editor keep their spacing', async ({ page, instance }) => {
  for (const name of ['Spire One', 'Spire Two']) await file(instance, { name, graphicPrompt: 'Tall' });
  await openAtlas(page);
  await page.getByRole('searchbox').fill('spire');
  await expect(row(page, 'Spire')).toHaveCount(2);
  const gap = async (above: Locator, below: Locator) => {
    const [first, second] = await Promise.all([above.boundingBox(), below.boundingBox()]);
    return Math.round((second?.y ?? 0) - (first?.y ?? 0) - (first?.height ?? 0));
  };
  await expect.poll(() => gap(row(page, 'Spire One'), row(page, 'Spire Two'))).toBe(4);

  await page.getByRole('button', { name: '+ New Entry' }).click();
  const editor = page.getByRole('dialog', { name: 'New Atlas entry' });
  // The name's group, then the aliases' label, a group apart.
  await expect.poll(() => gap(editor.getByRole('textbox', { name: 'Name', exact: true }), editor.getByText('Aliases', { exact: true }))).toBeGreaterThanOrEqual(8);
  await expect.poll(() => gap(editor.getByRole('textbox', { name: 'Graphic prompt' }), editor.getByText(/^0 \/ 200 characters$/))).toBeGreaterThanOrEqual(4);
});
