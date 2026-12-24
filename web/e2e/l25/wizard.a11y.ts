/** axe over the setup wizard in Settings (5.0 port, lane L25): each of its six steps, and what a refusal looks like. */

import { audit, type KnownFinding } from '../support/axe';
import { expect, STAND_IN_MODELS, STAND_IN_PROVIDER_NAME, test } from '../support/harness';
import { addressOllama, atStep, choose, credentials, openWizard, press, PRETEND_KEY, validateStandIn } from './wizard';

const KNOWN: readonly KnownFinding[] = [];

test('every step of the wizard passes axe', async ({ page, provider }) => {
  await openWizard(page);
  await audit(page, 'the providers, as the instance has them', KNOWN);
  await choose(page, 'OpenAI');
  await choose(page, 'Ollama');
  await choose(page, STAND_IN_PROVIDER_NAME);
  await audit(page, 'the providers, three chosen', KNOWN);
  await press(page, 'Next');

  await page.getByLabel('OpenAI API Key').fill(PRETEND_KEY);
  await credentials(page, 'OpenAI').getByRole('button', { name: 'Validate', exact: true }).click();
  await expect(credentials(page, 'OpenAI').getByText('Connection validated successfully.')).toBeVisible();
  await addressOllama(page, provider.baseUrl);
  await validateStandIn(page, `${provider.baseUrl}/nowhere`);
  await expect(page.getByRole('button', { name: 'Validating...' })).toHaveCount(0);
  await audit(page, 'the credentials, two accepted and one refused', KNOWN);
  await validateStandIn(page, provider.baseUrl);
  await expect(page.getByText('Connection validated successfully.')).toHaveCount(3);
  await press(page, 'Next');

  await atStep(page, 'Select Your Models');
  await page.getByRole('combobox', { name: `${STAND_IN_PROVIDER_NAME} chat model` }).selectOption(STAND_IN_MODELS[0]);
  await page.getByRole('radio', { name: /^Manual/ }).check();
  await page.getByRole('combobox', { name: 'Provider', exact: true }).selectOption(STAND_IN_PROVIDER_NAME);
  await page.getByRole('combobox', { name: 'Background (cheap) model' }).selectOption(STAND_IN_MODELS[1]);
  await audit(page, 'the models, with a background one by hand', KNOWN);
  await press(page, 'Next');

  await page.getByRole('group', { name: 'Embedding Provider' }).getByRole('button', { name: /^Ollama / }).click();
  await page.getByRole('combobox', { name: 'Embedding model' }).selectOption('nomic-embed-text');
  await audit(page, 'the embedding model', KNOWN);
  await press(page, 'Next');

  await page.getByRole('group', { name: 'Image Provider' }).getByRole('button', { name: /^OpenAI / }).click();
  await page.getByRole('combobox', { name: 'Image model' }).selectOption('gpt-image-1');
  await audit(page, 'the image model', KNOWN);
  await press(page, 'Next');

  await atStep(page, 'Review & Confirm');
  await audit(page, 'the review at rest', KNOWN);
  await press(page, 'Test All');
  await expect(page.getByRole('img', { name: 'Test failed' })).toBeVisible();
  await audit(page, 'the review with a test failed', KNOWN);
  await press(page, 'Save & Complete');
  await expect(page.getByText('Configuration saved successfully.')).toBeVisible();
  await audit(page, 'the setup saved', KNOWN);
});
