import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { afterEach, describe, expect, it } from 'vitest';

import type { CustomToolParameterSpec, ParameterFormValues } from '@/lib/ui/custom-tools/params-form';

import { clearBody, mount, settle } from '../testing/dom';
import { IMAGES_HIDDEN } from './avatar';
import { CustomToolParamsForm } from './custom-tool-params-form';
import { SeatThumb } from './seat-thumb';
import { ShownValue } from './shown-value';

/** The small pieces a Salon dialog's form is made of: a custom tool's parameters, a reckoned field, a seat's face. */
@Component({
  selector: 'qt-pieces-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CustomToolParamsForm, SeatThumb, ShownValue],
  template: `
    <qt-seat-thumb avatarUrl="/ada.webp" sizeClass="w-6 h-6" />
    <input #field aria-label="Figure" [qtShownValue]="figure()" (input)="figure.set(rounded(field.value))" />
    <qt-custom-tool-params-form
      idPrefix="bench"
      [layout]="layout()"
      [parameters]="parameters"
      [values]="values()"
      (changed)="heard.push($event)"
    />
  `,
})
class PiecesHost {
  readonly figure = signal('3');
  readonly rounded = (text: string) => String(Math.round(Number(text)));
  readonly layout = signal<'inline' | 'stacked'>('inline');
  readonly parameters: Record<string, CustomToolParameterSpec> = {
    bonus: { type: 'integer', default: 0, min: 0, max: 5, description: 'Added to the roll.' } as CustomToolParameterSpec,
    loud: { type: 'boolean', default: false } as CustomToolParameterSpec,
    colour: { type: 'string', default: 'red' } as CustomToolParameterSpec,
  };
  readonly values = signal<ParameterFormValues>({ bonus: '0', loud: false, colour: 'red' });
  readonly heard: unknown[] = [];
}

afterEach(clearBody);

const input = (element: HTMLElement, selector: string) => element.querySelector<HTMLInputElement>(selector)!;
const type = (field: HTMLInputElement, text: string) => {
  field.value = text;
  field.dispatchEvent(new Event('input'));
};

describe('a seat’s thumbnail', () => {
  it('is its picture, or a disc of the same size while pictures are hidden', () => {
    const { element } = mount(PiecesHost);
    expect(element.querySelector('img')?.getAttribute('src')).toBe('/ada.webp');
    clearBody();
    const hidden = mount(PiecesHost, [{ provide: IMAGES_HIDDEN, useValue: signal(true) }]).element;
    expect(hidden.querySelector('img')).toBeNull();
    expect([...hidden.querySelector('.qt-bg-secondary')!.classList]).toEqual(expect.arrayContaining(['w-6', 'h-6']));
  });
});

describe('a field that shows a reckoned value', () => {
  it('leaves what is typed alone until it is left, and follows the value otherwise', async () => {
    const { fixture, element } = mount(PiecesHost);
    const field = input(element, '[aria-label="Figure"]');
    await settle(fixture);
    expect(field.value).toBe('3');
    field.focus();
    for (const text of ['4.', '4.7']) {
      type(field, text);
      await settle(fixture);
      expect(field.value).toBe(text);
    }
    field.blur();
    expect(field.value).toBe('5');
    fixture.componentInstance.figure.set('9');
    await settle(fixture);
    expect(field.value).toBe('9');
  });
});

describe('a custom tool’s parameters', () => {
  it('are told of as they are typed, in either layout', async () => {
    const { fixture, element } = mount(PiecesHost);
    expect(input(element, '#bench-bonus').className).toContain('w-20');
    expect(element.textContent).not.toContain('Added to the roll.');
    type(input(element, '#bench-bonus'), '2');
    input(element, '#bench-loud').click();

    fixture.componentInstance.layout.set('stacked');
    await settle(fixture);
    expect(element.textContent).toContain('integer · 0–5');
    expect(element.textContent).toContain('Added to the roll.');
    expect(element.querySelector('#bench-colour')?.tagName).toBe('TEXTAREA');
    type(input(element, '#bench-colour'), 'blue');
    expect(fixture.componentInstance.heard).toEqual([
      { name: 'bonus', value: '2' },
      { name: 'loud', value: true },
      { name: 'colour', value: 'blue' },
    ]);
  });
});
