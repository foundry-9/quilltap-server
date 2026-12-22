import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { clearBody, mount, nextFrame, pressKey, pressMouse, settle } from '../testing/dom';
import { Modal } from './modal';
import { ModelSelector, type ModelInfo } from './model-selector';

const MANY = Array.from({ length: 11 }, (_, i) => `model-${String.fromCharCode(107 - i)}`);
const FEW = ['zephyr-2', 'aster-1', 'marlow-9'];

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModelSelector],
  template: `
    <button type="button" data-testid="elsewhere">Elsewhere</button>
    <qt-model-selector
      [models]="models()"
      [modelsWithInfo]="info()"
      [value]="value()"
      [id]="id()"
      [label]="label()"
      [disabled]="disabled()"
      [required]="required()"
      [showFetchedCount]="showFetchedCount()"
      (changed)="pick($event)"
    />
  `,
})
class Host {
  readonly models = signal<string[]>(MANY);
  readonly info = signal<ModelInfo[] | undefined>(undefined);
  readonly value = signal('');
  readonly id = signal<string | undefined>(undefined);
  readonly label = signal<string | undefined>(undefined);
  readonly disabled = signal(false);
  readonly required = signal(false);
  readonly showFetchedCount = signal(false);
  /** A host that refuses a choice leaves `value` as it was. */
  readonly accept = signal(true);
  readonly picks = signal<string[]>([]);

  pick(model: string): void {
    this.picks.update((all) => [...all, model]);
    if (this.accept()) this.value.set(model);
  }
}

/** The selector inside a dialog, as the profile form has it (#257). */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModelSelector],
  template: `
    <qt-modal title="Edit Connection Profile" [dirty]="false" (closed)="closes.set(closes() + 1)">
      <label for="m">Model</label>
      <qt-model-selector id="m" [models]="models" [value]="value()" placeholder="Select or search a model" (changed)="value.set($event)" />
    </qt-modal>
  `,
})
class InDialog {
  readonly models = MANY;
  readonly value = signal('');
  readonly closes = signal(0);
}

const searchBox = () => document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
const options = () => [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
const optionNames = () => options().map((option) => option.querySelector('span > span')!.textContent);

function focusSearch(): HTMLInputElement {
  const box = searchBox();
  box.focus();
  return box;
}

function type(box: HTMLInputElement, text: string): void {
  box.value = text;
  box.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('ModelSelector', () => {
  afterEach(() => clearBody());

  describe('ten models or fewer: a plain select', () => {
    it('lists the placeholder and then the models by name', async () => {
      const { fixture, element } = mount(Host);
      fixture.componentInstance.models.set(FEW);
      await settle(fixture);

      const select = element.querySelector('select')!;
      expect(select.classList.contains('qt-select')).toBe(true);
      expect([...select.options].map((option) => option.textContent)).toEqual([
        'Select or search a model',
        'aster-1',
        'marlow-9',
        'zephyr-2',
      ]);
      expect(select.value).toBe('');
      expect(element.querySelector('[role="combobox"]')).toBeNull();
    });

    it('reports a choice and shows the value it is handed back', async () => {
      const { fixture, element } = mount(Host);
      fixture.componentInstance.models.set(FEW);
      await settle(fixture);
      const select = element.querySelector('select')!;

      select.value = 'marlow-9';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await settle(fixture);

      expect(fixture.componentInstance.picks()).toEqual(['marlow-9']);
      expect(select.value).toBe('marlow-9');
    });

    it('keeps showing the caller’s value when the caller does not take the choice', async () => {
      const { fixture, element } = mount(Host);
      fixture.componentInstance.models.set(FEW);
      fixture.componentInstance.value.set('aster-1');
      fixture.componentInstance.accept.set(false);
      await settle(fixture);
      const select = element.querySelector('select')!;
      expect(select.value).toBe('aster-1');

      select.value = 'zephyr-2';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await settle(fixture);

      expect(fixture.componentInstance.picks()).toEqual(['zephyr-2']);
      expect(select.value).toBe('aster-1');
    });

    it('marks an experimental or deprecated model in its option text', async () => {
      const { fixture, element } = mount(Host);
      fixture.componentInstance.models.set(FEW);
      fixture.componentInstance.info.set([
        { id: 'aster-1', experimental: true, deprecated: true },
        { id: 'marlow-9', deprecated: true },
      ]);
      await settle(fixture);

      expect([...element.querySelector('select')!.options].map((option) => option.textContent)).toEqual([
        'Select or search a model',
        'aster-1 (experimental)',
        'marlow-9 (deprecated)',
        'zephyr-2',
      ]);
    });

    it('is named by the placeholder, by a label, or by the caller’s <label for>', async () => {
      const { fixture, element } = mount(Host);
      fixture.componentInstance.models.set(FEW);
      await settle(fixture);
      const select = element.querySelector('select')!;
      expect(select.getAttribute('aria-label')).toBe('Select or search a model');
      expect(select.hasAttribute('id')).toBe(false);

      fixture.componentInstance.label.set('Cheap model');
      await settle(fixture);
      expect(select.getAttribute('aria-label')).toBe('Cheap model');

      fixture.componentInstance.id.set('profile-model');
      await settle(fixture);
      expect(select.id).toBe('profile-model');
      expect(select.hasAttribute('aria-label')).toBe(false);
    });

    it('passes disabled and required to the select', async () => {
      const { fixture, element } = mount(Host);
      fixture.componentInstance.models.set(FEW);
      fixture.componentInstance.disabled.set(true);
      fixture.componentInstance.required.set(true);
      await settle(fixture);
      const select = element.querySelector('select')!;
      expect(select.disabled).toBe(true);
      expect(select.required).toBe(true);
    });

    it('lists the chosen model’s warnings under the select', async () => {
      const { fixture, element } = mount(Host);
      fixture.componentInstance.models.set(FEW);
      fixture.componentInstance.info.set([
        {
          id: 'aster-1',
          warnings: [
            { level: 'error', message: 'Withdrawn by the provider.' },
            { level: 'warning', message: 'Slow to answer.' },
            { level: 'info', message: 'Reasons by default.' },
          ],
        },
      ]);
      await settle(fixture);
      expect(element.querySelector('.qt-alert-error')).toBeNull();

      fixture.componentInstance.value.set('aster-1');
      await settle(fixture);

      const list = element.querySelector('.mt-2.space-y-1')!;
      expect([...list.children].map((row) => row.className)).toEqual([
        'qt-alert-error',
        'qt-alert-warning',
        'qt-alert-info',
      ]);
      expect([...list.children].map((row) => row.textContent?.trim())).toEqual([
        '🚫Withdrawn by the provider.',
        '⚠️Slow to answer.',
        'ℹ️Reasons by default.',
      ]);
      expect(list.querySelector('span')!.className).toBe('mr-2');
    });
  });

  describe('more than ten models: a search box over a list', () => {
    it('is a closed combobox that controls its list', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      const box = searchBox();

      expect(box.className).toBe('qt-input pr-8');
      expect(box.type).toBe('text');
      expect(box.getAttribute('aria-expanded')).toBe('false');
      expect(box.getAttribute('aria-autocomplete')).toBe('list');
      expect(box.getAttribute('aria-label')).toBe('Select or search a model');
      expect(box.placeholder).toBe('Select or search a model');
      expect(document.querySelector('[role="listbox"]')).toBeNull();
      expect(document.querySelector('select')).toBeNull();

      const toggle = document.querySelector<HTMLButtonElement>('button[aria-label="Toggle model list"]')!;
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(toggle.querySelector('qt-icon')!.getAttribute('data-icon')).toBe('arrow-down');
      expect(toggle.querySelector('qt-icon')!.classList.contains('rotate-180')).toBe(false);
    });

    it('opens on focus, with the models by name and the chosen one selected', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.value.set('model-c');
      await settle(fixture);
      const box = focusSearch();
      await settle(fixture);

      expect(box.getAttribute('aria-expanded')).toBe('true');
      const list = document.querySelector('[role="listbox"]')!;
      expect(box.getAttribute('aria-controls')).toBe(list.id);
      expect(list.id).not.toBe('');
      expect(list.getAttribute('aria-label')).toBe('Select or search a model');
      expect(optionNames()).toEqual([...MANY].sort());
      expect([...list.children].every((item) => item.getAttribute('role') === 'none')).toBe(true);

      const chosen = options().filter((option) => option.getAttribute('aria-selected') === 'true');
      expect(chosen).toHaveLength(1);
      expect(chosen[0].textContent).toContain('model-c');
      expect(chosen[0].classList.contains('qt-bg-primary')).toBe(true);
      expect(chosen[0].classList.contains('qt-text-on-primary')).toBe(true);
      expect(options()[0].classList.contains('qt-text')).toBe(true);
      expect(options()[0].getAttribute('aria-selected')).toBe('false');
      expect(document.querySelector('qt-icon')!.classList.contains('rotate-180')).toBe(true);
    });

    it('shows the value while closed and the search text while open', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.value.set('model-c');
      await settle(fixture);
      const box = searchBox();
      expect(box.value).toBe('model-c');

      box.focus();
      await settle(fixture);
      expect(box.value).toBe('');
    });

    it('narrows the list as the search is typed, ignoring case', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      const box = focusSearch();
      await settle(fixture);

      type(box, 'MODEL-A');
      await settle(fixture);
      expect(optionNames()).toEqual(['model-a']);
    });

    it('says so when nothing matches', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      const box = focusSearch();
      await settle(fixture);

      type(box, 'gramophone');
      await settle(fixture);
      expect(options()).toHaveLength(0);
      const empty = document.querySelector('.px-3.py-2.qt-text-small')!;
      expect(empty.textContent).toBe('No models match "gramophone"');
    });

    it('reports a clicked option, closes the list and clears the search', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      const box = focusSearch();
      await settle(fixture);
      type(box, 'model-b');
      await settle(fixture);

      options()[0].click();
      await settle(fixture);

      expect(fixture.componentInstance.picks()).toEqual(['model-b']);
      expect(options()).toHaveLength(0);
      expect(box.value).toBe('model-b');
      expect(box.getAttribute('aria-expanded')).toBe('false');
    });

    it('moves into the list on Down, walks it with Up and Down, and returns to the box from the first option', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      const box = focusSearch();
      await settle(fixture);

      const down = pressKey('ArrowDown', box);
      expect(down.defaultPrevented).toBe(true);
      await nextFrame();
      await settle(fixture);
      expect(document.activeElement).toBe(options()[0]);

      expect(pressKey('ArrowDown').defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(options()[1]);
      pressKey('ArrowUp');
      expect(document.activeElement).toBe(options()[0]);
      pressKey('ArrowUp');
      expect(document.activeElement).toBe(box);
    });

    it('stays on the last option when Down has nowhere to go', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      focusSearch();
      await settle(fixture);
      const last = options().at(-1)!;
      last.focus();

      pressKey('ArrowDown', last);
      expect(document.activeElement).toBe(last);
    });

    it('opens the list on Down from a closed box', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      const box = focusSearch();
      await settle(fixture);
      pressKey('Escape', box);
      await settle(fixture);
      expect(options()).toHaveLength(0);

      pressKey('ArrowDown', box);
      await settle(fixture);
      await nextFrame();
      expect(options().length).toBeGreaterThan(0);
      expect(document.activeElement).toBe(options()[0]);
    });

    it('takes Escape from an option for itself, clears the search and hands focus back to the box', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      const box = focusSearch();
      await settle(fixture);
      type(box, 'model-a');
      await settle(fixture);
      expect(options()).toHaveLength(1);
      options()[0].focus();

      const escape = pressKey('Escape');
      await settle(fixture);

      expect(escape.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(box);
      expect(box.value).toBe('');
      expect(fixture.componentInstance.picks()).toEqual([]);
      // As in React, the box opens its list whenever it takes focus, so the
      // list is showing again (unfiltered); Escape in the box then closes it.
      expect(options()).toHaveLength(11);
      pressKey('Escape', box);
      await settle(fixture);
      expect(options()).toHaveLength(0);
    });

    it('closes on a press outside, and not on one inside', async () => {
      const { fixture, element } = mount(Host);
      await settle(fixture);
      focusSearch();
      await settle(fixture);

      pressMouse(options()[0]);
      await settle(fixture);
      expect(options().length).toBeGreaterThan(0);

      pressMouse(element.querySelector('[data-testid="elsewhere"]')!);
      await settle(fixture);
      expect(options()).toHaveLength(0);
    });

    it('opens and closes with the toggle button, and focuses the box on opening', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      const toggle = document.querySelector<HTMLButtonElement>('button[aria-label="Toggle model list"]')!;

      toggle.click();
      await settle(fixture);
      expect(options().length).toBeGreaterThan(0);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(document.activeElement).toBe(searchBox());

      toggle.click();
      await settle(fixture);
      expect(options()).toHaveLength(0);
    });

    it('badges experimental, deprecated and warned models in the list', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.info.set([
        { id: 'model-a', experimental: true },
        { id: 'model-b', deprecated: true, warnings: [{ level: 'warning', message: 'Slow to answer.' }] },
        { id: 'model-c', warnings: [{ level: 'info', message: 'Reasons by default.' }] },
      ]);
      await settle(fixture);
      focusSearch();
      await settle(fixture);
      const [a, b, c, d] = options();

      const badge = a.querySelector('.ml-2.inline-flex.gap-1')!;
      expect(badge.children).toHaveLength(1);
      expect(badge.children[0].className).toBe('text-xs px-1.5 py-0.5 rounded qt-bg-primary/10 qt-text-brand');
      expect(badge.children[0].textContent).toBe('experimental');

      const second = b.querySelector('.ml-2.inline-flex.gap-1')!;
      expect([...second.children].map((child) => child.textContent)).toEqual(['deprecated', '⚠️']);
      expect(second.children[0].className).toBe('text-xs px-1.5 py-0.5 rounded qt-bg-destructive/10 qt-text-destructive');

      // An info-level warning earns no mark; a model with no info has no badge row at all.
      expect(c.querySelector('.ml-2.inline-flex.gap-1')!.children).toHaveLength(0);
      expect(d.querySelector('.ml-2.inline-flex.gap-1')).toBeNull();
    });

    it('says how many models were fetched when asked to', async () => {
      const { fixture, element } = mount(Host);
      await settle(fixture);
      expect(element.querySelector('p.qt-text-xs')).toBeNull();

      fixture.componentInstance.showFetchedCount.set(true);
      await settle(fixture);
      expect(element.querySelector('p.qt-text-xs.mt-1')!.textContent).toBe('Showing 11 fetched models from provider');
    });

    it('is required only until a model is chosen, and passes disabled to the box and the toggle', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.required.set(true);
      fixture.componentInstance.disabled.set(true);
      await settle(fixture);
      expect(searchBox().required).toBe(true);
      expect(searchBox().disabled).toBe(true);
      expect(document.querySelector<HTMLButtonElement>('button[aria-label="Toggle model list"]')!.disabled).toBe(true);

      fixture.componentInstance.value.set('model-a');
      await settle(fixture);
      expect(searchBox().required).toBe(false);
    });

    it('lists the chosen model’s warnings under the box', async () => {
      const { fixture, element } = mount(Host);
      fixture.componentInstance.info.set([{ id: 'model-a', warnings: [{ level: 'warning', message: 'Slow to answer.' }] }]);
      fixture.componentInstance.value.set('model-a');
      await settle(fixture);
      expect(element.querySelector('.qt-alert-warning')!.textContent?.trim()).toBe('⚠️Slow to answer.');
    });
  });

  describe('inside a dialog (#257)', () => {
    it('Escape in the search box closes only the list while it is open, then the dialog', async () => {
      const { fixture } = mount(InDialog);
      await settle(fixture);
      await nextFrame();
      const box = document.querySelector<HTMLInputElement>('input[placeholder="Select or search a model"]')!;
      box.focus();
      await settle(fixture);
      pressKey('ArrowDown', box);
      await settle(fixture);
      expect(options().length).toBeGreaterThan(0);

      pressKey('Escape', box);
      await settle(fixture);
      expect(options()).toHaveLength(0);
      expect(fixture.componentInstance.closes()).toBe(0);

      pressKey('Escape', box);
      await settle(fixture);
      expect(fixture.componentInstance.closes()).toBe(1);
    });

    it('puts the caller’s id on the field alone, so its label names the field', async () => {
      const { fixture } = mount(InDialog);
      await settle(fixture);
      const named = document.querySelectorAll('#m');
      expect(named).toHaveLength(1);
      expect(named[0]).toBe(searchBox());
      expect(searchBox().hasAttribute('aria-label')).toBe(false);
      // With an id the field is named by its label, so the list falls back to the placeholder.
      searchBox().focus();
      await settle(fixture);
      expect(document.querySelector('[role="listbox"]')!.getAttribute('aria-label')).toBe('Select or search a model');
    });
  });
});
