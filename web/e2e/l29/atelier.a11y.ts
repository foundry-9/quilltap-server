/**
 * axe over Calliope's Atelier (5.0 port, lane L29): the list, its dialogs, an
 * open draft with its controls and its asset sections, Calliope's panel, and
 * the editor in a narrow window.
 */

import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';
import { beginDraft, openAtelier, openSection, tokenRow } from './atelier';

/** Each is in React's markup, the same on both UIs, so it is recorded and reported, not fixed. */
const KNOWN: readonly KnownFinding[] = [
  {
    state: /^(a contrast that falls short|the typed controls)$/,
    ui: 'both',
    rule: 'label-content-name-mismatch',
    target: /\.qt-button-ghost/,
    reason: 'A token row\'s "Dark apart" and "Same as light" buttons carry accessible names ("Give Card a dark value of its own") that leave out the words shown.',
  },
  {
    state: "an icon's dialog",
    ui: 'both',
    rule: 'target-size',
    target: /input\[type="checkbox"\]$/,
    sometimes: true,
    reason: '"Changed only" in the editor\'s sticky toolbar is a 13 pixel checkbox without the clear space around it that axe asks for in its place. Seen only while the page behind the dialog is scrolled to the icons, and how far that is depends on the fonts.',
  },
];

test('the list of drafts and its dialogs pass axe', async ({ page, ui, instance }) => {
  await openAtelier(page);
  await expect(page.getByText('The atelier stands empty.')).toBeVisible();
  await audit(page, ui, 'the list with nothing in it', KNOWN);
  await page.getByRole('button', { name: 'New theme' }).click();
  await expect(page.getByRole('dialog', { name: 'Commission a new theme' })).toBeVisible();
  await audit(page, ui, 'the new theme dialog', KNOWN);
  await page.keyboard.press('Escape');

  await instance.api('/api/v1/theme-drafts', { method: 'POST', body: { name: 'Lantern Row' } });
  await openAtelier(page);
  await page.getByRole('button', { name: 'Delete Lantern Row' }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await audit(page, ui, 'the delete confirmation', KNOWN);
});

test('an open draft passes axe', async ({ page, ui }) => {
  await openAtelier(page);
  await beginDraft(page, 'Bell Buoy');
  await audit(page, ui, 'the editor at rest', KNOWN);

  const card = tokenRow(page, 'Card');
  await card.getByRole('textbox', { name: 'Card, light value' }).fill('#222222');
  await card.getByRole('textbox', { name: 'Card, light value' }).press('Enter');
  await expect(card.getByRole('button', { name: 'Ask Calliope' }).first()).toBeVisible();
  // The preview off, so the app does not wear the bad colour while it is audited.
  await page.getByRole('button', { name: 'Stop preview' }).click();
  await card.scrollIntoViewIfNeeded();
  await audit(page, ui, 'a contrast that falls short', KNOWN);

  await page.getByRole('button', { name: 'Components' }).click();
  await openSection(page, 'Card');
  await expect(page.getByRole('button', { name: /layer 1 up$/ }).first()).toBeVisible();
  await audit(page, ui, 'the typed controls', KNOWN);
});

test('the asset sections pass axe', async ({ page, ui }) => {
  await openAtelier(page);
  await beginDraft(page, 'Slack Water');
  await page.getByRole('button', { name: 'Close all' }).click();
  for (const section of ['Fonts', 'Images', 'Icons', 'Custom CSS', 'Subsystems and details', 'Files']) await openSection(page, section);
  await page.getByRole('button', { name: 'Begin a stylesheet' }).click();
  await expect(page.getByRole('searchbox', { name: 'Search the hooks' })).toBeVisible();
  await audit(page, ui, 'every asset section open', KNOWN);
  await page.getByRole('button', { name: 'paperclip', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'The paperclip icon' })).toBeVisible();
  await audit(page, ui, "an icon's dialog", KNOWN);
});

test('Calliope’s panel passes axe, wide and narrow', async ({ page, ui, provider }) => {
  provider.reply = 'Pewter, and a little salt.';
  await openAtelier(page);
  await beginDraft(page, 'Grey Gull');
  await page.getByRole('button', { name: 'Calliope', exact: true }).click();
  await page.getByRole('textbox', { name: 'Message' }).fill('A winter harbour');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByRole('log', { name: 'Conversation with Calliope' })).toContainText('Pewter, and a little salt.');
  await expect(page.getByRole('log', { name: 'Conversation with Calliope' })).toHaveAttribute('aria-busy', 'false');
  await audit(page, ui, "Calliope's panel", KNOWN);
  await page.setViewportSize({ width: 420, height: 800 });
  await audit(page, ui, "Calliope's panel in a narrow window", KNOWN);
});
