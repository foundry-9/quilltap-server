/**
 * The space between stacked pieces (5.0 port). `space-y-*` puts its margin on
 * a container's direct children. In Angular a direct child may be a
 * component's host with no box of its own, and then the margin is lost and
 * two pieces touch. Each distance here is one that was lost that way, and is
 * React's.
 */

import { randomBytes } from 'node:crypto';

import type { Locator } from '@playwright/test';

import { expect, recordedDifference, test } from '../support/harness';

/** Each distance is polled: a page still hydrating or loading a font reports pieces out of place for a moment. */
/** The pixels from the foot of one piece to the head of the next. */
async function gap(above: Locator, below: Locator): Promise<number> {
  const [first, second] = [await above.boundingBox(), await below.boundingBox()];
  if (!first || !second) throw new Error('a piece to measure is not on screen');
  return Math.round(second.y - (first.y + first.height));
}

test.describe('first run', () => {
  test.use({ startAs: 'new' });

  test('the passphrase fields and the step line keep their distance', async ({ page }) => {
    const passphrase = randomBytes(18).toString('base64url');
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: 'Welcome to Quilltap' })).toBeVisible();
    await expect.poll(() =>
      gap(
        page.getByText('If set, you will need to enter this passphrase each time Quilltap starts.'),
        page.getByRole('button', { name: 'Set Up without Passphrase' }),
      ),
    ).toBe(16);

    await page.getByLabel('Passphrase (optional)').fill(passphrase);
    await page.getByLabel('Confirm passphrase').fill(passphrase);
    await page.getByRole('button', { name: 'Set Up with Passphrase' }).click();
    await page.getByRole('checkbox', { name: "I've saved it" }).check();
    await page.getByRole('button', { name: 'Continue to Quilltap' }).click();
    await page.getByLabel('What should we call you?').fill('Barnaby Quince');
    await page.getByRole('button', { name: 'Continue', exact: true }).click();

    const title = page.getByRole('heading', { level: 1, name: 'Choose Your Providers' });
    await expect(title).toBeVisible();
    // React's wizard draws its progress between the two; the Angular page has none until lane L25.
    const next = page.getByRole('navigation', { name: 'Wizard progress' }).or(title).first();
    await expect.poll(() => gap(page.getByText('Step 3 of 3'), next)).toBe(24);
  });
});

test('the specimen gallery title keeps its distance from the words under it', async ({ page }) => {
  await page.goto('/workspace?open=theme-specimens');
  const title = page.getByRole('heading', { level: 1, name: 'Theme Gallery' });
  await expect(title).toBeVisible();
  await expect.poll(() => gap(title, page.getByText('Every hook a theme may dress'))).toBe(4);
});

test.describe('the glyph editor', () => {
  recordedDifference('drawn alone only in the primitives gallery (/gallery), a page of the Angular app; spec 2 §9, A4');

  test('the hint keeps its distance from the emoji field', async ({ page }) => {
    await page.goto('/gallery');
    const field = page.getByRole('combobox', { name: 'Emoji', exact: true });
    await expect(field).toBeVisible();
    await expect.poll(() => gap(field, page.getByText('to summon one from the catalogue'))).toBe(4);
  });
});
