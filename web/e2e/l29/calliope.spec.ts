/**
 * Calliope in the Atelier, and the inspector with a draft open (5.0 port, lane
 * L29): what L28 left for the lane that has an editor to reach.
 */

import type { Page } from '@playwright/test';

import { expect, test } from '../support/harness';
import { plainPicture } from '../support/provider-stand-in';
import { drawn } from '../l26/support';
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

test('a picture waiting for Calliope shows, and a long answer is read from its end', async ({ page, provider }) => {
  await openAtelier(page);
  await beginDraft(page, 'Slack Water');
  await page.getByRole('button', { name: 'Calliope', exact: true }).click();
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: 'Attach files' }).click();
  await (await chooser).setFiles({ name: 'dusk.png', mimeType: 'image/png', buffer: plainPicture([43, 58, 103]) });
  const waiting = panel(page).getByRole('list', { name: 'Attachments to send' });
  await expect.poll(() => drawn(waiting)).toBe(true);
  // Stored as WebP, so its name changes when the upload lands.
  await expect(waiting.getByText('Uploading…')).toHaveCount(0);
  await waiting.getByRole('button', { name: /^Remove dusk/ }).click();
  await expect(waiting).toHaveCount(0);

  provider.reply = `${Array.from({ length: 40 }, (_, line) => `Shade ${line + 1}.`).join('\n\n')}\n\nThat is the last shade.`;
  const box = panel(page).getByRole('textbox', { name: 'Message' });
  await box.fill('Every shade, please');
  await panel(page).getByRole('button', { name: 'Send' }).click();
  await expect(box).toHaveValue('');
  await expect(box).toBeEditable();
  await expect(panel(page).getByRole('paragraph').filter({ hasText: 'That is the last shade.' })).toBeInViewport({ ratio: 1 });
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
