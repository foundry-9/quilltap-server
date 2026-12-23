/**
 * axe over the Disguises (5.0 port, lane L16): the library at rest, in select
 * mode and finding nothing, a row's menu, the editor (new, refused, and an
 * existing disguise), the copy dialog, the folder picker, the transfer dialog,
 * a confirmation, the library at a phone's width; and, once their surfaces are
 * ported, A Change of Face and "Arrives as".
 */

import type { Locator } from '@playwright/test';

import { audit, type KnownFinding } from '../support/axe';
import { expect, notPortedYet, test } from '../support/harness';
import { character, chatWith, choose, hang, openLibrary, row } from './arrange';

/** The shared folder picker's listbox, as L14 records it: React's markup, ported as it is. */
const LISTBOX_OF_LIST_ITEMS = {
  state: 'the folder picker',
  ui: 'both',
  reason: 'React wraps each option of the listbox in an <li>, and Angular keeps its markup until both change; reported by L14.',
} as const;

const KNOWN: readonly KnownFinding[] = [
  { ...LISTBOX_OF_LIST_ITEMS, rule: 'aria-required-children', target: /^ul/ },
  { ...LISTBOX_OF_LIST_ITEMS, rule: 'aria-required-parent', target: /\.px-2|role="option"|\.qt-bg-muted/ },
  { ...LISTBOX_OF_LIST_ITEMS, rule: 'listitem', target: /^li/ },
  {
    rule: 'aria-roles',
    target: /alert-dialog-content/,
    state: 'the delete confirmation',
    ui: 'react',
    reason: "React's confirmation wraps its message in role=\"alert-dialog-content\", which is not a role; Angular's does not.",
  },
];

const ADA = 'Ada Finch';
let library: Locator;

test.describe('the library', () => {
  test.beforeEach(async ({ page, instance }) => {
    await hang(instance, 'Count Orlov', { aliases: ['the Count'], identity: 'A Russian count in exile.', outfit: ['Monocle'] });
    await hang(instance, 'The Voice in the Pipes', { humanoid: false });
    await hang(instance, 'Mrs Brown', { folder: 'Tradesmen' });
    library = await openLibrary(page);
  });

  test('the browser', async ({ page, ui }) => {
    await audit(page, ui, 'the library at rest', KNOWN);

    await row(library, 'Count Orlov').getByRole('button', { name: 'More actions' }).click();
    await expect(page.getByRole('menu')).toBeVisible();
    await audit(page, ui, "a row's menu open", KNOWN);
    await page.keyboard.press('Escape');

    await library.getByRole('button', { name: 'Select' }).click();
    await library.getByRole('checkbox', { name: 'Select Count Orlov' }).check();
    await expect(library.getByText('1 selected')).toBeVisible();
    await audit(page, ui, 'select mode', KNOWN);

    await library.getByRole('searchbox').fill('zzzz');
    await expect(library.getByText('No disguise answers to that.')).toBeVisible();
    await audit(page, ui, 'nothing found', KNOWN);
  });

  test('the editor', async ({ page, ui }) => {
    await library.getByRole('button', { name: '+ New Disguise' }).click();
    const editor = page.getByRole('dialog', { name: 'New disguise' });
    await editor.getByText('Image prompts (optional)').click();
    await expect(editor.getByRole('textbox', { name: 'Complete' })).toBeVisible();
    await audit(page, ui, 'a new disguise', KNOWN);
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(editor.getByRole('alert')).toBeVisible();
    await audit(page, ui, 'a refused disguise', KNOWN);
    await editor.getByRole('button', { name: 'Cancel' }).click();

    await choose(library, 'Count Orlov', 'Edit');
    const existing = page.getByRole('dialog', { name: 'Edit Count Orlov' });
    await expect(existing.getByText('No portrait yet.')).toBeVisible();
    await expect(existing.getByText('No letters are waiting.')).toBeVisible();
    await audit(page, ui, 'a disguise being edited', KNOWN);
  });

  test('the dialogs beside it', async ({ page, ui }) => {
    await library.getByRole('button', { name: 'Copy from a Character…' }).click();
    await expect(page.getByRole('dialog', { name: 'Copy from a Character' })).toBeVisible();
    await audit(page, ui, 'the copy dialog', KNOWN);
    await page.keyboard.press('Escape');

    await choose(library, 'Count Orlov', 'Copy to folder…');
    await page.getByRole('option', { name: 'Tradesmen' }).click();
    await expect(page.getByRole('button', { name: 'Copy', exact: true })).toHaveCSS('opacity', '1');
    await audit(page, ui, 'the folder picker', KNOWN);
    await page.keyboard.press('Escape');

    await choose(library, 'Count Orlov', 'Move to another shelf…');
    await expect(page.getByRole('combobox', { name: 'Destination' })).toBeVisible();
    await audit(page, ui, 'the transfer dialog', KNOWN);
    await page.keyboard.press('Escape');

    await choose(library, 'Count Orlov', 'Delete');
    await expect(page.getByRole('alertdialog')).toBeVisible();
    await audit(page, ui, 'the delete confirmation', KNOWN);
  });

  test('at a phone width', async ({ page, ui }) => {
    // Tall enough that no row lies half under the list's sticky footer, where its menu button measures short.
    await page.setViewportSize({ width: 420, height: 1100 });
    await expect(row(library, 'Count Orlov')).toBeVisible();
    await audit(page, ui, 'narrow: the library', KNOWN);
  });
});

// Before the Salon's: the chat list behind the form must hold no chat, whose card has findings of its own.
test.describe('in New Chat', () => {
  notPortedYet('L2', 'New Chat, whose form holds a place for "Arrives as"');

  test('"Arrives as"', async ({ page, ui, instance }) => {
    await hang(instance, 'Count Orlov');
    await character(instance, ADA);
    await page.goto('/workspace?open=salon-list');
    await page.getByRole('link', { name: 'New Chat', exact: true }).click();
    const form = page.getByRole('dialog', { name: /^Start Chat/ });
    await form.getByRole('button', { name: new RegExp(ADA) }).first().click();
    await form.getByRole('button', { name: 'More options' }).click();
    await form.getByRole('button', { name: `${ADA} As themself` }).click();
    await form.getByRole('radio', { name: /Count Orlov/ }).check();
    await expect(form.getByRole('checkbox', { name: 'The company knows who it is' })).toBeVisible();
    await audit(page, ui, '"Arrives as", a disguise chosen', KNOWN);
  });
});

test.describe('in the Salon', () => {
  notPortedYet('L4', 'the participant card, whose mask button opens A Change of Face');

  test('A Change of Face', async ({ page, ui, instance }) => {
    await hang(instance, 'Count Orlov', { outfit: ['Monocle'] });
    await page.goto(`/salon/${await chatWith(instance, 'At the Hotel Splendide', await character(instance, ADA))}`);
    await page.getByRole('button', { name: new RegExp(`^${ADA}.*, expand sidebar$`) }).click();
    await page.getByRole('button', { name: `A change of face for ${ADA}` }).click();
    const dialog = page.getByRole('dialog', { name: 'A Change of Face' });
    await dialog.getByRole('button', { name: /Count Orlov/ }).click();
    await expect(dialog.getByText('Comes dressed in')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Put It On' })).toHaveCSS('opacity', '1');
    await audit(page, ui, 'A Change of Face, a disguise chosen', KNOWN);
  });
});
