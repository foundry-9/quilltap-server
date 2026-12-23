/**
 * axe over the workspace shell (5.0 port, row A8): at rest, with tabs open
 * (what `tabs.spec.ts` visits), and in the states `web/scripts/axe-shell.mjs`
 * covered before it was folded in here: a group's menu, the profile menu, a
 * panel, the shortcut dialog, search results, a split workspace, and, at a
 * phone's width, the drawer shut, open, and with a group's sheet over it.
 *
 * It audits the shell, not what a tab shows: a lane audits its own surface.
 */

import type { Page } from '@playwright/test';

import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';

/** Nothing known: every state here passes on both UIs. */
const KNOWN: readonly KnownFinding[] = [];

const PHONE = { width: 420, height: 800 };

const rail = (page: Page) => page.getByRole('complementary', { name: 'Main navigation' });

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('tab', { name: 'Home' })).toHaveAttribute('aria-selected', 'true');
});

test('the shell at rest and with tabs open', async ({ page, ui }) => {
  await audit(page, ui, 'the workspace at rest', KNOWN);

  await rail(page).getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByRole('tab', { name: 'Settings · The Foundry' })).toHaveAttribute('aria-selected', 'true');
  await audit(page, ui, 'a second tab open', KNOWN);

  await page.keyboard.press('ControlOrMeta+Alt+Backslash');
  await expect(page.getByRole('tablist')).toHaveCount(2);
  await audit(page, ui, 'the workspace split', KNOWN);
});

test('the rail: a group menu, the profile menu and a panel', async ({ page, ui }) => {
  await rail(page).getByRole('button', { name: 'Conversations' }).click();
  await expect(page.getByRole('menu').getByRole('menuitem').first()).toBeVisible();
  await audit(page, ui, "a group's menu open", KNOWN);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();

  await rail(page).getByRole('button', { name: 'Profile menu' }).click();
  await expect(page.getByRole('menu').getByRole('menuitem').first()).toBeVisible();
  await audit(page, ui, 'the profile menu open', KNOWN);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();

  await rail(page).getByRole('button', { name: 'Quick-hide' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await audit(page, ui, 'a panel open', KNOWN);
});

test('the shortcut dialog and search results', async ({ page, ui }) => {
  await page.keyboard.press('Shift+?');
  await expect(page.getByRole('dialog')).toBeVisible();
  await audit(page, ui, 'the shortcut dialog open', KNOWN);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();

  await page.keyboard.press('ControlOrMeta+k');
  const search = page.getByRole('combobox', { name: 'Search' });
  await expect(search).toBeFocused();
  await search.fill('zzzz');
  await expect(page.getByText('No results found')).toBeVisible();
  await audit(page, ui, 'search with no results', KNOWN);
});

test('at a phone width: the drawer shut, open, and under a group sheet', async ({ page, ui }) => {
  await page.setViewportSize(PHONE);
  const drawer = page.locator('.qt-left-sidebar');
  await expect(drawer).toHaveAttribute('data-drawer', 'closed');
  await audit(page, ui, 'narrow: the drawer shut', KNOWN);

  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await expect(drawer).toHaveAttribute('data-drawer', 'open');
  await audit(page, ui, 'narrow: the drawer open', KNOWN);

  await drawer.getByRole('button', { name: 'Library' }).click();
  await expect(page.getByRole('menu').getByRole('menuitem').first()).toBeVisible();
  await audit(page, ui, "narrow: a group's sheet over the drawer", KNOWN);
});
