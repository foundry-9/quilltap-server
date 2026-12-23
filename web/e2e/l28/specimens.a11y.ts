/**
 * axe over Calliope's specimen gallery and inspector (5.0 port, lane L28): the
 * gallery whole, both modes side by side, a search nothing answers, inspect
 * mode, the inspector's panel, and the gallery in a narrow window.
 */

import type { Page } from '@playwright/test';

import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';

/**
 * Each is in the markup of a specimen, the same on both UIs: a part of the app
 * drawn out of its place. React's specimens are frozen (decision D16), so they
 * are recorded and reported, not fixed.
 */
const KNOWN: readonly KnownFinding[] = [
  {
    state: 'the whole gallery',
    ui: 'both',
    rule: 'aria-required-children',
    target: /\[role="tablist"\]$/,
    reason: 'A specimen tab strip is a tablist whose tabs show a close button that is not hidden from assistive technology, as the real strip hides it.',
  },
  {
    state: 'the whole gallery',
    ui: 'both',
    rule: 'aria-required-parent',
    target: /\.qt-tab-select\[role="tab"\]/,
    reason: 'In the workspace, pane chrome and pane switch specimens the tab strip around the tabs has no tablist role.',
  },
  {
    state: 'the whole gallery',
    ui: 'both',
    rule: 'link-name',
    target: /\.qt-collapsed-nav-button\[data-nav="characters"\]/,
    reason: 'The rail label specimen names its link only by the label, which is shown on a narrow screen alone; the real link carries an aria-label.',
  },
  {
    state: 'the whole gallery',
    ui: 'both',
    rule: 'scrollable-region-focusable',
    target: /\[data-specimen-stage="(light|dark)"\](\[data-inspect-target=""\])?$/,
    sometimes: true,
    reason:
      "A specimen's stage scrolls when its content is wider than the stage, and nothing in it takes focus. Whether it is wider depends on the fonts the platform measures text with: " +
      'on the CI runners (Linux) the resume card picture and title specimens overflow their light stage, and on macOS none does. The stage is React\'s markup, the same on both UIs.',
  },
];

const search = (page: Page) => page.getByRole('searchbox', { name: 'Search the specimens' });

test.beforeEach(async ({ page }) => {
  await page.goto('/workspace?open=theme-specimens');
  await expect(page.getByRole('heading', { level: 1, name: 'Theme Gallery' })).toBeVisible();
});

test('the gallery passes axe', async ({ page, ui }) => {
  await audit(page, ui, 'the whole gallery', KNOWN);

  await search(page).fill('qt-card');
  await page.getByRole('radio', { name: 'Side by side' }).click();
  await expect(page.getByRole('article').first()).toBeVisible();
  await audit(page, ui, 'light and dark side by side', KNOWN);

  await search(page).fill('nothing answers to this');
  await expect(page.getByText('No hook answers to that description.')).toBeVisible();
  await audit(page, ui, 'a search nothing answers', KNOWN);
});

test('the inspector passes axe', async ({ page, ui }) => {
  await search(page).fill('qt-card');
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await expect(page.getByText('Inspecting: point at anything, click to choose it. Escape stops.')).toBeVisible();
  await audit(page, ui, 'inspect mode on', KNOWN);

  await page.getByRole('complementary', { name: 'Main navigation' }).getByRole('link', { name: 'Characters' }).click();
  await expect(page.getByRole('complementary', { name: 'The inspector' })).toBeVisible();
  await page.keyboard.press('Escape');
  await audit(page, ui, 'an element inspected', KNOWN);
});

test('the gallery passes axe in a narrow window', async ({ page, ui }) => {
  await search(page).fill('qt-card');
  await page.setViewportSize({ width: 420, height: 800 });
  await expect(page.getByRole('combobox', { name: 'Go to a surface' })).toBeVisible();
  await audit(page, ui, 'a narrow window', KNOWN);
});
