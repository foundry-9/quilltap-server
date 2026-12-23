/**
 * The parts of a project's page that other lanes own (spec 3 §4.4), each with
 * the lane it waits for. A declaration is deleted by whoever wires that part
 * in, since its tests then pass.
 */

import { expect, notPortedYet, test } from '../support/harness';
import { makeProject, openCard, openProject } from './arrange';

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
