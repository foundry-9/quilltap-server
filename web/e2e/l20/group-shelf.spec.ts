/** A group's own scenarios shelf, on the group's page (5.0 port, lanes L10 and L20). */

import { expect, test } from '../support/harness';
import { builder, file, kept, row, sendTheHost } from './shelf';

test("a group's shelf is stocked by hand and by the Host", async ({ page, instance, provider }) => {
  const { json } = await instance.api<{ group: { id: string } }>('/api/v1/groups', { method: 'POST', body: { name: 'The Aeronauts' } });
  const base = `/api/v1/groups/${json!.group.id}/scenarios`;
  await file(instance, { filename: 'hangar', name: 'The Hangar', body: 'Oil and canvas.' }, base);
  await page.goto(`/aurora/groups/${json!.group.id}`);
  const card = page.getByRole('button', { name: /^Scenarios \(1\)/ });
  await expect(card).toBeVisible();
  // It stands as far under the stores card as the page's sections do (24 pixels, measured between the headers).
  const gap = async () => {
    const [stores, scenarios] = [await page.getByRole('button', { name: /^The Scriptorium/ }).boundingBox(), await card.boundingBox()];
    return stores && scenarios ? scenarios.y - stores.y - stores.height : null;
  };
  await expect(async () => {
    const now = await gap();
    expect(now).toBeGreaterThanOrEqual(24);
    expect(now).toBeLessThanOrEqual(30);
  }).toPass({ timeout: 5_000 });

  await card.click();
  await page.getByRole('radio', { name: 'Set The Hangar as group default' }).click();
  await expect(row(page, 'The Hangar').getByText('Default', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Ask the Host to set the scene' }).click();
  await expect(builder(page).getByRole('radio', { name: 'In-world' })).toBeChecked();
  provider.reply = 'The balloon strains at its ropes.';
  await sendTheHost(page, 'the launching field', 'noon');
  await builder(page).getByRole('button', { name: 'Save as scenario…' }).click();
  const save = page.getByRole('dialog', { name: 'File this scene as a scenario' });
  await expect(save.getByRole('combobox', { name: 'Where it lives' })).toHaveValue(`group:${json!.group.id}`);
  await save.getByRole('textbox', { name: 'Name' }).fill('The Launch');
  await save.getByRole('button', { name: 'Save' }).click();
  await expect(save).toBeHidden();
  await builder(page).getByRole('button', { name: 'Close' }).click();
  await expect(row(page, 'The Launch')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Scenarios \(2\)/ })).toBeVisible();
  expect((await kept(instance, base)).map((scenario) => scenario.name).sort()).toEqual(['The Hangar', 'The Launch']);
});
