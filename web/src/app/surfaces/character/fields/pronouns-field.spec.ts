import { ChangeDetectionStrategy, Component, input, signal } from '@angular/core';

import type { Pronouns } from '@/lib/ui/character/prose-fields';

import { clearBody, mount, settle } from '../../../testing/dom';
import { field, type } from '../../aurora/spec-harness';
import type { ValueBinding } from '../field-bindings';
import { choose } from '../spec-harness';
import { PronounsField } from './pronouns-field';

const HERS: Pronouns = { subject: 'she', object: 'her', possessive: 'her' };

async function show(opening: Pronouns | null) {
  const value = signal(opening);
  const commit = vi.fn();
  const change = vi.fn((next: Pronouns | null) => value.set(next));
  const { fixture, element } = mount(PronounsFieldHost);
  fixture.componentRef.setInput('pronouns', { value, change, commit });
  await settle(fixture);
  return { value, commit, change, element, fixture, select: () => element.querySelector('select')! };
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PronounsField],
  template: `@if (pronouns(); as binding) {<qt-pronouns-field fieldId="p" [pronouns]="binding" description="How they are spoken of." />}`,
})
class PronounsFieldHost {
  readonly pronouns = input<ValueBinding<Pronouns | null>>();
}

describe('qt-pronouns-field', () => {
  afterEach(clearBody);

  it('opens the custom fields over a preset, seeded from its parts', async () => {
    const { fixture, select, commit, value } = await show(HERS);
    choose(select(), 'Custom');
    await settle(fixture);
    expect(select().value).toBe('Custom');
    expect(['Subject', 'Object', 'Possessive'].map((label) => field<HTMLInputElement>(label).value)).toEqual(['she', 'her', 'her']);
    expect(commit).not.toHaveBeenCalled();
    type(field('Subject'), 'ze');
    expect(value()).toEqual({ ...HERS, subject: 'ze' });
    field('Subject').dispatchEvent(new FocusEvent('blur'));
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it('commits a preset at once and closes the custom fields', async () => {
    const { fixture, select, commit, value, element } = await show({ subject: 'ze', object: 'zir', possessive: 'zir' });
    expect(select().value).toBe('Custom');
    choose(select(), [...select().options].find((one) => /^she/i.test(one.value))!.value);
    await settle(fixture);
    expect(value()).toEqual(HERS);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(element.querySelectorAll('input')).toHaveLength(0);
  });

  it('opens empty custom fields from Not set', async () => {
    const { fixture, select, value } = await show(null);
    choose(select(), 'Custom');
    await settle(fixture);
    expect(value()).toEqual({ subject: '', object: '', possessive: '' });
    expect(field<HTMLInputElement>('Subject').placeholder).toBe('e.g., they');
  });
});
