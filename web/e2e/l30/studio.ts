/**
 * What both of L30's files arrange: an OpenAI image profile whose pictures the
 * provider stand-in paints, and the studio's parts by role and name.
 */

import type { Locator, Page } from '@playwright/test';

import type { Instance } from '../support/instance';

export const PROFILE = 'The Brass Easel';
export const SITTER = 'Araminta Quayle';

/** A made-up key, an image profile that uses it, and a character to insert by name; once for an instance. */
export async function furnish(instance: Instance): Promise<void> {
  const there = await instance.api<{ profiles: unknown[] }>('/api/v1/image-profiles');
  if (there.json?.profiles.length) return;
  const key = await instance.api<{ apiKey?: { id: string }; id?: string }>('/api/v1/api-keys', {
    method: 'POST',
    body: { provider: 'OPENAI', label: 'Easel key', apiKey: 'not-a-real-key' },
  });
  await instance.api('/api/v1/image-profiles', {
    method: 'POST',
    body: {
      name: PROFILE,
      provider: 'OPENAI',
      apiKeyId: key.json?.apiKey?.id ?? key.json?.id,
      modelName: 'gpt-image-1',
      isDefault: true,
      parameters: { quality: 'low' },
    },
  });
  await instance.api('/api/v1/characters', {
    method: 'POST',
    body: { name: SITTER, description: 'A tall woman in a green travelling coat.' },
  });
}

export const promptBox = (page: Page): Locator => page.getByRole('textbox', { name: 'Image Prompt' });
export const generateButton = (page: Page): Locator => page.getByRole('button', { name: /^Generate (Image|Again)$/ });
/** The attempts, newest first. */
export const attempts = (page: Page): Locator => page.getByRole('list', { name: 'Attempts' }).locator('> .qt-card');

/** Open the studio with a profile to use, and wait until it is chosen and its options drawn. */
export async function openStudio(page: Page, instance: Instance): Promise<void> {
  await furnish(instance);
  await page.goto('/workspace?open=generate-image');
  await page.getByRole('combobox', { name: 'Quality' }).waitFor();
}
