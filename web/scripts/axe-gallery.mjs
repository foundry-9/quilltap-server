#!/usr/bin/env node
/**
 * axe-gallery: run axe-core over the primitives gallery in a real browser
 * (5.0 port, row A4). The jsdom spec beside the gallery
 * (`web/src/app/ui/gallery/primitives-gallery.spec.ts`) is the committed
 * proof; this adds what jsdom cannot do: layout, paint and so colour contrast.
 *
 *   node web/scripts/axe-gallery.mjs [base-url]      (default http://localhost:3000)
 *
 * It needs a Quilltap server answering pages with the Angular app
 * (`QUILLTAP_UI=angular`, see docs/developer/DEVELOPMENT.md), and Playwright
 * with its Chromium (`axe-run.mjs` says where Playwright is looked for).
 *
 * It opens `<base-url>/gallery`, runs axe with the WCAG 2.2 AA tags at rest
 * and again with each overlay open (the gallery's buttons carry stable
 * `data-testid`s), prints one summary line per pass and every violation, and
 * exits 1 when there is any violation, 2 when it could not run.
 */

import { runAxe } from './axe-run.mjs';

/**
 * The passes after the one at rest. `open` draws the overlay, `ready` is its
 * mark in the page, and `close` puts the page back for the next pass.
 */
const pressEscape = async (page) => page.keyboard.press('Escape');
const click = (testId) => async (page) => page.click(`[data-testid="${testId}"]`);
const PASSES = [
  { label: 'modal open', open: click('gallery-open-modal'), ready: '[data-testid="gallery-modal"]', close: pressEscape },
  { label: 'wizard modal open', open: click('gallery-open-wizard'), ready: '.qt-dialog[role="dialog"]', close: pressEscape },
  { label: 'memory cascade dialog open', open: click('gallery-open-memory-cascade'), ready: '.qt-dialog[role="alertdialog"]', close: pressEscape },
  {
    label: 'floating dialog open',
    open: click('gallery-open-floating'),
    ready: '.qt-floating-dialog',
    close: async (page) => page.click('.qt-floating-dialog-close'),
  },
  {
    label: 'slide-over panel open',
    open: click('gallery-open-slide-over'),
    ready: '.qt-slide-over-panel[data-open="true"]',
    close: async (page) => page.click('.qt-slide-over-panel[data-open="true"] button[aria-label="Close panel"]'),
  },
  { label: 'delete-confirm popover open', open: click('gallery-open-popover'), ready: '.qt-popover[role="alertdialog"]', close: pressEscape },
  { label: 'an alert open', open: click('gallery-open-alert'), ready: '.qt-dialog[role="alertdialog"]', close: pressEscape },
  { label: 'an alert with buttons open', open: click('gallery-open-alert-buttons'), ready: '.qt-dialog[role="alertdialog"]', close: pressEscape },
  { label: 'a confirmation open', open: click('gallery-open-confirm'), ready: '.qt-dialog[role="alertdialog"]', close: pressEscape },
  {
    label: 'a destructive confirmation open',
    open: click('gallery-open-confirm-danger'),
    ready: '.qt-dialog[role="alertdialog"] .qt-button-destructive',
    close: pressEscape,
  },
  { label: 'a prompt open', open: click('gallery-open-prompt'), ready: '.qt-dialog[role="dialog"] input', close: pressEscape },
  {
    label: 'four toasts showing',
    open: async (page) => {
      for (const kind of ['success', 'info', 'warning', 'error']) await page.click(`[data-testid="gallery-toast-${kind}"]`);
    },
    ready: '[data-toast-id] .qt-toast-action',
    // Pressed in the page, all at once: a toast that times out between being found and being clicked would stall a click from here.
    close: async (page) =>
      page.evaluate(() => {
        for (const button of document.querySelectorAll('[data-toast-id] .qt-toast-close')) button.click();
      }),
  },
  {
    label: 'typeahead menu open',
    open: async (page) => {
      // The menu is fixed to the window beside its field: with the field scrolled away it is off screen, and axe
      // (rightly) skips what cannot be seen. Filling a field does not scroll to it, so this does.
      await page.locator('#gallery-emoji').scrollIntoViewIfNeeded();
      await page.fill('#gallery-emoji', '');
      await page.type('#gallery-emoji', ':lan');
    },
    ready: '.qt-typeahead-menu[role="listbox"] [role="option"]',
    close: pressEscape,
  },
  {
    label: 'tooltip showing',
    open: async (page) => page.focus('button[aria-label="Copy the example text"]'),
    ready: '.qt-tooltip[role="tooltip"]',
    close: pressEscape,
  },
  {
    label: 'pane dialog open',
    open: async (page) => {
      await page.click('[data-testid="gallery-open-pane"]');
      await page.click('[data-testid="gallery-open-pane-modal"]');
    },
    ready: 'qt-pane-dialog-host [data-qt-modal]',
    close: async (page) => {
      await page.keyboard.press('Escape');
      await page.click('[data-testid="gallery-open-pane"]');
    },
  },
];

await runAxe({
  name: 'axe-gallery',
  path: '/gallery',
  ready: 'qt-primitives-gallery [data-testid="primitives-gallery"]',
  passes: PASSES,
});
