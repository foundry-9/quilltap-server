/** What both of L25's files do: open the wizard and move through it by role and name. */

import type { Page } from '@playwright/test';

import { expect, STAND_IN_PROVIDER_NAME } from '../support/harness';

/**
 * Not a key, and shaped like none. The stand-in answers for the OpenAI
 * provider's key check and its chat, model-list and image calls. **It does not
 * answer for OpenAI's embeddings:** that part of the plugin has the real address
 * written into it and ignores `OPENAI_BASE_URL`, so a spec here must never test
 * or save an OpenAI embedding model. Ollama takes its address from the wizard,
 * so it is the embedding provider these specs use.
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

/** Point Ollama, for its embedding models, at the stand-in, which knows nothing of its API and refuses politely. */
export async function addressOllama(page: Page, baseUrl: string): Promise<void> {
  await page.getByLabel('Ollama Base URL').fill(baseUrl);
}

/** Give the stand-in its address and have it accepted. */
export async function validateStandIn(page: Page, baseUrl: string): Promise<void> {
  await atStep(page, 'Present Your Credentials');
  await page.getByLabel('Base URL', { exact: true }).fill(baseUrl);
  // The stand-in is the last provider chosen, so its button is the last.
  await page.getByRole('button', { name: 'Validate', exact: true }).last().click();
}
