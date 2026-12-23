import { TestBed } from '@angular/core/testing';

import { clearBody } from '../../testing/dom';
import { ToastService } from '../../ui/toast.service';
import { QuickActionsRow } from './quick-actions-row';
import { mountHome, words } from './spec-fixtures';

describe('QuickActionsRow', () => {
  afterEach(clearBody);

  it('offers the four actions, each with its long and short wording', () => {
    const { element } = mountHome(QuickActionsRow);
    const actions = [...element.querySelectorAll('.qt-quick-actions > .qt-button')];
    expect(actions.map((action) => [action.tagName, action.getAttribute('href'), words(action)])).toEqual([
      ['A', '/salon/new', 'Start a ChatChat'],
      ['A', '/salon/new?autonomous=1', 'Start Autonomous RoomAuto Room'],
      ['BUTTON', null, 'New ProjectProject'],
      ['A', '/generate-image', 'Generate ImageImage'],
    ]);
    expect(actions[0]?.classList.contains('qt-button-primary')).toBe(true);
    expect(actions[1]?.getAttribute('title')).toBe(
      'Create a character-to-character room that runs on a schedule or on demand',
    );
    // Picking up the last conversation is the resume card's work.
    expect(words(element)).not.toMatch(/continue/i);
  });

  it('says the New Project dialog is not ported while lane L17 has not brought it', () => {
    const { element } = mountHome(QuickActionsRow);
    element.querySelector('button')!.click();
    expect(TestBed.inject(ToastService).toasts().map((toast) => toast.message)).toEqual([
      'The New Project dialog has not been ported to the Angular app yet.',
    ]);
  });
});
