/**
 * Settings: providers, keys, profiles and plugins (5.0 port, lane L22): an API
 * key added, tested and deleted, and carried out and back in an encrypted
 * file; a connection profile made, tried and used; the profiles' order; image
 * and embedding profiles; a plugin switched off and on.
 *
 * Every key here is a made-up phrase, and the only provider reached is the
 * stand-in.
 */

import type { Locator, Page } from '@playwright/test';

import { expect, STAND_IN_MODELS, STAND_IN_PROVIDER, STAND_IN_PROVIDER_NAME, test, type Instance } from '../support/harness';

const PRETEND_KEY = 'not-a-key-only-a-pretence';
const PASSPHRASE = 'the parrot knows';

/** A card, by its title. A card inside another (the kind cards in Providers) is the inner one. */
const card = (page: Page, title: string) =>
  page
    .locator('.qt-collapsible-card')
    .filter({ has: page.getByRole('heading', { level: 3, name: title, exact: true }) })
    .last();

async function open(page: Page, address: string): Promise<void> {
  await page.goto(address);
  await expect(page.getByRole('heading', { level: 1, name: 'Settings · The Foundry' })).toBeVisible();
}

/** The stand-in's card in the By provider view, unfolded. */
async function standInCard(page: Page): Promise<Locator> {
  await open(page, '/settings?group=connections');
  await page.getByRole('button', { name: 'By provider' }).click();
  const provider = page.getByRole('region', { name: STAND_IN_PROVIDER_NAME });
  await provider.getByRole('button').first().click();
  await expect(provider.getByRole('button', { name: `Add to ${STAND_IN_PROVIDER_NAME}` })).toBeVisible();
  return provider;
}

async function addFromMenu(page: Page, provider: Locator, entry: string): Promise<void> {
  await provider.getByRole('button', { name: `Add to ${STAND_IN_PROVIDER_NAME}` }).click();
  await page.getByRole('menuitem', { name: entry }).click();
}

interface ProfileRow {
  id: string;
  name: string;
  modelName: string;
  baseUrl?: string | null;
}
const profilesOf = async (instance: Instance) =>
  (await instance.api<{ profiles: ProfileRow[] }>('/api/v1/connection-profiles')).json?.profiles ?? [];

test.describe('API keys', () => {
  test('a key is added to a provider, shown only by its mask, and deleted', async ({ page, instance }) => {
    const provider = await standInCard(page);
    await addFromMenu(page, provider, 'API key');
    const dialog = page.getByRole('dialog', { name: 'Add New API Key' });
    await expect(dialog.getByRole('textbox', { name: 'Label *' })).toBeFocused();
    // The provider the menu belongs to is already chosen.
    await expect(dialog.getByRole('combobox', { name: 'Provider *' })).toHaveValue(STAND_IN_PROVIDER);
    await expect(dialog.getByRole('button', { name: 'Create API Key' })).toBeDisabled();

    await dialog.getByRole('textbox', { name: 'Label *' }).fill('Household');
    await dialog.getByLabel('API Key *').fill(PRETEND_KEY);
    await dialog.getByRole('button', { name: 'Create API Key' }).click();
    await expect(dialog).toBeHidden();

    await expect(provider.getByText('Household', { exact: true })).toBeVisible();
    await expect(provider.getByRole('button').first()).toContainText('1 key ·');
    await expect(page.getByText(PRETEND_KEY)).toHaveCount(0);
    expect((await instance.api('/api/v1/api-keys')).text).not.toContain(PRETEND_KEY);

    await provider.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.getByText('Delete this API key?')).toBeVisible();
    await page.getByRole('button', { name: 'Delete key' }).click();
    await expect(provider.getByText('Household', { exact: true })).toHaveCount(0);
    await expect(provider.getByRole('button').first()).toContainText('0 keys ·');
  });

  test('the keys go out in an encrypted file and come back in', async ({ page, instance }, testInfo) => {
    await instance.api('/api/v1/api-keys', {
      method: 'POST',
      expect: 201,
      body: { label: 'Pantry', provider: STAND_IN_PROVIDER, apiKey: PRETEND_KEY },
    });
    await open(page, '/settings?section=api-keys');
    const keys = card(page, 'API Keys');
    await expect(keys.getByRole('heading', { name: 'Your API Keys (1)' })).toBeVisible();

    const file = testInfo.outputPath('keys.json');
    await test.step('out', async () => {
      await keys.getByRole('button', { name: 'Export' }).click();
      const dialog = page.getByRole('dialog', { name: 'Export API Keys' });
      await expect(dialog.getByLabel('Passphrase *', { exact: true })).toBeFocused();
      await dialog.getByLabel('Passphrase *', { exact: true }).fill(PASSPHRASE);
      await dialog.getByLabel('Confirm Passphrase *').fill(PASSPHRASE);
      const download = page.waitForEvent('download');
      await dialog.getByRole('button', { name: 'Export Keys' }).click();
      await (await download).saveAs(file);
      await expect(dialog.getByText('Export completed successfully!')).toBeVisible();
      await dialog.getByRole('button', { name: 'Close' }).last().click();
      await expect(dialog).toBeHidden();
    });

    await test.step('and in, kept under a second name', async () => {
      await keys.getByRole('button', { name: 'Import' }).click();
      const dialog = page.getByRole('dialog');
      const chooser = page.waitForEvent('filechooser');
      await dialog.getByText('Click to select file').click();
      await (await chooser).setFiles(file);
      await expect(dialog.getByLabel('Passphrase *')).toBeFocused();
      await dialog.getByLabel('Passphrase *').fill('the wrong bird');
      await dialog.getByLabel('Passphrase *').press('Enter');
      await expect(dialog.getByText('Invalid passphrase or corrupted file')).toBeVisible();
      await dialog.getByLabel('Passphrase *').fill(PASSPHRASE);
      await dialog.getByRole('button', { name: 'Verify' }).click();
      await expect(dialog.getByText('Keys to import (1):')).toBeVisible();
      await dialog.getByRole('radio', { name: /^Import as new/ }).check();
      await dialog.getByRole('button', { name: 'Import 1 Key' }).click();
      await expect(dialog.getByText('Import completed successfully!')).toBeVisible();
      // It means to close itself in a second or two, which the old React one put off as often as the page
      // drew again (v5-0-cutover.md §9, L22), so it is closed by hand.
      await dialog.getByRole('button', { name: 'Close' }).last().click();
      await expect(dialog).toBeHidden();
      await expect(keys.getByRole('heading', { name: 'Your API Keys (2)' })).toBeVisible();
    });
  });
});

test.describe('connection profiles', () => {
  test('a profile is made, tried and kept', async ({ page, instance, provider: standIn }) => {
    const provider = await standInCard(page);
    await addFromMenu(page, provider, 'Connection profile');
    const dialog = page.getByRole('dialog', { name: 'Create Connection Profile' });
    await expect(dialog.getByRole('textbox', { name: 'Name *' })).toBeFocused();
    await expect(dialog.getByRole('combobox', { name: 'Provider *' })).toHaveValue(STAND_IN_PROVIDER);
    await expect(dialog.getByRole('button', { name: 'Create Profile' })).toBeDisabled();

    await dialog.getByRole('textbox', { name: 'Base URL *' }).fill(standIn.baseUrl);
    await dialog.getByRole('button', { name: 'Connect' }).click();
    await expect(dialog.getByRole('status')).toBeVisible();
    await dialog.getByRole('button', { name: 'Fetch Models' }).click();
    await expect(dialog.getByText(`Found ${STAND_IN_MODELS.length} models`)).toBeVisible();

    // Naming the model names an unnamed profile after it.
    await dialog.getByRole('combobox', { name: 'Model *' }).selectOption(STAND_IN_MODELS[1]);
    await expect(dialog.getByRole('textbox', { name: 'Name *' })).toHaveValue(`${STAND_IN_PROVIDER}/${STAND_IN_MODELS[1]}`);
    standIn.reply = 'All present.';
    await dialog.getByRole('button', { name: 'Test Message' }).click();
    await expect.poll(() => standIn.chatRequests.map((request) => request.model)).toContain(STAND_IN_MODELS[1]);
    await expect(dialog.getByText(/All present|Test message/).last()).toBeVisible();

    await test.step('typed work survives a stray click outside', async () => {
      await dialog.getByRole('textbox', { name: 'Name *' }).fill('Night Shift');
      await page.mouse.click(5, 450);
      await expect(dialog.getByRole('textbox', { name: 'Name *' })).toHaveValue('Night Shift');
    });

    await dialog.getByRole('button', { name: 'Create Profile' }).click();
    await expect(dialog).toBeHidden();
    await expect(provider.getByRole('listitem').filter({ hasText: 'Night Shift' })).toBeVisible();
    expect(await profilesOf(instance)).toContainEqual(
      expect.objectContaining({ name: 'Night Shift', modelName: STAND_IN_MODELS[1], baseUrl: standIn.baseUrl }),
    );
  });

  test('a name is not used twice', async ({ page }) => {
    const provider = await standInCard(page);
    await addFromMenu(page, provider, 'Connection profile');
    const dialog = page.getByRole('dialog', { name: 'Create Connection Profile' });
    await dialog.getByRole('textbox', { name: 'Model *' }).fill('anything');
    await dialog.getByRole('textbox', { name: 'Name *' }).fill(' night shift ');
    await expect(dialog.getByText('Another connection profile already bears this name. Names must be unique.')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Create Profile' })).toBeDisabled();
  });

  test('the list is put in order by keyboard and by hand, edited, and thinned', async ({ page, instance, provider }) => {
    if (!(await profilesOf(instance)).some((profile) => profile.name === 'Night Shift')) {
      await instance.api('/api/v1/connection-profiles', {
        method: 'POST',
        expect: 201,
        body: { name: 'Night Shift', provider: STAND_IN_PROVIDER, modelName: STAND_IN_MODELS[1], baseUrl: provider.baseUrl },
      });
    }
    await open(page, '/settings?section=connection-profiles');
    const profiles = card(page, 'Connection Profiles');
    /** The profiles' own headings: the card's is the first of the level. */
    const names = async () => (await profiles.getByRole('heading', { level: 3 }).allTextContents()).slice(1);
    const handles = profiles.getByRole('button', { name: 'Drag to reorder', exact: true });
    await expect(handles).toHaveCount(2);
    const before = await names();
    const stored = async () => (await profilesOf(instance)).map((profile) => profile.name);

    await test.step('from the keyboard', async () => {
      await handles.first().focus();
      await page.keyboard.press('Space');
      const said = profiles.getByRole('status');
      await expect(said).toHaveText(/^Draggable item (\S+) was moved over droppable area \1\.$/);
      // The old React list dropped an arrow pressed before it had measured itself, and nothing on screen says when
      // it has.
      await expect(async () => {
        await page.keyboard.press('ArrowDown');
        await expect(said).toHaveText(/^Draggable item (\S+) was moved over droppable area (?!\1)/, { timeout: 500 });
      }).toPass();
      await page.keyboard.press('Space');
      await expect.poll(stored).toEqual([...before].reverse());
      await expect.poll(names).toEqual([...before].reverse());
    });

    await test.step('and back, dragged by its handle', async () => {
      // The old React cards glided to their new places after a drop: until they
      // stand still, a handle is not where it was found a moment ago.
      await expect
        .poll(() =>
          handles.evaluateAll((all) =>
            all.every((handle) => {
              for (let at: Element | null = handle; at; at = at.parentElement) if (getComputedStyle(at).transform !== 'none') return false;
              return true;
            }),
          ),
        )
        .toBe(true);
      await handles.first().hover();
      const [from, to] = [await handles.first().boundingBox(), await handles.last().boundingBox()];
      if (!from || !to) throw new Error('the handles are not on screen');
      await page.mouse.move(from.x + 5, from.y + 5);
      await page.mouse.down();
      await page.mouse.move(from.x + 5, from.y + 40, { steps: 5 });
      await page.mouse.move(to.x + 5, to.y + 10, { steps: 10 });
      await page.mouse.up();
      await expect.poll(stored).toEqual(before);
      await expect.poll(names).toEqual(before);
    });

    await test.step('edited', async () => {
      const row = before.indexOf('Night Shift');
      await profiles.getByRole('button', { name: 'Edit', exact: true }).nth(row).click();
      const dialog = page.getByRole('dialog', { name: 'Edit Connection Profile' });
      await expect(dialog.getByRole('textbox', { name: 'Name *' })).toHaveValue('Night Shift');
      await dialog.getByRole('textbox', { name: 'Name *' }).fill('Day Shift');
      await dialog.getByRole('button', { name: 'Update Profile' }).click();
      await expect(dialog).toBeHidden();
      await expect.poll(names).toContain('Day Shift');
    });

    await test.step('deleted', async () => {
      const row = (await names()).indexOf('Day Shift');
      await profiles.getByRole('button', { name: 'Delete', exact: true }).nth(row).click();
      await page.getByRole('button', { name: 'Delete profile' }).click();
      await expect.poll(names).not.toContain('Day Shift');
      await expect(handles).toHaveCount(1);
    });
  });

  test('a Courier profile needs no provider', async ({ page, instance }) => {
    await open(page, '/settings?section=connection-profiles');
    await card(page, 'Connection Profiles').getByRole('button', { name: '+ Add Profile' }).click();
    const dialog = page.getByRole('dialog', { name: 'Create Connection Profile' });
    await dialog.getByRole('combobox', { name: 'Transport *' }).selectOption('courier');
    await expect(dialog.getByRole('combobox', { name: 'Provider *' })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Connect' })).toHaveCount(0);
    await dialog.getByRole('textbox', { name: 'Name *' }).fill('By hand');
    await expect(dialog.getByRole('button', { name: 'Create Profile' })).toBeDisabled();
    await dialog.getByRole('textbox', { name: 'Which LLM will you carry to? (informational)' }).fill('A model across town');
    await dialog.getByRole('button', { name: 'Create Profile' }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(async () => (await profilesOf(instance)).map((profile) => profile.name)).toContain('By hand');
  });
});

test('an image profile and an embedding profile are made', async ({ page }) => {
  await open(page, '/settings?section=image-profiles');
  await card(page, 'Image Profiles').getByRole('button', { name: 'New Profile' }).click();
  const image = page.getByRole('dialog', { name: 'Create Image Profile' });
  await expect(image.getByRole('textbox', { name: 'Name *' })).toBeFocused();
  await image.getByRole('textbox', { name: 'Name *' }).fill('Gallery');
  await image.getByRole('button', { name: 'Create Profile' }).click();
  // The provider needs a key, and there is none for it: the dialog says so and stays.
  await expect(image.getByRole('alert').filter({ hasText: 'API key is required' })).toBeVisible();
  await image.getByRole('button', { name: 'Cancel' }).click();

  await open(page, '/settings?section=embedding-profiles');
  const embeddings = card(page, 'Embedding Profiles');
  await embeddings.getByRole('button', { name: 'New Profile' }).click();
  const embedding = page.getByRole('dialog', { name: 'Create Embedding Profile' });
  await embedding.getByRole('combobox', { name: 'Provider *' }).selectOption('BUILTIN');
  await embedding.getByRole('textbox', { name: 'Name *' }).fill('Second Memory');
  await embedding.getByRole('button', { name: 'Test' }).click();
  await expect(embedding.getByText(/✓|✗/)).toBeVisible();
  await embedding.getByRole('button', { name: 'Create Profile' }).click();
  await expect(embedding).toBeHidden();
  await expect(embeddings.getByText('Second Memory', { exact: true })).toBeVisible();
});

test.describe('plugins', () => {
  // The update check asks npm, which a run never reaches.
  test.beforeEach(({ page }) =>
    page.route(
      (url) => url.pathname === '/api/v1/plugins' && url.searchParams.get('action') === 'check-upgrades',
      (route) => route.fulfill({ json: { upgrades: [], failed: [], lastChecked: '2026-12-01T09:00:00Z' } }),
    ),
  );

  test('a plugin is switched off and on again', async ({ page, instance }) => {
    const NAME = 'qtap-plugin-curl';
    const enabled = async () =>
      (await instance.api<{ plugins: { name: string; enabled: boolean }[] }>('/api/v1/plugins')).json?.plugins.find((one) => one.name === NAME)?.enabled;
    await open(page, '/settings?section=plugins');
    const toggle = page.getByRole('switch', { name: `Enable ${NAME}` });
    const was = await enabled();
    await expect(toggle).toHaveAttribute('aria-checked', String(was));

    await toggle.click();
    await expect(page.getByText(was ? 'Plugin disabled successfully' : 'Plugin enabled successfully')).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-checked', String(!was));
    expect(await enabled()).toBe(!was);

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', String(was));
    await expect.poll(enabled).toBe(was);
  });

  test('the three views, and a plugin’s settings', async ({ page }) => {
    await open(page, '/settings?section=plugins');
    const views = page.getByRole('group', { name: 'Plugin views' });
    await views.getByRole('button', { name: 'Upgrades' }).click();
    await expect(page.getByText('All Plugins Up to Date')).toBeVisible();
    await views.getByRole('button', { name: 'Browse npm' }).click();
    await expect(page.getByRole('textbox', { name: 'Search npm plugins' })).toBeVisible();
    await views.getByRole('button', { name: 'Installed' }).click();
    await card(page, 'Plugins').getByRole('button', { name: 'Settings' }).first().click();
    const dialog = page.getByRole('dialog', { name: / Settings$/ });
    await expect(dialog.getByRole('button', { name: 'Save' })).toBeEnabled();
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Configuration saved successfully')).toBeVisible();
    await expect(dialog).toBeHidden();
  });
});

test('rows and sections stand apart', async ({ page }) => {
  /** The gap, in pixels, between the bottom of one thing and the top of the next. */
  const gap = async (above: Locator, below: Locator) => {
    const [first, second] = [await above.boundingBox(), await below.boundingBox()];
    return first && second ? Math.round(second.y - (first.y + first.height)) : null;
  };
  await open(page, '/settings?section=connection-profiles');
  await card(page, 'Connection Profiles').getByRole('button', { name: '+ Add Profile' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create Connection Profile' });
  // The panel's padding and the form's sixteen pixels lie between the first two; a note hugs its field.
  const provider = dialog.getByRole('combobox', { name: 'Provider *' });
  const testing = dialog.getByRole('heading', { name: 'Connection Testing' });
  const model = dialog.getByText('Model *');
  await expect(testing).toBeVisible();
  await expect.poll(() => gap(dialog.getByText('Click Connect to test the connection'), model)).toBe(33);
  await expect.poll(() => gap(provider, dialog.getByText(/^Non-image attachments/))).toBe(4);
});
