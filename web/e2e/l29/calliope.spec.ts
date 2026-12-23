/**
 * Calliope in the Atelier, and the inspector with a draft open (5.0 port, lane
 * L29): what L28 left for the lane that has an editor to reach.
 */

import type { Page } from '@playwright/test';

import { expect, test } from '../support/harness';
import { beginDraft, openAtelier, saved, storedDraft, tokenRow } from './atelier';

const panel = (page: Page) => page.getByRole('region', { name: 'Calliope', exact: true });

test('Calliope answers about the draft, and her conversation is kept and deleted', async ({ page, provider }) => {
  await openAtelier(page);
  await beginDraft(page, 'Lamplit Quay');
  await page.getByRole('button', { name: 'Calliope', exact: true }).click();
  await expect(panel(page)).toContainText('Tell her the look you are after');

  provider.reply = 'A warm brass, then, with the shadows kept low.';
  await panel(page).getByRole('textbox', { name: 'Message' }).fill('Something for a harbour at dusk');
  await panel(page).getByRole('button', { name: 'Send' }).click();
  const log = panel(page).getByRole('log', { name: 'Conversation with Calliope' });
  await expect(log).toContainText('Something for a harbour at dusk');
  await expect(log).toContainText('A warm brass, then, with the shadows kept low.');
  await expect(log).toHaveAttribute('aria-busy', 'false');
  await expect(panel(page).getByRole('textbox', { name: 'Message' })).toHaveValue('');

  await test.step('it is there again when the panel is opened again', async () => {
    await panel(page).getByRole('button', { name: "Close Calliope's panel" }).click();
    await expect(panel(page)).toBeHidden();
    await page.getByRole('button', { name: 'Calliope', exact: true }).click();
    await expect(log).toContainText('A warm brass, then, with the shadows kept low.');
  });

  await test.step('and gone once deleted', async () => {
    await panel(page).getByRole('button', { name: /^Delete / }).click();
    await page.getByRole('alertdialog', { name: 'Delete this conversation?' }).getByRole('button', { name: 'Delete conversation' }).click();
    await expect(log).toContainText('Tell her the look you are after');
    await expect(panel(page).getByRole('combobox', { name: 'Conversation' }).getByRole('option')).toHaveCount(1);
  });
});

test('a contrast that falls short is handed to Calliope', async ({ page }) => {
  await openAtelier(page);
  await beginDraft(page, 'Faint Ink');
  const card = tokenRow(page, 'Card');
  await card.getByRole('textbox', { name: 'Card, light value' }).fill('#222222');
  await card.getByRole('textbox', { name: 'Card, light value' }).press('Enter');
  await card.getByRole('button', { name: 'Ask Calliope' }).first().click();
  await expect(panel(page).getByRole('textbox', { name: 'Message' })).toHaveValue(/Please propose a fix that keeps the look as close as it can\.$/);
  await expect(panel(page).getByRole('textbox', { name: 'Message' })).toBeFocused();
});

test('the inspector writes CSS in the draft and finds a token’s row', async ({ page, instance }) => {
  await openAtelier(page);
  await beginDraft(page, 'Mended Net');
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await page.getByRole('complementary', { name: 'Main navigation' }).getByRole('link', { name: 'Characters' }).click();
  await page.keyboard.press('Escape');
  const inspector = page.getByRole('complementary', { name: 'The inspector' });

  await inspector.getByRole('region', { name: 'Tokens that style it' }).getByRole('button', { name: /^Show the row for / }).first().click();
  await expect(page.getByRole('group').filter({ has: page.getByRole('button', { name: /^Reset / }) }).and(page.locator(':focus'))).toBeVisible();

  await inspector.getByRole('button', { name: /CSS|stylesheet/ }).first().click();
  await expect.poll(async () => (await storedDraft(instance, 'mended-net')).styles?.text ?? '').toContain('.qt-collapsed-nav-button');
  await expect(saved(page)).toBeVisible();
});
