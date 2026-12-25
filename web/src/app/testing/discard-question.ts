import { expect, vi } from 'vitest';

import { pressKey, pressMouse } from './dom';

const question = () => document.querySelector<HTMLElement>('.qt-dialog[role="alertdialog"]');
const form = () => document.querySelector<HTMLElement>('.qt-dialog[role="dialog"]');

/**
 * The one open dialog keeps its words (#516): a press on its backdrop does
 * nothing, and `close` (Escape, unless a spec presses another way out) brings
 * up "Discard changes?" with the dialog still there.
 */
export async function expectDiscardQuestion(close: () => void = () => pressKey('Escape', form()!)): Promise<void> {
  pressMouse(form()!.closest('.qt-dialog-overlay')!);
  expect(question()).toBeNull();
  close();
  await vi.waitFor(() => expect(question()?.textContent).toContain('Discard changes'));
  expect(form()).not.toBeNull();
}
