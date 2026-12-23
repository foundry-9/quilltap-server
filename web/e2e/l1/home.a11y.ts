/** axe over Home (lane L1): empty, with chats and a project, with a portrait's card open, the Theme panel, and at a phone's width. */

import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';
import { arrangeHome } from './arrange';

const KNOWN: readonly KnownFinding[] = [
  {
    state: /^(Home with its bands|a portrait card open|the Theme panel open|narrow: Home)$/,
    ui: 'both',
    rule: 'label-content-name-mismatch',
    // While its card is open axe names the button by the card that describes it.
    target: /\.qt-character-card-button|button\[aria-describedby=/,
    reason:
      "React's markup, ported as it is (components/homepage/CharacterCard.tsx): a character with no picture wears " +
      'their initial, which is visible text the button\'s name, "Start a chat with …", does not hold. Reported by L1.',
  },
];

test('Home for a newcomer', async ({ page, ui }) => {
  await page.goto('/');
  await expect(page.getByText('The salon stands ready')).toBeVisible();
  await audit(page, ui, 'Home with nothing in it', KNOWN);
});

test('Home with chats, a character and a project', async ({ page, ui, instance }) => {
  const home = await arrangeHome(instance);
  await page.goto('/');
  await expect(page.getByRole('link', { name: `Resume ${home.titles[2]}` })).toBeVisible();
  await audit(page, ui, 'Home with its bands', KNOWN);

  await page.getByRole('button', { name: 'Start a chat with Percival Thrupp' }).hover();
  await expect(page.locator('.qt-character-card-popover')).toBeVisible();
  await audit(page, ui, 'a portrait card open', KNOWN);

  await page.getByRole('complementary', { name: 'Main navigation' }).getByRole('button', { name: 'Studio' }).click();
  await page.getByRole('menuitem', { name: 'Theme…' }).click();
  await expect(page.getByRole('dialog', { name: 'Theme' }).getByRole('button', { name: 'Rains' })).toBeVisible();
  await audit(page, ui, 'the Theme panel open', KNOWN);
});

// The same instance as the test before it, whose chats are what it shows.
test('Home at a phone width', async ({ page, ui }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Where You Left Off' })).toBeVisible();
  await audit(page, ui, 'narrow: Home', KNOWN);
});
