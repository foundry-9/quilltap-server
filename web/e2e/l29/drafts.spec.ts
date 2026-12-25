/**
 * Calliope's Atelier (5.0 port, lane L29): a theme from its beginning to its
 * being worn. Make a draft, change a colour, see the preview change, export
 * it, install it; then what else an author does to a draft.
 */

import { readFile } from 'node:fs/promises';

import { expect, test } from '../support/harness';
import { beginDraft, openAtelier, openSection, rootValue, saved, storedDraft, tokenRow } from './atelier';

test('a draft is made, coloured, previewed, exported and installed', async ({ page, instance }) => {
  await openAtelier(page);
  await expect(page.getByText('The atelier stands empty.')).toBeVisible();
  await beginDraft(page, 'Harbour Lamp');
  const card = tokenRow(page, 'Card');

  await test.step('a colour typed is worn by the app at once, and saved', async () => {
    await expect(card).toContainText('The house default');
    await card.getByRole('textbox', { name: 'Card, light value' }).fill('#aa3344');
    await card.getByRole('textbox', { name: 'Card, light value' }).press('Enter');
    await expect(card).toContainText('Set by this theme');
    await expect.poll(() => rootValue(page, '--theme-card')).toBe('#aa3344');
    await expect.poll(async () => (await storedDraft(instance, 'harbour-lamp')).tokens?.tokens['--theme-card']).toBe('#aa3344');
    await expect(saved(page)).toBeVisible();
  });

  await test.step('the preview stops and resumes', async () => {
    await page.getByRole('button', { name: 'Stop preview' }).click();
    await expect.poll(() => rootValue(page, '--theme-card')).not.toBe('#aa3344');
    await page.getByRole('button', { name: 'Resume preview' }).click();
    await expect.poll(() => rootValue(page, '--theme-card')).toBe('#aa3344');
  });

  await test.step('both forms of the file are handed over', async () => {
    for (const [name, file] of [['Export draft', /^harbour-lamp-.*draft\.qtap-theme$/], ['Export theme', /^harbour-lamp-.*\.qtap-theme$/]] as const) {
      const download = page.waitForEvent('download');
      await page.getByRole('button', { name }).click();
      const given = await download;
      expect(given.suggestedFilename()).toMatch(file);
      // A zip archive's first two bytes.
      expect((await readFile(await given.path())).subarray(0, 2).toString()).toBe('PK');
    }
  });

  await test.step('installed, it can be worn, and stays when the Atelier closes', async () => {
    await page.getByRole('button', { name: 'Install', exact: true }).click();
    await expect(page.getByText(/^Installed as version 0\.1\.0/)).toBeVisible();
    await page.getByRole('button', { name: 'Wear it now' }).click();
    await expect(page.getByText('Worn with pride.')).toBeVisible();
    await page.goto('/workspace?open=home');
    await expect.poll(() => rootValue(page, '--theme-card')).toBe('#aa3344');
  });
});

test('an exported draft opens again as another draft, and a file that is no theme is refused', async ({ page, instance }) => {
  await instance.api('/api/v1/theme-drafts', { method: 'POST', body: { name: 'Tide Table' } });
  await openAtelier(page);
  await page.getByRole('button', { name: 'Open Tide Table' }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export draft' }).click();
  const archive = await readFile(await (await download).path());
  await page.getByRole('button', { name: 'All drafts' }).click();

  const open = async (name: string, buffer: Buffer) => {
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Open a theme file' }).click();
    await (await chooser).setFiles({ name, mimeType: 'application/zip', buffer });
  };
  await open('nonsense.qtap-theme', Buffer.from('not a theme at all'));
  await expect(page.getByRole('alert').filter({ hasText: '“nonsense.qtap-theme” could not be opened.' })).toBeVisible();

  await open('tide-table.qtap-theme', archive);
  await expect(page.getByText(/The file calls itself “tide-table”/)).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Tide Table');
  await page.getByRole('button', { name: 'All drafts' }).click();
  await expect(page.getByRole('list', { name: 'Theme drafts' }).getByRole('listitem').filter({ hasText: 'Tide Table' })).toHaveCount(2);
});

test('edits are undone, narrowed, and given a dark value apart', async ({ page, instance }) => {
  await openAtelier(page);
  await beginDraft(page, 'Quiet Pier');
  const card = tokenRow(page, 'Card');
  const light = card.getByRole('textbox', { name: 'Card, light value' });
  await light.fill('#101820');
  await light.press('Enter');
  await expect(card).toContainText('Set by this theme');

  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(card).toContainText('The house default');
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(card).toContainText('Set by this theme');

  await card.getByRole('button', { name: 'Give Card a dark value of its own' }).click();
  await card.getByRole('textbox', { name: 'Card, dark value' }).fill('#0a0a0a');
  await card.getByRole('textbox', { name: 'Card, dark value' }).press('Enter');
  await expect.poll(async () => (await storedDraft(instance, 'quiet-pier')).tokens?.tokens['--theme-card']).toEqual({ value: '#101820', dark: '#0a0a0a' });

  await light.fill('no such colour');
  await expect(card).toContainText('Not a colour the atelier recognises; it will not be applied.');
  await light.press('Escape');
  await expect(light).toHaveValue('#101820');

  await page.getByRole('checkbox', { name: 'Changed only' }).check();
  await expect(page.getByRole('button', { name: /^Reset .* to the house default$/ })).toHaveCount(1);
  await page.getByRole('checkbox', { name: 'Changed only' }).uncheck();
  await page.getByRole('searchbox', { name: 'Search the tokens' }).fill('zzzz');
  await expect(page.getByText('Nothing in the registry answers to that description.')).toBeVisible();
});

test('a stylesheet is begun, written and removed', async ({ page, instance }) => {
  await openAtelier(page);
  await beginDraft(page, 'Salt Glass');
  await openSection(page, 'Custom CSS');
  await page.getByRole('button', { name: 'Begin a stylesheet' }).click();
  await page.getByRole('searchbox', { name: 'Search the hooks' }).fill('qt-tooltip');
  await page.getByRole('button', { name: 'Insert .qt-tooltip', exact: true }).click();
  await page.keyboard.type(' { letter-spacing: 1px; }');
  await expect.poll(async () => (await storedDraft(instance, 'salt-glass')).styles?.text).toContain('.qt-tooltip { letter-spacing: 1px;');

  await page.getByRole('button', { name: 'Remove the stylesheet' }).click();
  await page.getByRole('alertdialog', { name: 'Remove the stylesheet?' }).getByRole('button', { name: 'Remove stylesheet' }).click();
  await expect(page.getByRole('button', { name: 'Begin a stylesheet' })).toBeVisible();
  expect((await storedDraft(instance, 'salt-glass')).styles).toBeNull();
});

test('the Files section opens the store its files live in', async ({ page }) => {
  await openAtelier(page);
  await beginDraft(page, 'Pewter Jug');
  await openSection(page, 'Files');
  await page.getByRole('link', { name: 'Open Quilltap General in the Scriptorium' }).click();
  await expect(page.getByRole('tab', { name: /Scriptorium/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { level: 1, name: 'Quilltap General' })).toBeVisible();
});

test('a picture, an icon and the details are added to a draft', async ({ page, instance }) => {
  await openAtelier(page);
  await beginDraft(page, 'Copper Kettle');
  const choose = async (button: string, name: string, mimeType: string, buffer: Buffer) => {
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: button, exact: true }).click();
    await (await chooser).setFiles({ name, mimeType, buffer });
  };
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>');

  await openSection(page, 'Images');
  await choose('Add images', 'kettle.svg', 'image/svg+xml', svg);
  const images = page.getByRole('list', { name: 'Images in this draft' });
  await expect(images.getByRole('listitem')).toHaveCount(1);
  await expect(images).toContainText('Unused');
  await images.getByRole('button', { name: /^Use .* as the preview image$/ }).click();
  await expect(images).toContainText('Preview image');

  await openSection(page, 'Icons');
  await page.getByRole('searchbox', { name: 'Search the icons by name' }).fill('paperclip');
  await page.getByRole('button', { name: 'paperclip', exact: true }).click();
  await choose('Upload a replacement', 'clip.svg', 'image/svg+xml', svg);
  await expect(page.getByRole('button', { name: 'paperclip, redrawn by this theme' })).toBeVisible();

  await openSection(page, 'Subsystems and details');
  await page.getByRole('textbox', { name: 'Author', exact: true }).fill('Ottoline Marsh');
  await page.getByRole('button', { name: 'Save the details' }).click();
  await expect.poll(async () => (await storedDraft(instance, 'copper-kettle')).manifest).toMatchObject({ author: 'Ottoline Marsh' });
});

test('a draft is deleted once it is confirmed', async ({ page, instance }) => {
  await instance.api('/api/v1/theme-drafts', { method: 'POST', body: { name: 'Passing Fancy' } });
  await openAtelier(page);
  await page.getByRole('button', { name: 'Delete Passing Fancy' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Delete “Passing Fancy”?' });
  await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await confirm.getByRole('button', { name: 'Delete draft' }).click();
  await expect(confirm).toBeHidden();
  await expect(page.getByRole('button', { name: 'Open Passing Fancy' })).toHaveCount(0);
});
