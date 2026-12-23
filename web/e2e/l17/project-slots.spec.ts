/**
 * The parts of a project's page that other lanes own (spec 3 §4.4), each with
 * the lane it waits for. A declaration is deleted by whoever wires that part
 * in, since its tests then pass.
 */

import { expect, notPortedYet, test } from '../support/harness';
import { makeProject, openCard, openProject } from './arrange';

const CARDS: [lane: string, title: string][] = [
  ['L20', 'Scenarios (0)'],
  ['L13', 'Wardrobe (0)'],
  ['L16', 'Disguises (0)'],
  ['L7', 'History'],
];
for (const [lane, title] of CARDS) {
  test.describe(`the card ${title}`, () => {
    notPortedYet(lane, `${title} on a project’s page`);

    test('is there, and opens', async ({ page, instance }) => {
      const name = `The Annals, ${title}`;
      await openProject(page, await makeProject(instance, name), name);
      await openCard(page, title);
    });
  });
}

const FIELDS: [lane: string, card: string, name: string][] = [
  ['L23', 'Model Behavior', 'Inline Brahma Engine'],
  ['L22', 'Model Behavior', 'Web Search Provider'],
];
for (const [lane, card, name] of FIELDS) {
  test.describe(`the setting ${name}`, () => {
    notPortedYet(lane, `${name} on a project’s page`);

    test('offers what is inherited', async ({ page, instance }) => {
      const project = `The Annals, ${name}`;
      await openProject(page, await makeProject(instance, project), project);
      await expect((await openCard(page, card)).getByRole('combobox', { name })).toHaveValue('');
    });
  });
}

test.describe('the house style', () => {
  notPortedYet('L23', 'the aesthetic editors on a project’s page');

  test('has an editor for scenes and one for people', async ({ page, instance }) => {
    await openProject(page, await makeProject(instance, 'The Paint Box'), 'The Paint Box');
    await openCard(page, 'Image Generation');
    await expect(page.getByRole('textbox', { name: 'Default Image Aesthetic' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Default Character Aesthetic' })).toBeVisible();
  });
});

const DIALOGS: [card: string, button: string, dialog: RegExp][] = [
  ['Project Settings', 'View/Edit', /State/],
  ['Model Behavior', 'Configure', /Tool/],
];
for (const [card, button, dialog] of DIALOGS) {
  test.describe(`the dialog behind ${button}`, () => {
    notPortedYet('L6', `the dialog behind ${button} on a project’s page`);

    test('opens', async ({ page, instance }) => {
      const project = `The Cabinet, ${card}`;
      await openProject(page, await makeProject(instance, project), project);
      await (await openCard(page, card)).getByRole('button', { name: button }).click();
      await expect(page.getByRole('dialog', { name: dialog })).toBeVisible();
    });
  });
}
