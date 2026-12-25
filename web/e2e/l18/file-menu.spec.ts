/**
 * Where a file's ⋮ menu is drawn on the Files tab. The menu is fixed to the
 * window beside its button, inside a card that lifts while the pointer is on
 * it. A lift that eases away while the menu is open holds the menu for as long
 * as it lasts: it is drawn far from its button, and an entry given focus then
 * scrolls the tab, which shuts the menu.
 */

import type { Page } from '@playwright/test';

import { expect, test } from '../support/harness';
import { filesIn, uploadsStore } from './library';

const ENTRIES = ['Open', 'Rename', 'Move to…', 'Copy to…', 'Hard link to…', 'Download', 'Delete'];

const dots = (page: Page) => page.getByRole('button', { name: 'Actions for ledger.txt' });

test.beforeEach(async ({ page, instance }) => {
  // The tests of a file share an instance: the first to come files it.
  const store = await uploadsStore(instance);
  if (!(await filesIn(instance, store)).includes('ledger.txt')) {
    const content = Buffer.from('Tea, two shillings.').toString('base64');
    await instance.api(`/api/v1/mount-points/${store}/files/ledger.txt`, { method: 'PUT', body: { content, encoding: 'base64' } });
  }
  // Tall enough for the menu to open downward, over the card under the list.
  await page.setViewportSize({ width: 1280, height: 1100 });
  await page.goto('/workspace?open=files');
  await expect(dots(page)).toBeVisible();
});

test('the menu is beside its button from the first frame it is drawn in', async ({ page }) => {
  await dots(page).hover();
  // The pointer has lifted the card, all the way.
  await expect.poll(() => dots(page).evaluate((button) => getComputedStyle(button.closest('.qt-card-interactive')!).translate)).toBe('0px -2px');

  const gaps = await dots(page).evaluate(async (button: HTMLElement) => {
    button.click();
    const seen: number[] = [];
    // Longer than any easing of the card: half a second of frames.
    for (const until = performance.now() + 500; performance.now() < until; ) {
      await new Promise(requestAnimationFrame);
      const menu = document.querySelector('[role="menu"]');
      if (menu) seen.push(Math.round(menu.getBoundingClientRect().top - button.getBoundingClientRect().bottom));
    }
    return seen;
  });
  expect(gaps.length).toBeGreaterThan(0);
  expect(gaps.filter((gap) => gap < 0 || gap > 12)).toEqual([]);
});

test('giving an entry focus as the menu opens does not shut it', async ({ page }) => {
  await dots(page).hover();
  await expect.poll(() => dots(page).evaluate((button) => getComputedStyle(button.closest('.qt-card-interactive')!).translate)).toBe('0px -2px');

  // As a screen reader or a script gives focus: the browser may scroll to the
  // entry, and hears of the scroll a frame later.
  const focused = await dots(page).evaluate(async (button: HTMLElement) => {
    const frame = () => new Promise(requestAnimationFrame);
    button.click();
    const move = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((entry) => entry.textContent === 'Move to…');
    while (!move()) await frame();
    move()!.focus();
    for (let i = 0; i < 5; i++) await frame();
    return document.activeElement?.textContent;
  });
  expect(focused).toBe('Move to…');
});

test('every entry can be pressed, over the card under a short list', async ({ page }) => {
  await dots(page).click();
  await expect(page.getByRole('menuitem')).toHaveText(ENTRIES);
  // The menu reaches the card, or there is nothing here to prove.
  const heading = await page.getByRole('heading', { name: 'About Quilltap Uploads' }).boundingBox();
  await expect.poll(async () => {
    const menu = await page.getByRole('menu').boundingBox();
    return menu!.y + menu!.height > heading!.y;
  }).toBe(true);
  for (const name of ENTRIES) {
    await page.getByRole('menuitem', { name, exact: true }).click({ trial: true, timeout: 2000 });
  }
});
