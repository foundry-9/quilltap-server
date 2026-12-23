/** The character optimizer, from a character's page. */

import type { Page } from '@playwright/test';

import { expect, recordedDifference, test, type Instance } from '../support/harness';
import { fromGenerateMenu, makeCharacter, openPage, optimizer, optimizerReply, read } from './arrange';

const BEFORE = { identity: 'Lights the lamps on Quay Street.', personality: 'You keep your own counsel.' };

/** Open the optimizer on a new character of that name, with instructions and no memories. */
async function prepare(page: Page, instance: Instance, name: string): Promise<string> {
  const id = await makeCharacter(instance, name, BEFORE);
  await openPage(page, id, name);
  await fromGenerateMenu(page, 'Refine from memories & instructions…');
  await optimizer(page).getByRole('textbox', { name: /^Your Instructions/ }).fill('Soften her temper.');
  await optimizer(page).getByRole('checkbox', { name: /^Consult the Commonplace Book/ }).uncheck();
  return id;
}

const commence = (page: Page) => optimizer(page).getByRole('button', { name: 'Commence Refinement' }).click();

test('an accepted refinement is saved, and nothing before Apply', async ({ page, instance, provider }) => {
  provider.reply = optimizerReply;
  const id = await prepare(page, instance, 'Hesper Vane');
  await commence(page);
  const dialog = optimizer(page);
  await expect(dialog.getByText('Proposal 1 of 2')).toBeVisible();
  await dialog.getByRole('button', { name: 'Accept', exact: true }).click();
  await dialog.getByRole('button', { name: 'Next' }).click();
  await dialog.getByRole('button', { name: 'Reject' }).click();
  await expect(dialog.getByText('1 change accepted so far')).toBeVisible();
  await dialog.getByRole('button', { name: 'Review & Apply Changes' }).click();
  await expect(dialog.getByRole('heading', { name: '1 Amendment Awaiting Commission' })).toBeVisible();
  expect(await read(instance, id)).toMatchObject(BEFORE);

  await dialog.getByRole('button', { name: 'Apply 1 Change' }).click();
  await expect(dialog.getByRole('heading', { name: 'Refinements Commissioned' })).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('textbox', { name: 'Identity' })).toHaveText(/known by name to each house/);
  expect(await read(instance, id)).toMatchObject({
    identity: 'Lights every lamp on Quay Street, and is known by name to each house.',
    personality: BEFORE.personality,
  });
});

test.describe('what is written and where it goes', () => {
  recordedDifference('web/port/L12/divergences.md');

  test('an amendment stays with its own proposal', async ({ page, instance, provider }) => {
    provider.reply = optimizerReply;
    const id = await prepare(page, instance, 'Ilse Marrow');
    await commence(page);
    const dialog = optimizer(page);
    const wording = dialog.getByRole('textbox', { name: 'Amend the Proposed Wording' });
    await dialog.getByRole('button', { name: 'Edit & Accept' }).click();
    await wording.fill('Lights the lamps, and sings at it.');
    await dialog.getByRole('button', { name: 'Next' }).click();
    await expect(dialog.getByText('Proposal 2 of 2')).toBeVisible();
    await expect(wording).toBeHidden();
    await dialog.getByRole('button', { name: 'Previous' }).click();
    await expect(wording).toHaveValue('Lights the lamps, and sings at it.');
    await dialog.getByRole('button', { name: 'Accept Amended Version' }).click();
    await dialog.getByRole('button', { name: 'Review & Apply Changes' }).click();
    await dialog.getByRole('button', { name: 'Apply 1 Change' }).click();
    await expect(dialog).toBeHidden();
    expect(await read(instance, id)).toMatchObject({ identity: 'Lights the lamps, and sings at it.', personality: BEFORE.personality });
  });

  test('a dossier filed in the vault is announced', async ({ page, instance, provider }) => {
    provider.reply = optimizerReply;
    const id = await prepare(page, instance, 'Petra Lisle');
    await optimizer(page).getByRole('checkbox', { name: /^Save as suggestions in the vault/ }).check();
    await commence(page);
    await expect(optimizer(page).getByRole('heading', { name: 'Suggestions Inscribed' })).toBeVisible();
    await expect(optimizer(page).getByText(/Suggestions\/refinement-.*\.md/)).toBeVisible();
    await optimizer(page).getByRole('button', { name: 'Close' }).click();
    await expect(optimizer(page)).toBeHidden();
    expect(await read(instance, id)).toMatchObject(BEFORE);
  });
});
