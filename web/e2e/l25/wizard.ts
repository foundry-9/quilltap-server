/** What both of L25's files do: open the wizard and move through it by role and name. */

import type { Page } from '@playwright/test';

import { expect, STAND_IN_PROVIDER_NAME } from '../support/harness';

/**
 * Not a key, and shaped like none. The stand-in answers for every call of the
 * OpenAI provider: its key check, chat, model lists, images and embeddings.
 * These specs take their embedding models from Ollama, which has its address
 * from the wizard.
 */
export const PRETEND_KEY = 'not-a-key-only-a-pretence';

export const press = (page: Page, name: string): Promise<void> => page.getByRole('button', { name, exact: true }).click();

export const card = (page: Page, provider: string) => page.getByRole('button', { name: new RegExp(`^${provider} `) });

/** Wait for the wizard's step of this title. */
export async function atStep(page: Page, title: string): Promise<void> {
  await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible();
}

export async function openWizard(page: Page): Promise<void> {
  await page.goto('/settings/wizard');
  await atStep(page, 'Choose Your Providers');
  await expect(card(page, STAND_IN_PROVIDER_NAME)).toBeVisible();
}

/** Tick a provider, unless what the instance already has ticked it. */
export async function choose(page: Page, provider: string): Promise<void> {
  const tile = card(page, provider);
  if ((await tile.getAttribute('aria-pressed')) !== 'true') await tile.click();
  await expect(tile).toHaveAttribute('aria-pressed', 'true');
}

/** A provider's card on the credentials step. */
export const credentials = (page: Page, provider: string) =>
  page.locator('.qt-card .qt-card').filter({ has: page.getByRole('heading', { level: 3, name: provider, exact: true }) });

/** Give a provider that takes an address its address, and press its Validate. */
async function address(page: Page, provider: string, label: string, baseUrl: string): Promise<void> {
  await atStep(page, 'Present Your Credentials');
  const own = credentials(page, provider);
  await own.getByLabel(label, { exact: true }).fill(baseUrl);
  await own.getByRole('button', { name: /^(Re-v|V)alidate$/ }).click();
}

/** Point Ollama, for its embedding models, at the stand-in, which answers as an Ollama with no models and embeds nothing. */
export async function addressOllama(page: Page, baseUrl: string): Promise<void> {
  // The stand-in's address ends in `/v1`, as an OpenAI-compatible server's does; Ollama's own routes are at its root.
  await address(page, 'Ollama', 'Ollama Base URL', baseUrl.replace(/\/v1\/?$/, ''));
  await expect(credentials(page, 'Ollama').getByText('Connection validated successfully.')).toBeVisible();
}

/** Give the stand-in its address and press Validate. */
export const validateStandIn = (page: Page, baseUrl: string): Promise<void> =>
  address(page, STAND_IN_PROVIDER_NAME, 'Base URL', baseUrl);
