/**
 * Calliope's specimen gallery (5.0 port, lane L28): the tab shows every hook
 * of the theme catalogue in each of its variants and states, finds one by its
 * name or class, and draws light and dark side by side.
 */

import type { Page } from '@playwright/test';

import { HOOKS } from '../../../lib/themes/hooks';
import { specimenInstances } from '../../../lib/ui/theme/specimen-instances';
import { expect, test } from '../support/harness';

const specimens = (page: Page) => page.getByRole('article');
const search = (page: Page) => page.getByRole('searchbox', { name: 'Search the specimens' });

/** What the gallery must draw: each hook, the selector each instance answers to and the words above it. */
const CATALOGUE = HOOKS.map((hook) => ({
  className: hook.className,
  label: hook.label,
  instances: specimenInstances(hook).map((instance) => ({ label: instance.label, selector: instance.selector })),
}));

test.beforeEach(async ({ page }) => {
  await page.goto('/workspace?open=theme-specimens');
  await expect(page.getByRole('heading', { level: 1, name: 'Theme Gallery' })).toBeVisible();
  await expect(specimens(page)).toHaveCount(CATALOGUE.length);
});

test('every catalogued hook is shown, in every variant and state', async ({ page }) => {
  // Read in one call: the gallery has hundreds of stages.
  const missing = await specimens(page).evaluateAll((articles, catalogue) => {
    const out: string[] = [];
    for (const hook of catalogue) {
      const article = articles.find((one) => one.getAttribute('aria-labelledby') === `specimen-${hook.className}`);
      if (!article) {
        out.push(`.${hook.className}: no specimen`);
        continue;
      }
      const words = article.textContent ?? '';
      if (!words.includes(hook.label)) out.push(`.${hook.className}: not named "${hook.label}"`);
      if (!words.includes(`.${hook.className}`)) out.push(`.${hook.className}: its class is not said`);
      for (const instance of hook.instances) {
        if (!article.querySelector(instance.selector)) out.push(`${instance.selector}: not drawn`);
        if (!words.includes(instance.label)) out.push(`.${hook.className}: "${instance.label}" is not said`);
      }
    }
    return out;
  }, CATALOGUE);
  expect(missing).toEqual([]);
  await expect(page.getByText('No specimen has been drawn for this hook yet.')).toHaveCount(0);
});

test('a search narrows the gallery to what answers it', async ({ page }) => {
  const surfaces = page.getByRole('navigation', { name: 'Surfaces' });
  const everySurface = await surfaces.getByRole('button').count();

  await search(page).fill('qt-tooltip');
  await expect.poll(() => specimens(page).count()).toBeLessThan(10);
  await expect(specimens(page).getByText('.qt-tooltip', { exact: true })).toBeVisible();
  expect(await surfaces.getByRole('button').count()).toBeLessThan(everySurface);

  await search(page).fill('nothing answers to this');
  await expect(page.getByText('No hook answers to that description.')).toBeVisible();
  await expect(surfaces.getByText('No surface answers.')).toBeVisible();

  await search(page).fill('');
  await expect(specimens(page)).toHaveCount(CATALOGUE.length);
});

test('a surface in the list is gone to, and its heading takes the focus', async ({ page }) => {
  await page.getByRole('navigation', { name: 'Surfaces' }).getByRole('button').last().click();
  const heading = page.getByRole('heading', { level: 2 }).last();
  await expect(heading).toBeFocused();
});

test('the specimens are drawn in one mode or in both', async ({ page }) => {
  await search(page).fill('qt-tooltip');
  await expect.poll(() => specimens(page).count()).toBeLessThan(10);
  const specimen = specimens(page).filter({ has: page.getByText('.qt-tooltip', { exact: true }) });
  await expect(specimen.locator('.qt-tooltip')).toHaveCount(1);
  const mode = page.getByRole('radiogroup', { name: 'Mode the specimens are drawn in' });
  await expect(mode.getByRole('radio', { name: 'As the window' })).toBeChecked();

  await mode.getByRole('radio', { name: 'Side by side' }).click();
  await expect(specimen.locator('.qt-tooltip')).toHaveCount(2);
  await expect(specimen.locator('.dark .qt-tooltip')).toHaveCount(1);

  await mode.getByRole('radio', { name: 'Dark', exact: true }).click();
  await expect(specimen.locator('.qt-tooltip')).toHaveCount(1);
  await expect(specimen.locator('.dark .qt-tooltip')).toHaveCount(1);

  await mode.getByRole('radio', { name: 'Light', exact: true }).click();
  await expect(specimen.locator('.dark .qt-tooltip')).toHaveCount(0);
  await expect(specimen.locator('.qt-tooltip')).toHaveCount(1);
});

test('a link in a specimen goes nowhere', async ({ page }) => {
  await search(page).fill('qt-wikilink');
  await specimens(page).getByRole('link', { name: 'The Specimen Page' }).first().click();
  await expect(page).toHaveURL(/\/workspace\?open=theme-specimens$/);
});
