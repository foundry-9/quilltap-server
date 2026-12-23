/**
 * axe over Help (5.0 port, lane L31): the Guide, a page, a search, the
 * launcher, a conversation, and the choice of which character a link means.
 */

import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';
import { ask, help, helper, helpTab, openHelp, pageTitle, pointTo, topic } from './support';

/** In React's markup and its sheet, the same on both UIs, so recorded and reported, not fixed. */
const KNOWN: readonly KnownFinding[] = [
  {
    state: 'the Guide at rest',
    ui: 'both',
    rule: 'target-size',
    target: /\.qt-help-welcome-link/,
    reason: 'The welcome card\'s four links are 20 pixels high with 2 between them.',
  },
  {
    state: 'a search of the Guide',
    ui: 'both',
    rule: 'target-size',
    target: /\.qt-help-guide-search-clear/,
    reason: 'The button that clears the search is 18 pixels wide.',
  },
];

test('the Guide passes axe', async ({ page, ui }) => {
  await openHelp(page);
  await expect(help(page).getByText('Welcome to Quilltap')).toBeVisible();
  await audit(page, ui, 'the Guide at rest', KNOWN);
  await help(page).getByRole('textbox', { name: 'Search help topics' }).fill('Keep editing');
  const found = topic(page, 'Dialogs, Confirmations and Messages');
  await expect(found).toContainText('Keep editing');
  await audit(page, ui, 'a search of the Guide', KNOWN);
  await found.click();
  await expect(pageTitle(page, 'Dialogs, Confirmations and Messages')).toBeVisible();
  await audit(page, ui, 'a help page', KNOWN);
});

test('Ask passes axe', async ({ page, ui }) => {
  await pointTo(page, '/aurora/:id?section=prompts', [
    { url: '/aurora/:id?section=prompts', title: 'Prompts' },
    { url: '/calliope', title: 'The Atelier' },
  ]);
  await openHelp(page);
  await helpTab(page, 'Ask').click();
  await expect(helper(page, 'Lorian')).toBeVisible();
  await audit(page, ui, 'the launcher', KNOWN);
  await ask(page, 'Where are the prompts?');
  await expect(help(page).getByRole('button', { name: 'Characters → Prompts' })).toBeVisible();
  await audit(page, ui, 'a conversation', KNOWN);
  await help(page).getByRole('button', { name: 'Characters → Prompts' }).click();
  await expect(help(page).getByRole('button', { name: 'Lorian', exact: true })).toBeVisible();
  await audit(page, ui, 'which character is meant', KNOWN);
});
