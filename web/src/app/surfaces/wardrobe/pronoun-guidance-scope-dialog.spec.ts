import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { clearBody, mount, nextFrame, pressKey, settle } from '../../testing/dom';
import { PronounGuidanceScopeDialog } from './pronoun-guidance-scope-dialog';
import { RAMBLER, button } from './wardrobe-fixtures';
import type { PronounGuidancePrompt } from './wardrobe-item-actions';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PronounGuidanceScopeDialog],
  template: `<qt-pronoun-guidance-scope-dialog [prompt]="prompt()" (answered)="answers.push($event)" />`,
})
class Host {
  readonly prompt = signal<PronounGuidancePrompt>({
    item: RAMBLER,
    change: { op: 'add', subject: 'she' },
    changing: 2,
    elsewhere: 1,
    hidesItem: false,
    hidesPieces: true,
  });
  readonly answers: (string | null)[] = [];
}

afterEach(() => clearBody());

describe('"And the pieces?"', () => {
  it('says what else would happen, and tells its three answers apart', async () => {
    const { fixture } = mount(Host);
    await settle(fixture);
    await nextFrame();
    const words = document.querySelector('[role="dialog"]')!.textContent!;
    expect(words).toContain('Country Rambler');
    expect(words).toContain('1 of its pieces hangs in another wardrobe and will be left precisely as it is.');
    expect(words).toContain(
      "Be advised that some of these will retire from the present list, which is keeping to this character's pronouns.",
    );
    expect(document.activeElement).toBe(button('The outfit and its pieces'));
    button('The outfit and its pieces').click();
    button('Only the outfit').click();
    button('Cancel').click();
    pressKey('Escape');
    expect(fixture.componentInstance.answers).toEqual(['apply', 'none', null, null]);
  });
});
