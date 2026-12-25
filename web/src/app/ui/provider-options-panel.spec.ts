import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ProviderOptionField, ProviderOptionsSchema } from '@quilltap/plugin-sdk';

import { clearBody, mount, settle } from '../testing/dom';
import { ProviderOptionsPanel, type ProviderOptionChange } from './provider-options-panel';


@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ProviderOptionsPanel],
  template: `<qt-provider-options-panel
    [schema]="schema()"
    [parameters]="parameters()"
    [fetchedModels]="models()"
    [modelName]="modelName()"
    (parameterSet)="set($event)"
  />`,
})
class Host {
  readonly schema = signal<ProviderOptionsSchema | null>(null);
  readonly parameters = signal<Record<string, unknown>>({});
  readonly models = signal<string[]>([]);
  readonly modelName = signal<string | undefined>('model-a');
  readonly changes: ProviderOptionChange[] = [];
  protected set(change: ProviderOptionChange): void {
    this.changes.push(change);
    this.parameters.update((parameters) => ({ ...parameters, [change.key]: change.value }));
  }
}

async function show(fields: ProviderOptionField[], change: (host: Host) => void = () => {}) {
  const { fixture, element } = mount(Host);
  const host = fixture.componentInstance;
  host.schema.set({ groups: [{ title: 'Options', helpText: 'What each does.', fields }] });
  change(host);
  await settle(fixture);
  return { fixture, element, host };
}

const control = <T extends HTMLElement>(element: HTMLElement, key: string) => element.querySelector<T>(`[id$="-pof-${key}"]`)!;

async function type(box: HTMLInputElement, text: string) {
  box.value = text;
  box.dispatchEvent(new Event('input'));
}

afterEach(clearBody);

const NUMBER: ProviderOptionField = { key: 'steps', label: 'Steps', type: 'number', default: 30 };

/** A dialog's panel over a tab's, with the same options. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ProviderOptionsPanel],
  template: `
    <qt-provider-options-panel [schema]="schema" [parameters]="{}" />
    <qt-provider-options-panel [schema]="schema" [parameters]="{}" />
  `,
})
class TwoPanels {
  protected readonly schema: ProviderOptionsSchema = { groups: [{ title: 'Options', fields: [{ key: 'note', label: 'Note', type: 'string' }, NUMBER] }] };
}

describe('ProviderOptionsPanel', () => {
  it('draws nothing without a schema', () => {
    const { element } = mount(Host);
    expect(element.querySelector('.qt-settings-shell')).toBeNull();
  });

  it('draws a group with its title, its fields named by their labels, and its help', async () => {
    const { element } = await show([
      { key: 'fancy', label: 'Fancy', type: 'boolean', helpText: 'More of it.' },
      { key: 'note', label: 'Note', type: 'string' },
    ]);
    expect(element.querySelector('h4')?.textContent).toBe('Options');
    expect(element.textContent).toContain('What each does.');
    expect(element.textContent).toContain('More of it.');
    expect([...element.querySelectorAll('label')].map((label) => [label.control, label.textContent])).toEqual([
      [control(element, 'fancy'), 'Fancy'],
      [control(element, 'note'), 'Note'],
    ]);
  });

  it('reports a ticked box, a chosen value and typed text', async () => {
    const { element, host, fixture } = await show([
      { key: 'fancy', label: 'Fancy', type: 'boolean' },
      { key: 'tone', label: 'Tone', type: 'enum', default: 'warm', enumValues: [{ value: 'warm', label: 'Warm' }, { value: 'cool', label: 'Cool' }] },
      { key: 'note', label: 'Note', type: 'string' },
    ]);
    // The default is shown as the value.
    expect(control<HTMLSelectElement>(element, 'tone').value).toBe('warm');
    control(element, 'fancy').click();
    const tone = control<HTMLSelectElement>(element, 'tone');
    tone.value = 'cool';
    tone.dispatchEvent(new Event('change'));
    await type(control<HTMLInputElement>(element, 'note'), 'hello');
    await settle(fixture);
    expect(host.changes).toEqual([
      { key: 'fancy', value: true },
      { key: 'tone', value: 'cool' },
      { key: 'note', value: 'hello' },
    ]);
    expect(control<HTMLSelectElement>(element, 'tone').value).toBe('cool');
  });

  it('leaves out a field the model does not take, or whose sibling says no', async () => {
    const { element, host, fixture } = await show([
      { key: 'other', label: 'Other', type: 'string', appliesToModels: ['model-b'] },
      { key: 'depth', label: 'Depth', type: 'string', showIf: { field: 'fancy', equals: true } },
    ]);
    expect(element.querySelectorAll('input')).toHaveLength(0);
    host.modelName.set('model-b');
    host.parameters.set({ fancy: true });
    await settle(fixture);
    expect([...element.querySelectorAll('input')].map((input) => input.id.replace(/^.*-pof-/, ''))).toEqual(['other', 'depth']);
  });

  it('names its own controls when another panel has the same options', async () => {
    const { fixture, element } = mount(TwoPanels);
    await settle(fixture);
    const panels = [...element.querySelectorAll<HTMLElement>('qt-provider-options-panel')];
    expect(panels).toHaveLength(2);
    for (const panel of panels) {
      expect([...panel.querySelectorAll('label')].map((label) => label.control)).toEqual([control(panel, 'note'), control(panel, 'steps')]);
    }
  });

  describe('a number (bug 72)', () => {
    it('shows its default as a placeholder, not a value', async () => {
      const { element } = await show([NUMBER]);
      expect(control<HTMLInputElement>(element, 'steps').value).toBe('');
      expect(control<HTMLInputElement>(element, 'steps').placeholder).toBe('30');
    });

    it('has no placeholder without a default', async () => {
      const { element } = await show([{ ...NUMBER, default: undefined }]);
      expect(control<HTMLInputElement>(element, 'steps').hasAttribute('placeholder')).toBe(false);
    });

    it('reports a number, and unset when emptied', async () => {
      const { element, host, fixture } = await show([NUMBER], (h) => h.parameters.set({ steps: 12 }));
      const box = control<HTMLInputElement>(element, 'steps');
      expect(box.value).toBe('12');
      await type(box, '1');
      await settle(fixture);
      await type(box, '');
      await settle(fixture);
      expect(host.changes).toEqual([{ key: 'steps', value: 1 }, { key: 'steps', value: undefined }]);
      expect(box.value).toBe('');
    });

    it('keeps what is typed, and takes a value changed from outside', async () => {
      const { element, host, fixture } = await show([NUMBER]);
      const box = control<HTMLInputElement>(element, 'steps');
      await type(box, '1.50');
      await settle(fixture);
      expect(host.changes).toEqual([{ key: 'steps', value: 1.5 }]);
      expect(box.value).toBe('1.50');
      host.parameters.set({ steps: 40 });
      await settle(fixture);
      expect(box.value).toBe('40');
      host.parameters.set({});
      await settle(fixture);
      expect(box.value).toBe('');
    });
  });

  describe('a multi-enum', () => {
    const MANY: ProviderOptionField = {
      key: 'spare',
      label: 'Spare models',
      type: 'multi-enum',
      multiEnumSource: 'fetchedModels',
      max: 2,
    };
    const boxes = (element: HTMLElement) => [...element.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];

    it('lists the fetched models but the bound one, up to its limit', async () => {
      const { element, host, fixture } = await show([MANY], (h) => {
        h.models.set(['model-a', 'model-b', 'model-c', 'model-d']);
        h.parameters.set({ spare: ['model-b'] });
      });
      expect([...element.querySelectorAll('.truncate')].map((name) => name.textContent)).toEqual(['model-b', 'model-c', 'model-d']);
      boxes(element)[1].click();
      await settle(fixture);
      expect(host.changes.at(-1)).toEqual({ key: 'spare', value: ['model-b', 'model-c'] });
      expect(boxes(element).map((box) => box.disabled)).toEqual([false, false, true]);
      boxes(element)[0].click();
      await settle(fixture);
      expect(host.changes.at(-1)).toEqual({ key: 'spare', value: ['model-c'] });
      expect(boxes(element).map((box) => box.disabled)).toEqual([false, false, false]);
    });

    it('is left out when there is nothing to choose', async () => {
      const { element } = await show([MANY]);
      expect(element.textContent).not.toContain('Spare models');
    });
  });
});
