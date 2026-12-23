/**
 * Calliope's inspector (5.0 port, lane L28): inspect mode names the hook of
 * what is pointed at and chosen, keeps the click from the app, and stops with
 * Escape; the gallery and the inspector lead to each other.
 */

import type { Page } from '@playwright/test';

import { expect, test } from '../support/harness';

const rail = (page: Page) => page.getByRole('complementary', { name: 'Main navigation' });
const inspector = (page: Page) => page.getByRole('complementary', { name: 'The inspector' });
const hookChosen = (page: Page) => inspector(page).getByRole('region', { name: 'The hook' });
const banner = (page: Page) => page.getByText('Inspecting: point at anything, click to choose it. Escape stops.');
const search = (page: Page) => page.getByRole('searchbox', { name: 'Search the specimens' });

test.beforeEach(async ({ page }) => {
  await page.goto('/workspace?open=theme-specimens');
  await expect(page.getByRole('heading', { level: 1, name: 'Theme Gallery' })).toBeVisible();
});

test('inspect mode names the hook of what is chosen, and the app never hears the click', async ({ page }) => {
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Inspecting', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(banner(page)).toBeVisible();

  const characters = rail(page).getByRole('link', { name: 'Characters' });
  await characters.hover();
  await expect(page.getByText(/ · \.qt-collapsed-nav-button$/)).toBeVisible();

  await characters.click();
  await expect(hookChosen(page)).toContainText('.qt-collapsed-nav-button');
  await expect(hookChosen(page)).toContainText('data-nav="characters"');
  await expect(inspector(page).getByRole('region', { name: 'Tokens that style it' }).getByRole('listitem').first()).toBeVisible();
  await expect(page).toHaveURL(/\/workspace\?open=theme-specimens$/);

  await test.step('Escape stops, the choice stays, and the app answers again', async () => {
    await page.keyboard.press('Escape');
    await expect(banner(page)).toBeHidden();
    await expect(page.getByRole('button', { name: 'Inspect', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await expect(inspector(page)).toBeVisible();
    await inspector(page).getByRole('button', { name: 'Close the inspector' }).click();
    await expect(inspector(page)).toBeHidden();
    await characters.click();
    await expect(page).toHaveURL(/\/workspace\?open=aurora$/);
  });
});

test('a specimen is inspected from the gallery, and the inspector says what a draft is for', async ({ page }) => {
  await search(page).fill('qt-tooltip');
  const specimen = page.getByRole('article').filter({ has: page.getByText('.qt-tooltip', { exact: true }) });
  await specimen.getByRole('button', { name: 'Inspect this' }).click();
  await expect(hookChosen(page)).toContainText('.qt-tooltip');
  await expect(hookChosen(page).getByRole('button', { name: 'Write CSS for this' })).toBeDisabled();
  await expect(hookChosen(page)).toContainText('Open a draft in the Atelier to write CSS or change a token from here.');

  await inspector(page).getByRole('button', { name: 'Move the inspector to the left' }).click();
  await expect(inspector(page).getByRole('button', { name: 'Move the inspector to the right' })).toBeVisible();
});

test('the inspector shows a hook of the app in the gallery', async ({ page }) => {
  await search(page).fill('qt-tooltip');
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await rail(page).getByRole('link', { name: 'Characters' }).click();
  await page.keyboard.press('Escape');
  await inspector(page).getByRole('button', { name: 'Show in the gallery' }).click();
  // The search is cleared, and the hook's own heading is brought to view and focused.
  await expect(search(page)).toHaveValue('');
  const specimen = page.getByRole('article').filter({ has: page.getByText('.qt-collapsed-nav-button', { exact: true }) });
  await expect(specimen.getByRole('heading', { level: 3 })).toBeFocused();
  await expect(specimen.getByRole('heading', { level: 3 })).toBeInViewport();
});

test('a hook is outlined where the page wears it', async ({ page }) => {
  await search(page).fill('qt-left-sidebar-content');
  const specimen = page.getByRole('article').filter({ has: page.getByText('.qt-left-sidebar-content', { exact: true }) });
  await specimen.getByRole('button', { name: 'Show on this page' }).click();
  await expect(specimen.getByText('1 element on the page wears it, outlined.')).toBeVisible();
});
