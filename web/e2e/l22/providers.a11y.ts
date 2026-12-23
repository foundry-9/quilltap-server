/**
 * axe over the cards for providers, keys, profiles and plugins (5.0 port, lane
 * L22), with every dialog they open.
 */

import type { Page } from '@playwright/test';

import { audit, type KnownFinding } from '../support/axe';
import { expect, STAND_IN_MODELS, STAND_IN_PROVIDER, STAND_IN_PROVIDER_NAME, test } from '../support/harness';

const KNOWN: readonly KnownFinding[] = [
  {
    state: /connection profiles|connection profile being|Courier profile/,
    ui: 'both',
    rule: 'nested-interactive',
    target: /aria-roledescription="sortable"/,
    reason:
      'Each profile in the reorderable list is itself a button (the role @dnd-kit gives a sortable item) around its drag handle and actions. React’s own markup, ported as it is; for whoever changes the list on both UIs.',
  },
];

async function open(page: Page, address: string): Promise<void> {
  await page.goto(address);
  await expect(page.getByRole('heading', { level: 1, name: 'Settings · The Foundry' })).toBeVisible();
}

test('a provider with its key, its menu and the key dialog', async ({ page, ui, instance }) => {
  await instance.api('/api/v1/api-keys', {
    method: 'POST',
    expect: 201,
    body: { label: 'Pantry', provider: STAND_IN_PROVIDER, apiKey: 'not-a-key-only-a-pretence' },
  });
  await open(page, '/settings?group=connections');
  const provider = page.getByRole('region', { name: STAND_IN_PROVIDER_NAME });
  await provider.getByRole('button').first().click();
  await expect(provider.getByText('Pantry', { exact: true })).toBeVisible();
  await audit(page, ui, 'a provider and its key', KNOWN);

  await provider.getByRole('button', { name: `Add to ${STAND_IN_PROVIDER_NAME}` }).click();
  await expect(page.getByRole('menuitem', { name: 'API key' })).toBeVisible();
  await audit(page, ui, 'the Add menu', KNOWN);
  await page.getByRole('menuitem', { name: 'API key' }).click();
  await expect(page.getByRole('dialog', { name: 'Add New API Key' })).toBeVisible();
  await audit(page, ui, 'the key dialog', KNOWN);
});

test('the keys, going out and coming in', async ({ page, ui }) => {
  await open(page, '/settings?section=api-keys');
  await page.getByRole('button', { name: 'Delete', exact: true }).first().click();
  await expect(page.getByText('Delete this API key?')).toBeVisible();
  await audit(page, ui, 'a key about to be deleted', KNOWN);
  await page.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const out = page.getByRole('dialog', { name: 'Export API Keys' });
  await out.getByLabel('Passphrase *', { exact: true }).fill('short');
  await audit(page, ui, 'the export dialog', KNOWN);
  await out.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByRole('dialog').getByText('Click to select file')).toBeVisible();
  await audit(page, ui, 'the import dialog', KNOWN);
});

test('the connection profiles and their editor', async ({ page, ui, instance, provider }) => {
  await instance.api('/api/v1/connection-profiles', {
    method: 'POST',
    expect: 201,
    body: { name: 'Night Shift', provider: STAND_IN_PROVIDER, modelName: STAND_IN_MODELS[1], baseUrl: provider.baseUrl },
  });
  await open(page, '/settings?section=connection-profiles');
  await expect(page.getByRole('button', { name: 'Drag to reorder', exact: true })).toHaveCount(2);
  await audit(page, ui, 'the connection profiles', KNOWN);

  await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Edit Connection Profile' });
  await dialog.getByRole('button', { name: 'Connect' }).click();
  await expect(dialog.getByRole('status')).toBeVisible();
  await audit(page, ui, 'a connection profile being edited', KNOWN);
  await dialog.getByRole('combobox', { name: 'Transport *' }).selectOption('courier');
  await expect(dialog.getByRole('button', { name: 'Connect' })).toHaveCount(0);
  await audit(page, ui, 'a Courier profile being edited', KNOWN);
});

test('the image and embedding profiles and their editors', async ({ page, ui, instance }) => {
  await instance.api('/api/v1/embedding-profiles', {
    method: 'POST',
    expect: 201,
    body: { name: 'House', provider: 'BUILTIN', modelName: 'tfidf-bm25-v1', isDefault: false },
  });
  await open(page, '/settings?section=image-profiles');
  await page.getByRole('button', { name: 'New Profile' }).first().click();
  await expect(page.getByRole('dialog', { name: 'Create Image Profile' })).toBeVisible();
  await audit(page, ui, 'an image profile being made', KNOWN);

  await open(page, '/settings?section=embedding-profiles');
  await expect(page.getByText('House', { exact: true })).toBeVisible();
  await audit(page, ui, 'the embedding profiles', KNOWN);
  await page.getByRole('button', { name: 'New Profile' }).click();
  await expect(page.getByRole('dialog', { name: 'Create Embedding Profile' })).toBeVisible();
  await audit(page, ui, 'an embedding profile being made', KNOWN);
});

test('the plugins', async ({ page, ui }) => {
  // The update check and the search ask npm, which a run never reaches.
  const answers: Record<string, unknown> = {
    'check-upgrades': {
      lastChecked: '2026-12-01T09:00:00Z',
      failed: [{ packageName: 'qtap-plugin-lamp', pluginTitle: 'Lamp', currentVersion: '1.0.0', error: 'npm is at lunch' }],
      upgrades: [
        {
          packageName: 'qtap-plugin-gears', pluginTitle: 'Gears', currentVersion: '1.0.0', latestVersion: '2.0.0', isNonBreaking: false,
          npmUrl: 'https://npm.example.com/gears', changelogUrl: 'https://gears.example.com/changes',
        },
      ],
    },
    search: { results: [{ name: 'qtap-plugin-gears', version: '2.0.0', description: 'Gears', keywords: ['gears'], updated: '2026-11-01T09:00:00Z', score: 1 }] },
  };
  await page.route(
    (url) => url.pathname === '/api/v1/plugins' && (url.searchParams.get('action') ?? '') in answers,
    (route) => route.fulfill({ json: answers[new URL(route.request().url()).searchParams.get('action') ?? ''] }),
  );
  await open(page, '/settings?section=plugins');
  await expect(page.getByRole('switch').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Upgrades (1)' })).toBeVisible();
  await audit(page, ui, 'the installed plugins', KNOWN);

  await page.getByRole('button', { name: 'Upgrades (1)' }).click();
  await expect(page.getByText('Some Plugins Could Not Be Checked')).toBeVisible();
  await audit(page, ui, 'the upgrades', KNOWN);
  await page.getByRole('button', { name: 'Upgrade', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: 'Confirm Plugin Upgrade' });
  await expect(confirm).toBeVisible();
  await audit(page, ui, 'a breaking upgrade asked about', KNOWN);
  await confirm.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Browse npm' }).click();
  await page.getByRole('button', { name: 'Search', exact: true }).last().click();
  await expect(page.getByRole('button', { name: 'Install', exact: true })).toBeVisible();
  await audit(page, ui, 'what npm offers', KNOWN);

  await page.getByRole('button', { name: 'Installed', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).last().click();
  const dialog = page.getByRole('dialog', { name: / Settings$/ });
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeEnabled();
  await audit(page, ui, 'a plugin’s settings', KNOWN);
});
