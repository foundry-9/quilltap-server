/** Dialogs and the keyboard. */

import { expect, type Locator, type Page } from '@playwright/test';

/**
 * Presses Escape once `dialog` has focus. A dialog takes it a frame after it
 * is drawn. A button that was off while it worked has lost it by then, and a
 * key pressed with focus nowhere reaches no dialog in a pane.
 */
export async function escapeFrom(page: Page, dialog: Locator): Promise<void> {
  await expect.poll(() => dialog.evaluate((one) => one.contains(document.activeElement)), { message: 'focus is in the dialog' }).toBe(true);
  await page.keyboard.press('Escape');
}
