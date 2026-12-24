/**
 * The About tab (5.0 port, lane L32): it says what `about-words.ts` lists, and
 * its links lead where they should.
 */

import { version } from '../../../package.json';
import { expect, test } from '../support/harness';
import { ABOUT_WORDS } from './about-words';

test.beforeEach(async ({ page }) => {
  await page.goto('/workspace?open=about');
  await expect(page.getByRole('heading', { level: 1, name: 'About Quilltap' })).toBeVisible();
});

test('the page says all it has to say', async ({ page }) => {
  const year = new Date().getFullYear();
  const years = year > 2025 ? `2025-${year}` : '2025';
  const words = (await page.locator('.qt-page-container').filter({ has: page.getByRole('heading', { level: 1, name: 'About Quilltap' }) }).innerText())
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  expect(words).toEqual(ABOUT_WORDS.map((line) => line.replace('{years}', years)));
});

test('the badges and the links name where they go', async ({ page }) => {
  await expect(page.getByRole('img', { name: `Version ${version}`, exact: true })).toHaveAttribute(
    'src',
    `https://img.shields.io/badge/version-${version.replace(/-/g, '--')}-yellow.svg?logo=github`,
  );
  for (const [name, href] of [
    ['License: MIT', 'https://github.com/foundry-9/quilltap-server/blob/main/LICENSE'],
    ['Docker Hub', 'https://hub.docker.com/r/foundry9/quilltap'],
    ['npm', 'https://www.npmjs.com/package/quilltap'],
    ['Discord', 'https://discord.gg/fnTPEZDE4'],
    ['Quilltap Website', 'https://quilltap.ai'],
    ['Download Latest Release', 'https://github.com/foundry-9/quilltap-server/releases'],
    ['GitHub Repository', 'https://github.com/foundry-9/quilltap-server'],
    ['Report Issues', 'https://github.com/foundry-9/quilltap-server/issues'],
    ['Foundry-9 LLC', 'https://foundry-9.com'],
    ['SillyTavern', 'https://github.com/SillyTavern/SillyTavern'],
  ]) {
    const link = page.getByRole('link', { name, exact: true });
    await expect(link).toHaveAttribute('href', href);
    await expect(link).toHaveAttribute('target', '_blank');
  }
  await expect(page.getByRole('link', { name: 'charles.sebold@foundry-9.com' })).toHaveAttribute('href', 'mailto:charles.sebold@foundry-9.com');
});

test('the way back is the Home tab, in place', async ({ page }) => {
  await page.getByRole('link', { name: 'Back to Home' }).click();
  await expect(page.getByRole('tab', { name: 'Home', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { name: 'About', exact: true })).toBeVisible();
});
