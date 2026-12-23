import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import { clearBody, mount, pressKey, settle } from '../../testing/dom';
import { AtlasAliasInput } from './alias-input';

// Mirrors the alias half of `__tests__/unit/components/atlas/atlas-entry-editor.test.tsx`.

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AtlasAliasInput],
  template: `
    <qt-atlas-alias-input fieldId="aliases" label="Aliases" name="Convertible" [aliases]="aliases()" [hint]="hint()" (changed)="aliases.set($event)" />
  `,
})
class Host {
  readonly aliases = signal<string[]>([]);
  readonly hint = signal<string | undefined>(undefined);
}

let fixture: ComponentFixture<Host>;
const box = () => document.querySelector<HTMLInputElement>('#aliases')!;
const aliases = () => fixture.componentInstance.aliases();
async function show(...start: string[]) {
  ({ fixture } = mount(Host));
  fixture.componentInstance.aliases.set(start);
  await settle(fixture);
}
async function type(text: string) {
  box().value = text;
  box().dispatchEvent(new Event('input', { bubbles: true }));
  await settle(fixture);
}
async function key(name: string) {
  const event = pressKey(name, box());
  await settle(fixture);
  return event;
}

afterEach(clearBody);

describe('AtlasAliasInput', () => {
  it('adds on Enter and on a comma, never a repeat or the name', async () => {
    await show();
    expect(box().placeholder).toBe('lander, car, dinghy');
    await type('lander');
    expect((await key('Enter')).defaultPrevented).toBe(true);
    expect(aliases()).toEqual(['lander']);
    expect(box().value).toBe('');
    expect(box().placeholder).toBe('');
    await type('car');
    await key(',');
    await type('CAR');
    await key('Enter');
    await type('convertible');
    await key('Enter');
    expect(aliases()).toEqual(['lander', 'car']);
    expect(box().value).toBe('');
    expect(document.querySelector('ul')!.getAttribute('aria-label')).toBe('Aliases: 2');
  });

  it('Backspace takes the last one off only from an empty field', async () => {
    await show('lander', 'car');
    await type('ca');
    await key('Backspace');
    expect(aliases()).toEqual(['lander', 'car']);
    await type('');
    await key('Backspace');
    expect(aliases()).toEqual(['lander']);
  });

  it('each has a remove button', async () => {
    await show('lander', 'car');
    document.querySelector<HTMLElement>('[aria-label="Remove alias lander"]')!.click();
    await settle(fixture);
    expect(aliases()).toEqual(['car']);
  });

  it('leaving the field keeps what was typed', async () => {
    await show();
    await type(' dinghy ');
    box().dispatchEvent(new Event('blur'));
    await settle(fixture);
    expect(aliases()).toEqual(['dinghy']);
  });

  it('a paste with commas adds each word, joined to what was typed', async () => {
    await show();
    await type('the ');
    const paste = (text: string) => {
      const event = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), { clipboardData: { getData: () => text } });
      box().dispatchEvent(event);
      return event;
    };
    expect(paste('plain').defaultPrevented).toBe(false);
    expect(paste('car, dinghy').defaultPrevented).toBe(true);
    await settle(fixture);
    expect(aliases()).toEqual(['the car', 'dinghy']);
  });

  it('is described by its hint: the Atlas’s, or its host’s', async () => {
    await show();
    const hint = () => document.getElementById(box().getAttribute('aria-describedby')!)!.textContent!.replace(/\s+/g, ' ').trim();
    expect(hint()).toBe(
      'Other words it answers to — “lander”, “the car”. Press Enter or a comma after each; Backspace in an empty field takes the last one off. Plurals are yours to add.',
    );
    fixture.componentInstance.hint.set('Names they go by.');
    await settle(fixture);
    expect(hint()).toBe('Names they go by.');
  });
});
