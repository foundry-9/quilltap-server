/**
 * axe over Search & Replace, Profile and About (5.0 port, lane L32).
 */

import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';

/** Each is in React's markup, which the port keeps or React alone has (decision D16), so they are recorded and reported. */
const KNOWN: readonly KnownFinding[] = [
  {
    state: /^the profile /,
    ui: 'both',
    rule: 'definition-list',
    target: /^dl$/,
    reason: 'Each fact of Account Information is a row whose term and value sit in a second div, beside the copy button.',
  },
  {
    state: /^the profile /,
    ui: 'both',
    rule: 'dlitem',
    target: /:nth-child\([1-4]\) > div > d[td]$/,
    reason: 'The same second div: a term and a value two levels below their list.',
  },
  {
    state: 'the profile in a narrow window',
    ui: 'both',
    rule: 'scrollable-region-focusable',
    target: /^code$/,
    sometimes: true,
    reason:
      "The data directory's path scrolls sideways when it is wider than its box, and takes no focus. Whether it is wider depends on how long " +
      "the machine's temporary folder is: macOS names a long one, Linux does not.",
  },
  {
    state: 'the confirmation',
    ui: 'react',
    rule: 'aria-roles',
    target: /^div\[role="alert-dialog-content"\]$/,
    reason: "React's shared confirmation (lib/alert.tsx) wraps its text in a role that does not exist; the Angular dialog service does not.",
  },
];

test('Search & Replace passes axe', async ({ page, ui, instance }) => {
  await instance.api('/api/v1/projects', { method: 'POST', body: { name: 'The Harbour Papers', description: 'The lamp at Quorvane is lit.' } });
  await page.goto('/workspace?open=search-replace');
  await expect(page.getByRole('heading', { level: 1, name: 'Search & Replace' })).toBeVisible();
  await audit(page, ui, 'Search & Replace at rest', KNOWN);

  await page.getByRole('textbox', { name: 'Find' }).fill('Quorvane');
  await page.getByRole('textbox', { name: 'Replace with' }).fill('Tarnwick');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByRole('button', { name: 'Show samples' }).click();
  await expect(page.getByText('becomes: The lamp at Tarnwick is lit.')).toBeVisible();
  await audit(page, ui, 'a preview with its samples', KNOWN);

  await page.getByRole('button', { name: 'Replace…' }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await audit(page, ui, 'the confirmation', KNOWN);

  await page.getByRole('alertdialog').getByRole('button', { name: 'Replace all' }).click();
  await expect(page.getByRole('region', { name: 'The Ledger' })).toBeVisible();
  await audit(page, ui, 'the ledger', KNOWN);
});

test('Profile passes axe', async ({ page, ui }) => {
  await page.goto('/workspace?open=profile');
  await expect(page.getByRole('button', { name: 'Open in File Browser' })).toBeVisible();
  await audit(page, ui, 'the profile at rest', KNOWN);

  await page.getByRole('textbox', { name: 'Display Name' }).fill('Peregrine Vance');
  await expect(page.getByRole('button', { name: 'Save Changes' })).toBeEnabled();
  await audit(page, ui, 'the profile with a change to save', KNOWN);

  await page.getByRole('button', { name: 'Change avatar', exact: true }).last().click();
  await expect(page.getByRole('dialog').filter({ hasText: 'Choose a picture to use as the avatar.' })).toBeVisible();
  await audit(page, ui, 'the profile with the avatar picker open', KNOWN);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.setViewportSize({ width: 420, height: 800 });
  await audit(page, ui, 'the profile in a narrow window', KNOWN);
});

test('About passes axe', async ({ page, ui }) => {
  await page.goto('/workspace?open=about');
  await expect(page.getByRole('heading', { level: 1, name: 'About Quilltap' })).toBeVisible();
  await audit(page, ui, 'the About page', KNOWN);
});
