import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { clearBody, mount } from '../testing/dom';
import { PassphraseFields } from './passphrase-fields';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PassphraseFields],
  template: `
    <qt-passphrase-fields
      fieldId="vault"
      [(passphrase)]="passphrase"
      [(confirmPassphrase)]="confirm"
      [disabled]="disabled()"
      hint="You will be asked for it at every start."
    />
  `,
})
class Host {
  readonly passphrase = signal('');
  readonly confirm = signal('');
  readonly disabled = signal(false);
}

function type(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('qt-passphrase-fields', () => {
  afterEach(() => clearBody());

  it('shows the optional passphrase with its label, placeholder and hint, and no confirmation yet', () => {
    const { element } = mount(Host);

    const labels = [...element.querySelectorAll('label')];
    expect(labels.map((label) => label.textContent)).toEqual(['Passphrase (optional)']);
    expect(labels[0]?.getAttribute('for')).toBe('vault-f0');
    const input = element.querySelector('input') as HTMLInputElement;
    expect(input.id).toBe('vault-f0');
    expect(input.type).toBe('password');
    expect(input.placeholder).toBe('Leave empty for no passphrase');
    expect(element.querySelector('p')?.textContent).toBe('You will be asked for it at every start.');
    expect(element.querySelectorAll('input')).toHaveLength(1);
  });

  it('asks for the confirmation once a passphrase is typed, and reports both to its host', () => {
    const { fixture, element } = mount(Host);

    type(element.querySelector('input') as HTMLInputElement, 'copper-kettle');
    fixture.detectChanges();
    expect(fixture.componentInstance.passphrase()).toBe('copper-kettle');

    const inputs = [...element.querySelectorAll('input')];
    expect(inputs).toHaveLength(2);
    expect(inputs[1]?.id).toBe('vault-f1');
    expect(inputs[1]?.placeholder).toBe('Confirm your passphrase');
    expect(element.querySelector('label[for="vault-f1"]')?.textContent).toBe('Confirm passphrase');

    type(inputs[1] as HTMLInputElement, 'copper-kettle');
    expect(fixture.componentInstance.confirm()).toBe('copper-kettle');
  });

  it('disables both fields when told to', () => {
    const { fixture, element } = mount(Host);
    fixture.componentInstance.passphrase.set('copper-kettle');
    fixture.componentInstance.disabled.set(true);
    fixture.detectChanges();

    expect([...element.querySelectorAll('input')].map((input) => input.disabled)).toEqual([true, true]);
  });
});
