/**
 * The workspace paints one backdrop, and each surface with a picture of its own
 * puts that picture there (5.0 port, lane L2: `provideSubsystemBackdropReporter`
 * in `web/src/app/workspace/workspace-backdrop.ts`).
 */

import { DEFAULT_SUBSYSTEM_DEFINITIONS } from '../../../lib/foundry/subsystem-defaults';

import { expect, test } from '../support/harness';

const SURFACES = [
  { open: 'salon-list', picture: DEFAULT_SUBSYSTEM_DEFINITIONS.salon.backgroundImage },
  // With no group named, Settings opens on whatever wants attention first.
  { open: 'settings&group=moderation', picture: DEFAULT_SUBSYSTEM_DEFINITIONS.concierge.backgroundImage },
  { open: 'files', picture: DEFAULT_SUBSYSTEM_DEFINITIONS['commonplace-book'].backgroundImage },
  { open: 'photos', picture: DEFAULT_SUBSYSTEM_DEFINITIONS.lantern.backgroundImage },
  { open: 'aurora', picture: DEFAULT_SUBSYSTEM_DEFINITIONS.aurora.backgroundImage },
];

for (const { open, picture } of SURFACES) {
  test(`${open} paints its picture behind the workspace`, async ({ page }) => {
    await page.goto(`/workspace?open=${open}`);
    const layer = page.locator('.qt-workspace-backdrop-layer');
    await expect(layer).toHaveCount(1);
    await expect(layer).toHaveCSS('background-image', new RegExp(`${picture.replaceAll('.', '\\.')}"\\)$`));
    await expect.poll(async () => (await layer.boundingBox())?.width ?? 0).toBeGreaterThan(300);
    await expect.poll(async () => (await layer.boundingBox())?.height ?? 0).toBeGreaterThan(300);
    expect((await page.request.get(picture)).ok()).toBe(true);
  });
}
