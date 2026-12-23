/**
 * The Settings page (5.0 port, lane L21): searching it, following a link to a
 * card, the staff lens, the attention strip, switching a theme and the colour
 * mode, a tag's style, and the Providers card.
 *
 * The cards other lanes port are only opened here, never read: their bodies
 * are their own lanes' to prove.
 */

import type { Page } from '@playwright/test';

import { expect, test } from '../support/harness';

const rail = (page: Page) => page.getByRole('navigation', { name: 'Settings sections' });
const searchBox = (page: Page) => page.getByRole('searchbox', { name: 'Search settings' });
/** The group on show: the rail's current item. */
const currentGroup = (page: Page) => rail(page).locator('[aria-current="page"]');
/** The group's column, which its heading names. */
const column = (page: Page, group: string) => page.getByRole('region', { name: group, exact: true });
/** A card, by its title. A card inside another (the kind cards in Providers) is the inner one. */
const card = (page: Page, title: string) =>
  page
    .locator('.qt-collapsible-card')
    .filter({ has: page.getByRole('heading', { level: 3, name: title, exact: true }) })
    .last();
/** A card's own toggle: the first control in it. */
const toggle = (page: Page, title: string) => card(page, title).getByRole('button').first();

async function open(page: Page, address = '/settings'): Promise<void> {
  await page.goto(address);
  await expect(page.getByRole('heading', { level: 1, name: 'Settings · The Foundry' })).toBeVisible();
}

test.describe('finding a setting', () => {
  // The address names a group: with none, a lit chip (memories awaiting an
  // embedding, soon after a first start) decides which one opens.
  test('the page lists its ten groups, and the rail moves between them', async ({ page }) => {
    await open(page, '/settings?group=connections');
    await expect(rail(page).getByRole('button')).toHaveText([
      'Connections',
      'Composer & Display',
      'Context & Memory',
      'Characters & Prompts',
      'Images',
      'Games & Tools',
      'Moderation',
      'Appearance',
      'Security',
      'Data & Maintenance',
    ]);
    await expect(currentGroup(page)).toHaveText('Connections');
    await expect(toggle(page, 'Providers')).toHaveAttribute('aria-expanded', 'true');

    await rail(page).getByRole('button', { name: 'Security' }).click();
    await expect(currentGroup(page)).toHaveText('Security');
    await expect(column(page, 'Security')).toBeVisible();
    await expect(card(page, 'Encryption Passphrase')).toBeVisible();
  });

  test('a search narrows the page, opens what matches, and clearing it puts the page back', async ({ page }) => {
    await open(page, '/settings?group=appearance');
    await expect(currentGroup(page)).toHaveText('Appearance');

    await test.step('the slash key goes to the search', async () => {
      await page.keyboard.press('/');
      await expect(searchBox(page)).toBeFocused();
    });

    await searchBox(page).fill('password');
    await expect(rail(page).getByRole('button')).toHaveText(['Security2']);
    await expect(page.getByText('2 settings match')).toBeAttached();
    await expect(toggle(page, 'Encryption Passphrase')).toHaveAttribute('aria-expanded', 'true');
    await expect(card(page, 'Delete All Data')).toHaveCount(0);

    await searchBox(page).fill('zzzz');
    await expect(page.getByText('Nothing here answers to that description.')).toBeVisible();

    await searchBox(page).press('Escape');
    await expect(searchBox(page)).toHaveValue('');
    await expect(currentGroup(page)).toHaveText('Appearance');
    await expect(toggle(page, 'Tags')).toHaveAttribute('aria-expanded', 'false');
  });

  test('one member of staff’s settings can be shown alone', async ({ page }) => {
    await open(page);
    const staff = page.getByRole('group', { name: "Show one member of staff's settings" });
    const chip = staff.getByRole('button', { name: 'Pascal the Croupier' });
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText("Showing only Pascal the Croupier's settings")).toBeVisible();
    await expect(rail(page).getByRole('button')).toHaveText(['Games & Tools3']);

    await page.getByRole('button', { name: 'Show everything' }).click();
    await expect(chip).toHaveAttribute('aria-pressed', 'false');
    await expect(rail(page).getByRole('button')).toHaveCount(10);
  });
});

test.describe('following a link', () => {
  test('?section= opens the card’s group and the card, on screen', async ({ page }) => {
    await open(page, '/settings?section=tags');
    await expect(currentGroup(page)).toHaveText('Appearance');
    await expect(toggle(page, 'Tags')).toHaveAttribute('aria-expanded', 'true');
    await expect(toggle(page, 'Tags')).toBeInViewport();
    await expect(page.getByRole('heading', { name: 'Tag Appearance' })).toBeVisible();

    await test.step('and the card can be folded again', async () => {
      await toggle(page, 'Tags').click();
      await expect(toggle(page, 'Tags')).toHaveAttribute('aria-expanded', 'false');
    });
  });

  test('an address of the old eight tabs still lands', async ({ page }) => {
    await open(page, '/settings?tab=chat&section=taboo');
    await expect(currentGroup(page)).toHaveText('Characters & Prompts');
    await expect(toggle(page, 'Taboo')).toHaveAttribute('aria-expanded', 'true');
  });

  test('?persona= opens the page through that lens', async ({ page }) => {
    await open(page, '/settings?persona=saquel');
    await expect(rail(page).getByRole('button')).toHaveText(['Connections1', 'Security3']);
    await expect(page.getByText(/^Showing only Saquel/)).toBeVisible();
  });

  test('&kind= opens the Tasks Queue card filtered to that kind', async ({ page }) => {
    await open(page, '/settings?section=tasks-queue&kind=memory');
    await expect(currentGroup(page)).toHaveText('Data & Maintenance');
    await expect(toggle(page, 'Tasks Queue')).toHaveAttribute('aria-expanded', 'true');
    await expect(card(page, 'Tasks Queue').getByRole('combobox')).toHaveValue('memory');
  });

  test('a link to a kind card opens it inside the Providers card', async ({ page }) => {
    await open(page, '/settings?section=image-profiles');
    await expect(toggle(page, 'Providers')).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('button', { name: 'By kind' })).toHaveAttribute('aria-pressed', 'true');
    await expect(toggle(page, 'Image Profiles')).toHaveAttribute('aria-expanded', 'true');
    await expect(toggle(page, 'Connection Profiles')).toHaveAttribute('aria-expanded', 'false');
  });
});

test.describe('appearance', () => {
  const html = (page: Page) => page.locator('[data-theme][data-color-mode]').first();

  test('a theme is chosen, worn at once, and still worn after a reload', async ({ page, instance }) => {
    const { json } = await instance.api<{ themes: Array<{ id: string; name: string; isDefault?: boolean }> }>('/api/v1/themes');
    const theme = json?.themes.find((one) => !one.isDefault);
    expect(theme, 'the instance comes with a theme beside the default').toBeDefined();
    if (!theme) return;

    await open(page, '/settings?section=appearance');
    await expect(html(page)).toHaveAttribute('data-theme', 'default');
    await page.getByRole('button', { name: `Select ${theme.name} theme` }).click();
    await expect(html(page)).toHaveAttribute('data-theme', theme.id);
    await expect(page.getByText('Active', { exact: true })).toHaveCount(1);

    await test.step('the choice is kept', async () => {
      // Nothing on screen says the preference was saved: ask the server.
      await expect
        .poll(async () => (await instance.api('/api/v1/user/profile?action=theme-preference')).text)
        .toContain(`"activeThemeId":"${theme.id}"`);
      await page.reload();
      await expect(html(page)).toHaveAttribute('data-theme', theme.id);
    });

    await page.getByRole('button', { name: 'Select Default theme' }).click();
    await expect(html(page)).toHaveAttribute('data-theme', 'default');
    await expect
      .poll(async () => (await instance.api('/api/v1/user/profile?action=theme-preference')).text)
      .toContain('"activeThemeId":null');
  });

  test('the colour mode follows the choice', async ({ page }) => {
    await open(page, '/settings?section=appearance');
    await expect(page.getByRole('button', { name: 'System (light)' })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Dark', exact: true }).click();
    await expect(html(page)).toHaveAttribute('data-color-mode', 'dark');
    // System says what the page comes to now, so while Dark is chosen it says dark.
    await page.getByRole('button', { name: 'System (dark)' }).click();
    await expect(html(page)).toHaveAttribute('data-color-mode', 'light');
  });

  test('a theme is previewed without being worn, then worn from its preview', async ({ page, instance }) => {
    const { json } = await instance.api<{ themes: Array<{ id: string; name: string; isDefault?: boolean; supportsDarkMode: boolean }> }>(
      '/api/v1/themes',
    );
    const theme = json?.themes.find((one) => !one.isDefault && one.supportsDarkMode);
    expect(theme, 'the instance comes with a theme that has a dark form').toBeDefined();
    if (!theme) return;

    await open(page, '/settings?section=appearance');
    // The default's card is first, then the list's own order.
    const nth = json!.themes.filter((one) => !one.isDefault).indexOf(theme) + 1;
    await page.getByRole('button', { name: 'Preview' }).nth(nth).click();

    const dialog = page.getByRole('dialog', { name: theme.name });
    const surface = dialog.locator('[data-theme]').first();
    await expect(surface).toHaveAttribute('data-theme', theme.id);
    await expect(surface.getByRole('heading', { name: 'Welcome to Quilltap' })).toBeVisible();
    await expect(html(page)).toHaveAttribute('data-theme', 'default');

    const modes = dialog.getByRole('group', { name: 'Preview color mode' });
    await modes.getByRole('button', { name: 'Dark' }).click();
    await expect(modes.getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true');

    await dialog.getByRole('button', { name: 'Apply' }).click();
    await expect(html(page)).toHaveAttribute('data-theme', theme.id);
    await expect(dialog.getByText('Active', { exact: true })).toBeVisible();

    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: 'Select Default theme' }).click();
    await expect(html(page)).toHaveAttribute('data-theme', 'default');
  });
});

test('cards and sections stand apart from each other', async ({ page }) => {
  /** The gap, in pixels, between the bottom of one thing and the top of the next. */
  const gap = async (above: ReturnType<Page['locator']>, below: ReturnType<Page['locator']>) => {
    const [first, second] = [await above.boundingBox(), await below.boundingBox()];
    return first && second ? Math.round(second.y - (first.y + first.height)) : null;
  };

  await open(page, '/settings?group=appearance');
  await expect.poll(() => gap(card(page, 'Appearance'), card(page, 'Dynamic Backgrounds'))).toBe(16);

  await open(page, '/settings?section=appearance');
  const theme = page.getByRole('heading', { name: 'Theme', exact: true });
  const systemMode = page.getByRole('button', { name: /^System/ });
  // Past the colour mode's own padding and the section's: the list's 32 pixels lie between.
  await expect.poll(() => gap(systemMode, theme)).toBeGreaterThan(70);
});

test('a tag is given a style, changed and deleted', async ({ page, instance }) => {
  await instance.api('/api/v1/tags', { method: 'POST', body: { name: 'Barometers' } });
  await open(page, '/settings?section=tags');

  await page.getByRole('combobox', { name: 'Tag', exact: true }).selectOption({ label: 'Barometers' });
  await page.getByRole('button', { name: 'Add Style' }).click();
  await expect(page.getByText('Tag style saved').first()).toBeVisible();

  const bold = page.getByRole('checkbox', { name: 'Bold' });
  await bold.check();
  await expect
    .poll(async () => {
      const { json } = await instance.api<{ tags: Array<{ name: string; visualStyle?: { bold?: boolean } | null }> }>('/api/v1/tags');
      return json?.tags.find((tag) => tag.name === 'Barometers')?.visualStyle?.bold;
    })
    .toBe(true);
  await expect(bold).toBeChecked();

  await page.getByRole('button', { name: 'Delete tag Barometers' }).click();
  const ask = page.getByRole('alertdialog', { name: 'Delete "Barometers"?' });
  await expect(ask.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await ask.getByRole('button', { name: 'Delete tag' }).click();
  await expect(page.getByText('Tag deleted')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete tag Barometers' })).toHaveCount(0);
});

test('the Providers card gathers what a provider is used for', async ({ page }) => {
  await open(page, '/settings?group=connections');
  const provider = page.getByRole('region', { name: 'OpenAI-Compatible' });
  const header = provider.getByRole('button').first();
  await expect(header).toHaveAttribute('aria-expanded', 'false');
  await expect(header).toContainText('0 keys · 1 profile');
  await header.click();
  await expect(provider.getByRole('listitem')).toHaveCount(1);
  await expect(provider.getByRole('listitem')).toContainText('Connection');
  await expect(provider.getByRole('listitem')).toContainText('stand-in-chat');
  await expect(page.getByRole('region', { name: 'Add a provider' }).getByRole('link', { name: 'Open the Setup Wizard' })).toBeVisible();

  await test.step('the arrangement is remembered', async () => {
    await page.getByRole('button', { name: 'By kind' }).click();
    await expect(toggle(page, 'Connection Profiles')).toBeVisible();
    await page.reload();
    await expect(page.getByRole('button', { name: 'By kind' })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'By provider' }).click();
    await expect(provider).toBeVisible();
  });
});

test('a chip says what needs attention and leads to the card that fixes it', async ({ page, instance }) => {
  await instance.api('/api/v1/settings/chat', { method: 'PUT', body: { conciergeSettings: { enabled: false } } });
  await open(page);
  const chip = page.getByRole('list', { name: 'Settings that need attention' }).getByRole('link', { name: 'The Concierge is off duty' });
  await expect(chip).toBeVisible();
  // An address that names no group opens the first lit chip's.
  await expect(currentGroup(page)).toHaveText('Moderation');

  await rail(page).getByRole('button', { name: 'Images' }).click();
  await expect(currentGroup(page)).toHaveText('Images');
  await chip.click();
  await expect(currentGroup(page)).toHaveText('Moderation');
  await expect(toggle(page, 'On Duty')).toHaveAttribute('aria-expanded', 'true');
});
