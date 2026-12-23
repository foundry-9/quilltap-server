/**
 * axe over the Settings page (5.0 port, lane L21): the page at rest, searched,
 * through a lens and on a phone; the Appearance card with a registry unfolded
 * and a theme's preview open; the Tags card; the Providers card. The cards
 * other lanes port stay folded: their lanes audit them.
 */

import type { Page } from '@playwright/test';

import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';

const KNOWN: readonly KnownFinding[] = [];

const PHONE = { width: 420, height: 800 };

async function open(page: Page, address: string): Promise<void> {
  await page.goto(address);
  await expect(page.getByRole('heading', { level: 1, name: 'Settings · The Foundry' })).toBeVisible();
}

test('the page: a group, a search, a lens, a phone', async ({ page, ui }) => {
  await open(page, '/settings?group=images');
  await expect(page.getByRole('region', { name: 'Images' })).toBeVisible();
  await audit(page, ui, 'a group at rest', KNOWN);

  // A search opens every card it finds, so it is one that finds none.
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('zzzz');
  await expect(page.getByText('Nothing here answers to that description.')).toBeVisible();
  await audit(page, ui, 'a search that finds nothing', KNOWN);
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('');

  await page.getByRole('button', { name: 'Pascal the Croupier' }).click();
  await expect(page.getByRole('button', { name: 'Show everything' })).toBeVisible();
  await audit(page, ui, 'the page through a lens', KNOWN);
  await page.getByRole('button', { name: 'Show everything' }).click();

  await page.setViewportSize(PHONE);
  await expect(page.getByRole('combobox', { name: 'Section' })).toBeVisible();
  await audit(page, ui, 'a group on a phone', KNOWN);
});

test('the Appearance card, the theme registries and a preview', async ({ page, ui }) => {
  // The registries are on the internet, which a run never reaches: a made-up one answers.
  const answers: Record<string, unknown> = {
    registry: {
      themes: [
        {
          id: 'verdigris',
          name: 'Verdigris',
          description: 'Green copper and old gaslight.',
          author: 'The Roof Committee',
          version: '1.2.0',
          registryUrl: 'https://registry.example.com/themes',
          verified: true,
          compatible: true,
          installed: false,
          previewColors: { dark: { background: '#10201c', primary: '#43b3ae', secondary: '#2f5d50', accent: '#b8860b' } },
        },
        {
          id: 'antimacassar',
          name: 'Antimacassar',
          registryUrl: 'https://registry.example.com/themes',
          verified: false,
          compatible: false,
          installed: false,
        },
      ],
    },
    'registry-sources': { sources: [{ name: 'Made-up registry', url: 'https://registry.example.com/themes', enabled: true }] },
  };
  await page.route(
    (url) => url.pathname === '/api/v1/themes' && (url.searchParams.get('action') ?? '') in answers,
    (route) => route.fulfill({ json: answers[new URL(route.request().url()).searchParams.get('action') ?? ''] }),
  );

  await open(page, '/settings?section=appearance');
  await expect(page.getByRole('button', { name: 'Select Default theme' })).toBeVisible();
  await audit(page, ui, 'the Appearance card', KNOWN);

  await page.getByRole('button', { name: 'Browse Themes' }).click();
  await expect(page.getByText('Verdigris', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add Source' }).click();
  await expect(page.getByRole('textbox', { name: 'URL' })).toBeVisible();
  await audit(page, ui, 'the theme registries unfolded', KNOWN);

  await page.getByRole('button', { name: 'Preview' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Default' });
  await expect(dialog.getByRole('heading', { name: 'Welcome to Quilltap' })).toBeVisible();
  await audit(page, ui, 'a theme previewed in light', KNOWN);
  await dialog.getByRole('button', { name: 'Dark' }).click();
  // The change of mode is a transition of its own: it has begun once this is pressed.
  await expect(dialog.getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true');
  await audit(page, ui, 'a theme previewed in dark', KNOWN);
});

test('the Tags card', async ({ page, ui, instance }) => {
  await instance.api('/api/v1/tags', { method: 'POST', body: { name: 'Barometers' } });
  await open(page, '/settings?section=tags');
  await page.getByRole('combobox', { name: 'Tag', exact: true }).selectOption({ label: 'Barometers' });
  await page.getByRole('button', { name: 'Add Style' }).click();
  await expect(page.getByRole('checkbox', { name: 'Bold' })).toBeEnabled();
  await audit(page, ui, 'the Tags card with a styled tag', KNOWN);

  await page.getByRole('button', { name: 'Delete tag Barometers' }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await audit(page, ui, 'a tag about to be deleted', KNOWN);
});

test('the Providers card', async ({ page, ui }) => {
  await open(page, '/settings?group=connections');
  const provider = page.getByRole('region', { name: 'OpenAI-Compatible' });
  await provider.getByRole('button').first().click();
  await expect(provider.getByRole('listitem')).toHaveCount(1);
  await audit(page, ui, 'a provider unfolded', KNOWN);
});
