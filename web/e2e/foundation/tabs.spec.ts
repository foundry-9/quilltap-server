/**
 * Opening and closing tabs (5.0 port, row A8): the workspace's tab strip, the
 * address and the browser's title follow what the rail opens, a tab closes by
 * its close button and by the keyboard, the last tab closes into Home, and
 * the open tabs come back after a reload.
 *
 * It asks nothing of what a tab shows, so it passes while a surface is still
 * the not-ported pane in the Angular app.
 */

import type { Page } from '@playwright/test';

import { expect, test } from '../support/harness';

const HOME = 'Home';
const CHARACTERS = 'Characters · Aurora';
const SETTINGS = 'Settings · The Foundry';

const rail = (page: Page) => page.getByRole('complementary', { name: 'Main navigation' });
const strip = (page: Page) => page.getByRole('tablist');
const tab = (page: Page, name: string) => strip(page).getByRole('tab', { name, exact: true });

/** The close button of the tab named. It is hidden from assistive technology (the keyboard closes a tab with Delete), so it is found by its theme hook. */
const closeButton = (page: Page, name: string) =>
  page.locator('.qt-tab').filter({ has: page.getByRole('tab', { name, exact: true }) }).locator('.qt-tab-close');

/**
 * The titles in the strip, in order, the one in front marked with a star.
 * Read in one call: a list read tab by tab can meet a tab that has just closed.
 */
function tabsShown(page: Page): Promise<string[]> {
  return strip(page)
    .getByRole('tab')
    .evaluateAll((tabs) => tabs.map((one) => `${one.textContent?.trim() ?? ''}${one.getAttribute('aria-selected') === 'true' ? '*' : ''}`));
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/workspace\?open=home$/);
  await expect.poll(() => tabsShown(page)).toEqual([`${HOME}*`]);
});

test('the rail opens tabs, and the address and the title follow the one in front', async ({ page }) => {
  await rail(page).getByRole('link', { name: 'Characters' }).click();
  await expect.poll(() => tabsShown(page)).toEqual([HOME, `${CHARACTERS}*`]);
  await expect(page).toHaveURL(/\/workspace\?open=aurora$/);
  await expect(page).toHaveTitle('Characters · Aurora — Quilltap');

  await rail(page).getByRole('link', { name: 'Settings' }).click();
  await expect.poll(() => tabsShown(page)).toEqual([HOME, CHARACTERS, `${SETTINGS}*`]);
  await expect(page).toHaveURL(/\/workspace\?open=settings$/);
  await expect(page).toHaveTitle('Settings · The Foundry — Quilltap');

  await test.step('opening what is already open brings it to the front and adds no tab', async () => {
    await rail(page).getByRole('link', { name: 'Characters' }).click();
    await expect.poll(() => tabsShown(page)).toEqual([HOME, `${CHARACTERS}*`, SETTINGS]);
    await expect(page).toHaveURL(/\/workspace\?open=aurora$/);
  });

  await test.step('choosing a tab in the strip brings it to the front', async () => {
    await tab(page, HOME).click();
    await expect.poll(() => tabsShown(page)).toEqual([`${HOME}*`, CHARACTERS, SETTINGS]);
    await expect(page).toHaveURL(/\/workspace\?open=home$/);
    await expect(page).toHaveTitle('Quilltap');
  });
});

test('a tab closes by its close button and by the keyboard', async ({ page }) => {
  await rail(page).getByRole('link', { name: 'Characters' }).click();
  await rail(page).getByRole('link', { name: 'Settings' }).click();
  await expect.poll(() => tabsShown(page)).toEqual([HOME, CHARACTERS, `${SETTINGS}*`]);

  await test.step('closing a tab behind the front one leaves the front one where it is', async () => {
    await closeButton(page, CHARACTERS).click();
    await expect.poll(() => tabsShown(page)).toEqual([HOME, `${SETTINGS}*`]);
    await expect(page).toHaveURL(/\/workspace\?open=settings$/);
  });

  await test.step('Delete on the focused tab closes it, and its neighbour comes to the front', async () => {
    await tab(page, SETTINGS).focus();
    await page.keyboard.press('Delete');
    await expect.poll(() => tabsShown(page)).toEqual([`${HOME}*`]);
    await expect(page).toHaveURL(/\/workspace\?open=home$/);
    await expect(page).toHaveTitle('Quilltap');
  });
});

test('closing the last tab leaves Home', async ({ page }) => {
  await rail(page).getByRole('link', { name: 'Settings' }).click();
  await closeButton(page, HOME).click();
  await expect.poll(() => tabsShown(page)).toEqual([`${SETTINGS}*`]);

  await closeButton(page, SETTINGS).click();
  await expect.poll(() => tabsShown(page)).toEqual([`${HOME}*`]);
  await expect(page).toHaveURL(/\/workspace\?open=home$/);
});

test('the open tabs come back after a reload', async ({ page }) => {
  await rail(page).getByRole('link', { name: 'Characters' }).click();
  await rail(page).getByRole('link', { name: 'Settings' }).click();
  await tab(page, CHARACTERS).click();
  await expect.poll(() => tabsShown(page)).toEqual([HOME, `${CHARACTERS}*`, SETTINGS]);

  // The layout is saved a moment after the last change, with nothing on screen
  // to say so: wait for the saved copy itself to name the tab in front.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const key = Object.keys(localStorage).find((name) => name.startsWith('quilltap.workspace.layout'));
        const saved = key ? (JSON.parse(localStorage.getItem(key) ?? '{}') as { tabs?: Record<string, { kind: string }>; panes?: { left?: { order: string[]; activeTabId: string } } }) : {};
        const left = saved.panes?.left;
        return left ? { open: left.order.map((id) => saved.tabs?.[id]?.kind), front: saved.tabs?.[left.activeTabId]?.kind } : null;
      }),
    )
    .toEqual({ open: ['home', 'aurora', 'settings'], front: 'aurora' });

  await page.reload();
  await expect.poll(() => tabsShown(page)).toEqual([HOME, `${CHARACTERS}*`, SETTINGS]);
  await expect(page).toHaveURL(/\/workspace\?open=aurora$/);
});
