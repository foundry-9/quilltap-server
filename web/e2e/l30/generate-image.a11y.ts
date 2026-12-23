/**
 * axe over the Generate Image studio (5.0 port, lane L30): with no profile,
 * ready to use, the character search open, an attempt running, one that
 * succeeded beside one that failed, and at a phone's width.
 */

import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';
import { attempts, generateButton, openStudio, promptBox } from './studio';

const KNOWN: readonly KnownFinding[] = [
  {
    state: /log|running/,
    ui: 'both',
    rule: 'color-contrast',
    target: /\.qt-queue-badge/,
    sometimes: true,
    reason:
      "The shell's Images activity chip is caught part-way through its fade as the job ends, so its text is read against a half-drawn background. It depends on when the audit lands. Owner: coordinator.",
  },
];

test('with no image profile', async ({ page, ui }) => {
  await page.goto('/workspace?open=generate-image');
  await expect(page.getByText('No image profiles available. Create one in Settings first.')).toBeVisible();
  await audit(page, ui, 'the studio with no profile', KNOWN);
});

test('the studio in use', async ({ page, ui, instance, provider }) => {
  await openStudio(page, instance);
  await audit(page, ui, 'the studio ready', KNOWN);

  await page.getByRole('button', { name: 'Other Characters...' }).click();
  await expect(page.getByRole('textbox', { name: 'Search characters' })).toBeVisible();
  await audit(page, ui, 'the character search open', KNOWN);
  await page.getByRole('button', { name: 'Other Characters...' }).click();

  await page.getByRole('combobox', { name: 'Quality' }).selectOption('high');
  await promptBox(page).fill('A lighthouse at dusk');
  let finish = () => {};
  const held = new Promise<void>((resolve) => (finish = resolve));
  provider.painting = async () => {
    await held;
    return { status: 400, message: 'The canvas is not of a permitted size.' };
  };
  await generateButton(page).click();
  await expect(attempts(page).getByRole('status')).toContainText('Waiting on the provider');
  await audit(page, ui, 'an attempt running', KNOWN);
  finish();
  await expect(attempts(page).getByRole('alert')).toBeVisible();

  provider.reset();
  await generateButton(page).click();
  await expect(attempts(page).first().getByRole('button', { name: 'View picture' })).toBeVisible();
  await audit(page, ui, 'a picture and a failure in the log', KNOWN);

  await page.setViewportSize({ width: 420, height: 800 });
  await expect(promptBox(page)).toBeVisible();
  await audit(page, ui, 'narrow: the studio', KNOWN);
});
