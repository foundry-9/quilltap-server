import { TestBed } from '@angular/core/testing';

import { clearBody } from '../../testing/dom';
import { NewProjectDialog } from '../prospero/new-project-dialog';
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

  it('opens the Create Project dialog', async () => {
    const { element } = mountHome(QuickActionsRow);
    element.querySelector('button')!.click();
    await vi.waitFor(() => expect(words(document.querySelector('[role="dialog"] h2')!)).toBe('Create Project'));
    expect(TestBed.inject(NewProjectDialog).isOpen()).toBe(true);
  });
});
