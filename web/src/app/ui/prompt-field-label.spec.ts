import { ChangeDetectionStrategy, Component } from '@angular/core';

import { PROMPT_FIELD_HINTS } from '@/lib/ui/prompt-fields/field-hints';

import { clearBody, mount } from '../testing/dom';
import { PromptFieldLabel } from './prompt-field-label';

const HINT = PROMPT_FIELD_HINTS.wardrobeInstructions;

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PromptFieldLabel],
  template: `
    <qt-prompt-field-label [hint]="hint" optional fieldId="a"><button type="button">Tools</button></qt-prompt-field-label>
    <qt-prompt-field-label [hint]="hint" label="Mine" helper="Said so" required note />
  `,
})
class Host {
  protected readonly hint = HINT;
}

afterEach(() => clearBody());

describe('PromptFieldLabel', () => {
  it('labels its field from the hint, with room for controls', () => {
    const [first] = mount(Host).element.querySelectorAll('qt-prompt-field-label');
    const label = first.querySelector('label')!;
    expect(label.htmlFor).toBe('a');
    expect(label.textContent).toBe(`${HINT.label} (Optional)`);
    expect(first.textContent).toContain(HINT.helper);
    expect(label.parentElement!.querySelector('button')!.textContent).toBe('Tools');
  });

  it('gives way to what it is told, and is a paragraph over a group of fields (#650)', () => {
    const [, second] = mount(Host).element.querySelectorAll('qt-prompt-field-label');
    expect(second.querySelector('label')).toBeNull();
    expect(second.querySelector('.qt-label')!.textContent).toBe('Mine *');
    expect(second.textContent).toContain('Said so');
    if (HINT.example) expect(second.querySelector('em')!.textContent).toBe(HINT.example);
  });
});
