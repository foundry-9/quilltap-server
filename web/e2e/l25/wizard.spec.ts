/**
 * The setup wizard in Settings (5.0 port, lane L25): run to a working profile
 * over a setup that already has one, then with a provider that takes a key.
 */

import { expect, STAND_IN_MODELS, STAND_IN_PROVIDER, STAND_IN_PROVIDER_NAME, test } from '../support/harness';
import { addressOllama, atStep, card, choose, credentials, openWizard, press, PRETEND_KEY, validateStandIn } from './wizard';

interface Profile {
  id: string;
  name: string;
  provider: string;
  modelName: string;
  baseUrl: string | null;
  isDefault: boolean;
  isCheap: boolean;
}

test('the wizard, from Settings to a working profile and back', async ({ page, instance, provider }) => {
  const profiles = async () =>
    (await instance.api<{ profiles: Profile[] }>('/api/v1/connection-profiles')).json?.profiles ?? [];
  const [before] = await profiles();

  await test.step('the Settings card opens it in a tab of its own', async () => {
    await page.goto('/settings?section=setup-wizard');
    await page.getByRole('link', { name: 'Walk through providers, keys, models and profiles in one guided pass.' }).click();
    await expect(page.getByRole('tab', { name: 'Provider Setup' })).toHaveAttribute('aria-selected', 'true');
    await atStep(page, 'Choose Your Providers');
    await expect(page.getByText('Step 3 of 3')).toHaveCount(0);
  });

  await test.step('the provider in use is ticked, its address shown, and another address must be proved', async () => {
    await expect(card(page, STAND_IN_PROVIDER_NAME)).toHaveAttribute('aria-pressed', 'true');
    await press(page, 'Next');
    await atStep(page, 'Present Your Credentials');
    await expect(page.getByLabel('Base URL', { exact: true })).toHaveValue(provider.baseUrl);
    await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeEnabled();

    await validateStandIn(page, `${provider.baseUrl}/nowhere`);
    await expect(page.getByRole('button', { name: 'Validate', exact: true })).toBeEnabled();
    await expect(page.getByText('Connection validated successfully.')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
    await validateStandIn(page, provider.baseUrl);
    await expect(page.getByText('Connection validated successfully.')).toBeVisible();
    await press(page, 'Next');
  });

  await test.step('a chat model, and a background model by hand', async () => {
    await atStep(page, 'Select Your Models');
    const chat = page.getByRole('combobox', { name: `${STAND_IN_PROVIDER_NAME} chat model` });
    // The default profile the instance has is where the wizard starts.
    await expect(chat).toHaveValue(STAND_IN_MODELS[0]);
    await expect(chat.getByRole('option')).toHaveText(['Select or search a model', ...STAND_IN_MODELS]);
    await chat.selectOption(STAND_IN_MODELS[1]);

    await expect(page.getByRole('radio', { name: /^Auto/ })).toBeChecked();
    await page.getByRole('radio', { name: /^Manual/ }).check();
    await page.getByRole('combobox', { name: 'Provider', exact: true }).selectOption(STAND_IN_PROVIDER_NAME);
    await page.getByRole('combobox', { name: 'Background (cheap) model' }).selectOption(STAND_IN_MODELS[0]);
    await press(page, 'Next');
  });

  await test.step('memory and pictures are optional', async () => {
    await atStep(page, 'The Memory Engine');
    await press(page, 'Skip');
    await atStep(page, 'The Lantern');
    await expect(page.getByText('None of your selected providers support image generation.')).toBeVisible();
    await press(page, 'Skip');
  });

  await test.step('the review tests both models and saves them', async () => {
    await atStep(page, 'Review & Confirm');
    await expect(page.getByText(`${STAND_IN_PROVIDER_NAME} — ${STAND_IN_MODELS[1]}`)).toBeVisible();
    await expect(page.getByText(`Manual — ${STAND_IN_PROVIDER_NAME} — ${STAND_IN_MODELS[0]}`)).toBeVisible();
    provider.reset();
    await press(page, 'Test All');
    await expect(page.getByRole('status').filter({ hasText: 'Chat and the background model work' })).toBeVisible();
    expect(provider.chatRequests.map((request) => request.model)).toEqual([STAND_IN_MODELS[1], STAND_IN_MODELS[0]]);

    await press(page, 'Save & Complete');
    await expect(page.getByText('Configuration saved successfully.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Saved', exact: true })).toBeDisabled();
  });

  await test.step('the default profile moved to the new model, and the background one was made', async () => {
    const after = await profiles();
    expect(after).toHaveLength(2);
    expect(after.find((profile) => profile.id === before.id)).toMatchObject({
      name: `${STAND_IN_PROVIDER_NAME} - ${STAND_IN_MODELS[1]}`,
      provider: STAND_IN_PROVIDER,
      modelName: STAND_IN_MODELS[1],
      baseUrl: provider.baseUrl,
      isDefault: true,
    });
    const cheap = after.find((profile) => profile.id !== before.id);
    expect(cheap).toMatchObject({
      name: `Cheap - ${STAND_IN_PROVIDER_NAME} - ${STAND_IN_MODELS[0]}`,
      modelName: STAND_IN_MODELS[0],
      isCheap: true,
      isDefault: false,
    });
    const settings = await instance.api<{ cheapLLMSettings: Record<string, unknown> }>('/api/v1/settings/chat');
    expect(settings.json?.cheapLLMSettings).toMatchObject({ strategy: 'USER_DEFINED', userDefinedProfileId: cheap?.id });
  });

  await test.step('Continue goes back to Settings and closes the tab', async () => {
    await press(page, 'Continue to Quilltap');
    await expect(page.getByRole('heading', { level: 1, name: 'Settings · The Foundry' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Provider Setup' })).toHaveCount(0);
  });
});

test('a key is stored once, and a second run shows it only as a mask', async ({ page, instance, provider }) => {
  const keys = async () =>
    (await instance.api<{ apiKeys: Array<{ provider: string; label: string }> }>('/api/v1/api-keys')).json?.apiKeys ?? [];

  await test.step('the key is tested, then stored', async () => {
    await openWizard(page);
    await choose(page, 'OpenAI');
    await press(page, 'Next');
    const key = page.getByLabel('OpenAI API Key');
    await expect(key).toHaveAttribute('type', 'password');
    await expect(page.getByRole('button', { name: 'Validate', exact: true })).toBeDisabled();
    await key.fill(PRETEND_KEY);
    await press(page, 'Validate');
    await expect(credentials(page, 'OpenAI').getByText('Connection validated successfully.')).toBeVisible();
    expect(provider.requests.some((request) => request.authorization === `Bearer ${PRETEND_KEY}`)).toBe(true);
    expect((await keys()).map(({ provider: of, label }) => [of, label])).toEqual([['OPENAI', 'OpenAI (Setup Wizard)']]);
  });

  await test.step('left unfinished, the run has made no profile', async () => {
    await page.reload();
    const images = await instance.api<{ profiles: unknown[] }>('/api/v1/image-profiles');
    expect(images.json?.profiles).toEqual([]);
  });

  await test.step('the second run has the provider ticked and the key masked', async () => {
    await openWizard(page);
    await expect(card(page, 'OpenAI')).toHaveAttribute('aria-pressed', 'true');
    await choose(page, 'Ollama');
    await choose(page, STAND_IN_PROVIDER_NAME);
    await press(page, 'Next');
    await expect(page.getByLabel('OpenAI API Key')).toHaveValue('********');
    const revalidate = credentials(page, 'OpenAI').getByRole('button', { name: 'Re-validate' });
    await revalidate.click();
    await expect(revalidate).toBeEnabled();
    expect(await keys()).toHaveLength(1);
    await addressOllama(page, provider.baseUrl);
    await validateStandIn(page, provider.baseUrl);
    await expect(page.getByText('Connection validated successfully.')).toHaveCount(3);
    await press(page, 'Next');
  });

  await test.step('embedding and image models are offered, tested where they can be, and saved', async () => {
    await atStep(page, 'Select Your Models');
    await page.getByRole('combobox', { name: `${STAND_IN_PROVIDER_NAME} chat model` }).selectOption(STAND_IN_MODELS[0]);
    await press(page, 'Next');

    await atStep(page, 'The Memory Engine');
    await page.getByRole('group', { name: 'Embedding Provider' }).getByRole('button', { name: /^Ollama / }).click();
    const embedding = page.getByRole('combobox', { name: 'Embedding model' });
    await embedding.selectOption('nomic-embed-text');
    await expect(page.getByText('768-dimensional')).toBeVisible();
    await press(page, 'Next');

    await atStep(page, 'The Lantern');
    await page.getByRole('group', { name: 'Image Provider' }).getByRole('button', { name: /^OpenAI / }).click();
    await page.getByRole('combobox', { name: 'Image model' }).selectOption('gpt-image-1');
    await press(page, 'Next');

    await atStep(page, 'Review & Confirm');
    await expect(page.getByText('Ollama — nomic-embed-text (768d)')).toBeVisible();
    await expect(page.getByText('Not tested here, as a test would commission')).toBeVisible();
    // The stand-in makes no embeddings, so that row fails and the all-clear is withheld.
    await press(page, 'Test All');
    await expect(page.getByRole('img', { name: 'Test failed' })).toBeVisible();
    await expect(page.getByRole('img', { name: 'Test passed' })).toHaveCount(2);
    expect(provider.requests.some((request) => request.path.endsWith('/api/embed'))).toBe(true);
    await expect(page.getByRole('status').filter({ hasText: 'work' })).toHaveCount(0);

    await press(page, 'Save & Complete');
    await expect(page.getByText('Configuration saved successfully.')).toBeVisible();
    const images = await instance.api<{ profiles: Profile[] }>('/api/v1/image-profiles');
    expect(images.json?.profiles).toMatchObject([{ name: 'OpenAI - gpt-image-1', isDefault: true }]);
    const embeddings = await instance.api<{ profiles: Profile[] }>('/api/v1/embedding-profiles');
    // Beside the Built-in one every new instance has.
    expect(embeddings.json?.profiles.filter((profile) => profile.isDefault).map((profile) => profile.name)).toEqual([
      'Ollama - nomic-embed-text',
    ]);
  });
});

test('Back on the first step leaves for Settings', async ({ page }) => {
  await openWizard(page);
  await press(page, 'Back');
  await expect(page.getByRole('heading', { level: 1, name: 'Settings · The Foundry' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Provider Setup' })).toHaveCount(0);
});
