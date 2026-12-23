/**
 * The parts of a project's page that other lanes own (spec 3 §4.4), each with
 * the lane it waits for. A declaration is deleted by whoever wires that part
 * in, since its tests then pass.
 */

import { expect, notPortedYet, test } from '../support/harness';
import { makeProject, openCard, openProject } from './arrange';

const CARDS: [lane: string, title: string][] = [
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
