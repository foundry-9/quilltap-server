/**
 * axe over the primitives gallery (5.0 port, rows A4 and A8): `/gallery` at
 * rest and with each overlay open, the passes `web/scripts/axe-gallery.mjs`
 * made before it was folded in here.
 *
 * The gallery is a development page of the Angular app only, deleted at
 * cutover; React has no such page.
 */

import type { Locator, Page } from '@playwright/test';

import { audit, type KnownFinding } from '../support/axe';
import { expect, recordedDifference, test } from '../support/harness';

recordedDifference('the primitives gallery (/gallery) is a development page of the Angular app; spec 2 §9, A4');

const KNOWN: readonly KnownFinding[] = [
  {
    state: /./,
    ui: 'angular',
    rule: 'color-contrast',
    target: /^\.hljs-attr$/,
    reason:
      "A7's editor section: a highlighted JSON key in a code block is #61afef on #eeeff1, 2.05:1 against the 4.5:1 that 1.4.3 asks. " +
      'The colour is the shared highlight palette (app/styles/qt-components/_content.css). Reported to the coordinator with A8; not fixed here.',
  },
];

interface Pass {
  state: string;
  open: (page: Page) => Promise<unknown>;
  /** What is on screen once it is open, and gone once it is closed. */
  shown: (page: Page) => Locator;
  close: (page: Page) => Promise<unknown>;
}

const press = (name: string) => (page: Page) => page.getByRole('button', { name, exact: true }).click();
const escape = (page: Page) => page.keyboard.press('Escape');
// By the dialog's theme hook as well as its role: the gallery's closed slide-over panel keeps the dialog role.
const dialog = (page: Page) => page.locator('.qt-dialog[role="dialog"]');
const alertDialog = (page: Page) => page.getByRole('alertdialog');

const PASSES: readonly Pass[] = [
  { state: 'a modal open', open: press('Modal'), shown: dialog, close: escape },
  { state: 'a wizard modal open', open: press('Wizard modal'), shown: dialog, close: escape },
  { state: 'the memory cascade dialog open', open: press('Memory cascade dialog'), shown: alertDialog, close: escape },
  {
    state: 'a floating dialog open',
    open: press('Floating dialog'),
    shown: (page) => page.locator('.qt-floating-dialog'),
    close: (page) => page.locator('.qt-floating-dialog').getByRole('button', { name: 'Close', exact: true }).click(),
  },
  {
    state: 'a slide-over panel open',
    open: press('Slide-over panel'),
    // The closed panel stays in the page, slid away and inert.
    shown: (page) => page.locator('.qt-slide-over-panel:not([inert])'),
    close: (page) => page.getByRole('button', { name: 'Close panel' }).click(),
  },
  { state: 'a delete-confirm popover open', open: press('Delete-confirm popover'), shown: alertDialog, close: escape },
  { state: 'an alert open', open: press('Alert'), shown: alertDialog, close: escape },
  { state: 'an alert with buttons open', open: press('Alert with buttons'), shown: alertDialog, close: escape },
  { state: 'a confirmation open', open: press('Confirmation'), shown: alertDialog, close: escape },
  { state: 'a destructive confirmation open', open: press('Destructive confirmation'), shown: alertDialog, close: escape },
  { state: 'a prompt open', open: press('Prompt'), shown: (page) => dialog(page).getByRole('textbox'), close: escape },
  {
    state: 'four toasts showing',
    open: async (page) => {
      for (const name of ['Success', 'Information', 'Warning', 'Error with an action']) await press(name)(page);
    },
    // A toast has no hook of its own in the catalogue; each has one Dismiss button.
    shown: (page) => page.getByRole('button', { name: 'Dismiss' }).nth(3),
    // Pressed in the page, all at once: a toast that times out between being found and being pressed would stall a press from here.
    close: (page) => page.getByRole('button', { name: 'Dismiss' }).evaluateAll((buttons) => buttons.forEach((button) => (button as HTMLElement).click())),
  },
  {
    state: 'the typeahead menu open',
    open: async (page) => {
      // The menu is fixed to the window beside its field: with the field scrolled away it is off screen, and axe
      // (rightly) skips what cannot be seen.
      const field = page.getByRole('combobox', { name: /^Emoji field/ });
      await field.scrollIntoViewIfNeeded();
      await field.fill('');
      await field.pressSequentially(':lan');
    },
    shown: (page) => page.getByRole('listbox').getByRole('option').first(),
    close: escape,
  },
  {
    state: 'a tooltip showing',
    open: (page) => page.getByRole('button', { name: 'Copy the example text', exact: true }).focus(),
    // The bubble repeats its trigger's name, so it is hidden from assistive technology: found by its hook.
    shown: (page) => page.locator('.qt-tooltip'),
    close: escape,
  },
  {
    state: 'a dialog open in a pane',
    open: async (page) => {
      await press('Mount the pane')(page);
      await press('Open a dialog in the pane')(page);
    },
    shown: (page) => dialog(page).filter({ hasText: 'Pane dialog' }),
    close: async (page) => {
      await escape(page);
      await press('Remove the pane')(page);
    },
  },
];

test('the gallery passes axe at rest and with each overlay open', async ({ page, ui }) => {
  await page.goto('/gallery');
  await expect(page.getByRole('button', { name: 'Modal', exact: true })).toBeVisible();
  await audit(page, ui, 'the gallery at rest', KNOWN);

  for (const pass of PASSES) {
    await test.step(pass.state, async () => {
      await pass.open(page);
      await expect(pass.shown(page)).toBeVisible();
      await audit(page, ui, pass.state, KNOWN);
      await pass.close(page);
      await expect(pass.shown(page)).toBeHidden();
    });
  }
});
