/** The AI Wizard on a character's page. */

import { expect, recordedDifference, test } from '../support/harness';
import { askFor, fromGenerateMenu, makeCharacter, openPage, read, wizard, wizardReply } from './arrange';

const titlesOf = (character: Record<string, unknown>) => (character['scenarios'] as Array<{ title: string }>).map((one) => one.title).sort();

test('writes what was reviewed, and nothing before Apply', async ({ page, instance, provider }) => {
  provider.reply = wizardReply;
  const id = await makeCharacter(instance, 'Hesper Vane');
  await openPage(page, id, 'Hesper Vane');
  await fromGenerateMenu(page, 'AI Wizard…');
  await askFor(wizard(page), [/^Title/, /^Physical Description/]);
  await wizard(page).getByRole('button', { name: 'Generate Character Content' }).click();
  await wizard(page).getByRole('button', { name: 'Title' }).click();
  await expect(wizard(page).getByText('The Lamplighter of Quay Street')).toBeVisible();
  expect((await read(instance, id)).title ?? '').toBe('');

  await wizard(page).getByRole('button', { name: 'Apply to Character' }).click();
  await expect(page.getByText('Physical description saved')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('The Lamplighter of Quay Street');
  expect(await read(instance, id)).toMatchObject({
    title: 'The Lamplighter of Quay Street',
    physicalDescription: expect.objectContaining({ shortPrompt: 'tall, grey eyes, a scar on the chin' }),
  });
});

test.describe('what the character already has', () => {
  recordedDifference('web/port/L12/divergences.md');

  test('the scenarios already there are not saved again', async ({ page, instance, provider }) => {
    provider.reply = wizardReply;
    const id = await makeCharacter(instance, 'Ilse Marrow', { scenarios: [{ title: 'The quay', content: 'Fog.' }] });
    await openPage(page, id, 'Ilse Marrow');
    await fromGenerateMenu(page, 'AI Wizard…');
    await askFor(wizard(page), [/^Scenarios/]);
    await wizard(page).getByRole('button', { name: 'Generate Character Content' }).click();
    await wizard(page).getByRole('button', { name: 'Apply to Character' }).click();
    await expect(page.getByText('1 scenario created')).toBeVisible();
    expect(titlesOf(await read(instance, id))).toEqual(['Low tide', 'The quay']);
  });

  test('a physical description already there is not replaced unasked', async ({ page, instance, provider }) => {
    provider.reply = wizardReply;
    const id = await makeCharacter(instance, 'Petra Lisle');
    await instance.api(`/api/v1/characters/${id}`, { method: 'PUT', body: { physicalDescription: { fullDescription: 'Small, and quick.' } } });
    await openPage(page, id, 'Petra Lisle');
    await fromGenerateMenu(page, 'AI Wizard…');
    await askFor(wizard(page), [/^Title/, /^Physical Description/]);
    await wizard(page).getByRole('button', { name: 'Generate Character Content' }).click();
    await wizard(page).getByRole('button', { name: 'Apply to Character' }).click();
    const question = page.getByRole('alertdialog');
    await expect(question).toContainText('Physical Description');
    await question.getByRole('button', { name: 'Keep what is there' }).click();
    // The title, which was empty, is written all the same.
    await expect.poll(async () => (await read(instance, id)).title).toBe('The Lamplighter of Quay Street');
    expect((await read(instance, id)).physicalDescription).toMatchObject({ fullDescription: 'Small, and quick.' });
  });

  test('closing asks first when something was typed', async ({ page, instance }) => {
    const id = await makeCharacter(instance, 'Corin Ashe');
    await openPage(page, id, 'Corin Ashe');
    await fromGenerateMenu(page, 'AI Wizard…');
    await wizard(page).getByRole('button', { name: 'Next' }).click();
    await wizard(page).getByRole('button', { name: 'Next' }).click();
    await wizard(page).getByRole('textbox', { name: 'Background Context' }).fill('A harbour town in winter.');
    await page.keyboard.press('Escape');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Keep editing' }).click();
    await expect(wizard(page).getByRole('textbox', { name: 'Background Context' })).toHaveValue('A harbour town in winter.');
    await wizard(page).getByRole('button', { name: 'Close' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes' }).click();
    await expect(wizard(page)).toBeHidden();
  });
});
