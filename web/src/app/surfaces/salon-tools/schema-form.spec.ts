import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';
import { afterEach, describe, expect, it } from 'vitest';

import type { ToolFormChoices } from '@/lib/tools/operator-form/types';
import { isObjectValid, type ObjectSchema } from '@/lib/ui/salon/run-tool-schema';

import { clearBody, mount, pressKey, settle } from '../../testing/dom';
import { SchemaForm } from './schema-form';
import { choose, control, fill, labelled, press, words } from './testing';

@Component({
  selector: 'qt-schema-form-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SchemaForm],
  template: `<qt-schema-form [schema]="schema()" [values]="values()" [choices]="choices()" [pending]="pending()" [labels]="labels()" (changed)="values.set($event)" />`,
})
class Host {
  readonly schema = signal<ObjectSchema>({ properties: {} });
  readonly values = signal<Record<string, unknown>>({});
  readonly choices = signal<ToolFormChoices>({});
  readonly pending = signal<ReadonlySet<string>>(new Set());
  readonly labels = signal<Record<string, string>>({});
  readonly valid = computed(() => isObjectValid(this.schema(), this.values()));
}

async function draw(schema: ObjectSchema, choices: ToolFormChoices = {}, labels: Record<string, string> = {}) {
  const { fixture, element } = mount(Host);
  const host = fixture.componentInstance;
  host.schema.set(schema);
  host.choices.set(choices);
  host.labels.set(labels);
  const settled = () => settle(fixture);
  await settled();
  return { host, element, settled };
}

const listOf = (labels: string[], more = {}) => ({ options: labels.map((label, at) => ({ value: `v${at}`, label })), allowCustom: false, ...more });

afterEach(clearBody);

describe('a tool’s parameters', () => {
  it('are named, the required ones first, with the parameter’s own name beside a plainer one', async () => {
    const { element } = await draw({ properties: { note: { type: 'string' }, ref: { type: 'string', description: 'Which one.' } }, required: ['ref'] }, {}, { ref: 'Object' });
    const fields = [...element.querySelectorAll('[data-field]')];
    expect(fields.map((field) => field.getAttribute('data-field'))).toEqual(['ref', 'note']);
    expect(words(fields[0])).toBe('Object * (required) ref Which one.');
    expect(element.querySelector('label')!.getAttribute('for')).toBe(control('ref').id);
  });

  it('a required yes or no starts as no; an optional one can be left unsaid', async () => {
    const { host, settled } = await draw({ properties: { loud: { type: 'boolean' }, equipped: { type: 'boolean' } }, required: ['loud'] });
    expect(host.values()).toEqual({ loud: false });
    choose(control('equipped'), 'false');
    await settled();
    expect(host.values()).toEqual({ loud: false, equipped: false });
    choose(control('equipped'), '');
    expect(host.values()).toEqual({ loud: false });
  });

  it('a number keeps what is being typed', async () => {
    const { host, settled } = await draw({ properties: { size: { type: 'number', maximum: 9 } }, required: ['size'] });
    const field = control('size');
    field.focus();
    fill(field, '1.0');
    await settled();
    expect(field.value).toBe('1.0');
    fill(field, '1.05');
    expect(host.values()).toEqual({ size: 1.05 });
    fill(field, '10');
    expect(host.valid()).toBe(false);
  });

  it('JSON is not valid until it parses', async () => {
    const { host, settled } = await draw({ properties: { data: { type: 'object' } } });
    const field = control('data');
    field.focus();
    fill(field, '{"a": ');
    await settled();
    expect([field.value, host.valid()]).toEqual(['{"a": ', false]);
    fill(field, '{"a": 1}');
    expect([host.values(), host.valid()]).toEqual([{ data: { a: 1 } }, true]);
  });

  it('a list of words is chips: Enter or a comma adds, a cross or Backspace takes away', async () => {
    const { host, settled } = await draw({ properties: { tags: { type: 'array', items: { type: 'string' }, maxItems: 2 } } });
    const box = control('tags');
    box.focus();
    fill(box, 'tea');
    pressKey('Enter', box);
    await settled();
    expect(box.value).toBe('');
    fill(box, 'toast');
    pressKey(',', box);
    await settled();
    expect(host.values()).toEqual({ tags: ['tea', 'toast'] });
    expect(box.disabled).toBe(true);
    press('Remove tea');
    await settled();
    pressKey('Backspace', box);
    expect(host.values()).toEqual({});
  });

  it('a list of objects is rows, each field with its own list', async () => {
    const { host, settled } = await draw(
      { properties: { operations: { type: 'array', minItems: 1, items: { type: 'object', properties: { item_id: { type: 'string' }, mode: { type: 'string', enum: ['wear', 'replace'] } }, required: ['item_id'] } } }, required: ['operations'] },
      { 'operations[].item_id': listOf(['A felt hat', 'A coat']) },
    );
    expect(host.values()).toEqual({ operations: [{}] });
    choose(control('item_id'), '1');
    await settled();
    choose(control('mode'), 'replace');
    await settled();
    expect(host.values()).toEqual({ operations: [{ item_id: 'v1', mode: 'replace' }] });
    expect(host.valid()).toBe(true);
    press('+ Add another');
    await settled();
    press('Remove Operations 1');
    await settled();
    expect(host.values()).toEqual({ operations: [{}] });
  });

  it('a field of several shapes asks which, then for the value', async () => {
    const { host, settled } = await draw({ properties: { type: { anyOf: [{ type: 'integer', minimum: 2 }, { type: 'string', enum: ['flip_coin', 'spin_the_bottle'] }] } }, required: ['type'] });
    fill(control('type', 'input[type="number"]'), '20');
    expect(host.values()).toEqual({ type: 20 });
    labelled('flip_coin / spin_the_bottle').click();
    await settled();
    expect(host.values()).toEqual({});
    choose(control('type', 'select'), 'flip_coin');
    expect(host.values()).toEqual({ type: 'flip_coin' });
  });

  it('many optional ones are tucked away behind a required one', async () => {
    const optional = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((key) => [key, { type: 'string' }]));
    const { host, element, settled } = await draw({ properties: { must: { type: 'string' }, ...optional }, required: ['must'] });
    host.values.set({ a: 'x' });
    await settled();
    expect(words(element.querySelector('summary')!)).toBe('Optional (5) — 1 set');
  });
});

describe('a list the house offers', () => {
  it('is awaited, not posed as a text box', async () => {
    const { host, element, settled } = await draw({ properties: { ref: { type: 'string' } } });
    host.pending.set(new Set(['ref']));
    await settled();
    expect(words(element.querySelector('[role="status"]')!)).toBe('Gathering the choices…');
    expect(element.querySelector('input')).toBeNull();
  });

  it('sends the value, a number where the field wants one, and fills what the choice carries', async () => {
    const { host } = await draw(
      { properties: { letter: { type: 'integer' }, text: { type: 'string' } }, required: ['letter'] },
      { letter: { options: [{ value: 7, label: 'From Inez', fill: { text: 'Dear Percival' } }], allowCustom: false } },
    );
    choose(control('letter'), '0');
    expect(host.values()).toEqual({ letter: 7, text: 'Dear Percival' });
  });

  it('that is long is filtered; what was typed can be used where the field allows it', async () => {
    const many = listOf(['Hat', 'Coat', 'Scarf', 'Boots', 'Gloves', 'Cane', 'Monocle', 'Spats'], { allowCustom: true });
    const { host, element, settled } = await draw({ properties: { ref: { type: 'string' } } }, { ref: many });
    const box = control('ref', 'input[type="search"]');
    fill(box, 'mono');
    await settled();
    expect(element.querySelectorAll('[role="radiogroup"] img, [role="radiogroup"] .break-words.block')).toHaveLength(1);
    pressKey('Enter', box);
    await settled();
    expect(host.values()).toEqual({ ref: 'v6' });
    fill(box, 'Umbrella');
    await settled();
    labelled('Use “Umbrella”').click();
    await settled();
    expect(host.values()).toEqual({ ref: 'Umbrella' });
    expect(words(element)).toContain('Umbrella (typed)');
    labelled('— none —').click();
    expect(host.values()).toEqual({});
  });

  it('of which several may be taken stops at the most', async () => {
    const { host, element, settled } = await draw({ properties: { refs: { type: 'array', items: { type: 'string' }, maxItems: 1 } } }, { refs: listOf(['Hat', 'Coat']) });
    labelled('Hat').click();
    await settled();
    expect(host.values()).toEqual({ refs: ['v0'] });
    expect(labelled('Coat').disabled).toBe(true);
    expect(words(element)).toContain('1 chosen (at most 1)');
  });

  it('that is empty says why', async () => {
    const { element } = await draw({ properties: { ref: { type: 'string' } } }, { ref: { options: [], allowCustom: false, emptyNote: 'The postbox is empty.' } });
    expect(words(element)).toContain('The postbox is empty.');
  });

  it('that was read only in part says so beside what it offers', async () => {
    const unreadNote = 'Not all the objects could be read — type the one you want.';
    const choices = { ref: listOf(['Hat'], { allowCustom: true, unreadNote }) };
    const { host, element, settled } = await draw({ properties: { ref: { type: 'string' } } }, choices);
    expect(words(element)).toContain('Hat');
    expect(words(element)).toContain(unreadNote);
    // Of an empty list it is said once, in place of the choices.
    host.choices.set({ ref: { options: [], allowCustom: true, emptyNote: unreadNote, unreadNote } });
    await settled();
    expect(words(element).split(unreadNote)).toHaveLength(2);
  });
});
