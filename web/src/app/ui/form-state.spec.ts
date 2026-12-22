import { ChangeDetectionStrategy, Component } from '@angular/core';

import { clearBody, mount, settle } from '../testing/dom';
import { formState } from './form-state';

/** The event a field sends, with only what the handler reads. */
function change(target: { name: string; type: string; value: string; checked?: boolean }): Event {
  return { target } as unknown as Event;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form>
      <input name="name" aria-label="Name" [value]="form.formData().name" (input)="form.handleChange($event)" />
      <input name="age" type="number" aria-label="Age" [value]="form.formData().age" (input)="form.handleChange($event)" />
      <input name="volume" type="range" aria-label="Volume" [value]="form.formData().volume" (input)="form.handleChange($event)" />
      <input
        name="acceptTerms"
        type="checkbox"
        aria-label="Accept the terms"
        [checked]="form.formData().acceptTerms"
        (change)="form.handleChange($event)"
      />
      <select name="category" aria-label="Category" (change)="form.handleChange($event)">
        <option value="general">General</option>
        <option value="support">Support</option>
      </select>
      <select name="tags" aria-label="Tags" multiple (change)="form.handleChange($event)">
        <option value="red">Red</option>
        <option value="green">Green</option>
        <option value="blue">Blue</option>
      </select>
      <textarea name="description" aria-label="Description" (input)="form.handleChange($event)"></textarea>
    </form>
  `,
})
class Form {
  readonly form = formState({
    name: '',
    age: 0,
    volume: 5,
    acceptTerms: false,
    category: 'general',
    tags: [] as string[],
    description: '',
  });
}

describe('formState', () => {
  afterEach(() => clearBody());

  describe('initial state', () => {
    it('should initialize with the provided state', () => {
      const initialState = { name: 'John', email: 'john@example.com' };
      expect(formState(initialState).formData()).toEqual(initialState);
    });

    it('should handle complex initial state with multiple types', () => {
      const initialState = {
        name: 'John',
        age: 30,
        isActive: true,
        tags: ['admin', 'user'],
        metadata: { role: 'admin' },
      };
      expect(formState(initialState).formData()).toEqual(initialState);
    });

    it('should handle empty initial state', () => {
      expect(formState({}).formData()).toEqual({});
    });
  });

  describe('handleChange', () => {
    it('should update text input values', () => {
      const form = formState({ name: '', email: '' });
      form.handleChange(change({ name: 'name', type: 'text', value: 'John Doe' }));
      expect(form.formData().name).toBe('John Doe');
    });

    it('should handle multiple text input changes', () => {
      const form = formState({ name: '', email: '' });
      form.handleChange(change({ name: 'name', type: 'text', value: 'John Doe' }));
      form.handleChange(change({ name: 'email', type: 'email', value: 'john@example.com' }));
      expect(form.formData()).toEqual({ name: 'John Doe', email: 'john@example.com' });
    });

    it('should convert checkbox inputs to boolean', () => {
      const form = formState({ acceptTerms: false });
      form.handleChange(change({ name: 'acceptTerms', type: 'checkbox', value: 'on', checked: true }));
      expect(form.formData().acceptTerms).toBe(true);
      expect(typeof form.formData().acceptTerms).toBe('boolean');
    });

    it('should toggle checkbox from true to false', () => {
      const form = formState({ acceptTerms: true });
      form.handleChange(change({ name: 'acceptTerms', type: 'checkbox', value: 'on', checked: false }));
      expect(form.formData().acceptTerms).toBe(false);
    });

    it('should handle multiple checkboxes independently', () => {
      const form = formState({ option1: false, option2: false, option3: false });
      form.handleChange(change({ name: 'option1', type: 'checkbox', value: 'on', checked: true }));
      form.handleChange(change({ name: 'option3', type: 'checkbox', value: 'on', checked: true }));
      expect(form.formData()).toEqual({ option1: true, option2: false, option3: true });
    });

    it('should convert number inputs to numbers', () => {
      const form = formState({ age: 0 });
      form.handleChange(change({ name: 'age', type: 'number', value: '25' }));
      expect(form.formData().age).toBe(25);
      expect(typeof form.formData().age).toBe('number');
    });

    it('should convert empty number input to 0', () => {
      const form = formState({ age: 25 });
      form.handleChange(change({ name: 'age', type: 'number', value: '' }));
      expect(form.formData().age).toBe(0);
    });

    it('should handle range input as number', () => {
      const form = formState({ volume: 50 });
      form.handleChange(change({ name: 'volume', type: 'range', value: '75' }));
      expect(form.formData().volume).toBe(75);
      expect(typeof form.formData().volume).toBe('number');
    });

    it('should handle select inputs', () => {
      const form = formState({ category: 'general' });
      form.handleChange(change({ name: 'category', type: 'select-one', value: 'support' }));
      expect(form.formData().category).toBe('support');
    });

    it('should handle textarea inputs', () => {
      const form = formState({ description: '' });
      form.handleChange(change({ name: 'description', type: 'textarea', value: 'This is a long description' }));
      expect(form.formData().description).toBe('This is a long description');
    });

    it('should preserve string type for non-number fields even if type is number', () => {
      const form = formState({ stringField: 'text' });
      form.handleChange(change({ name: 'stringField', type: 'number', value: '123' }));
      // The field held a string, so it stays one.
      expect(form.formData().stringField).toBe('123');
      expect(typeof form.formData().stringField).toBe('string');
    });
  });

  describe('resetForm', () => {
    it('should reset form to initial state', () => {
      const initialState = { name: '', email: '' };
      const form = formState(initialState);
      form.handleChange(change({ name: 'name', type: 'text', value: 'John Doe' }));
      form.handleChange(change({ name: 'email', type: 'email', value: 'john@example.com' }));
      form.resetForm();
      expect(form.formData()).toEqual(initialState);
    });

    it('should reset complex form state with mixed types', () => {
      const initialState = { name: 'Default', age: 18, acceptTerms: false, category: 'general' };
      const form = formState(initialState);
      form.formData.set({ name: 'John', age: 30, acceptTerms: true, category: 'support' });
      form.resetForm();
      expect(form.formData()).toEqual(initialState);
    });

    it('should reset empty form state', () => {
      const form = formState({});
      form.resetForm();
      expect(form.formData()).toEqual({});
    });

    it('should allow editing after reset', () => {
      const form = formState({ name: '' });
      form.handleChange(change({ name: 'name', type: 'text', value: 'First' }));
      form.resetForm();
      expect(form.formData().name).toBe('');
      form.handleChange(change({ name: 'name', type: 'text', value: 'Second' }));
      expect(form.formData().name).toBe('Second');
    });
  });

  describe('setField', () => {
    it('should update a specific field', () => {
      const form = formState({ name: '', email: '' });
      form.setField('name', 'John Doe');
      expect(form.formData()).toEqual({ name: 'John Doe', email: '' });
    });

    it('should update multiple fields independently', () => {
      const form = formState({ name: '', email: '', phone: '' });
      form.setField('name', 'John');
      form.setField('email', 'john@example.com');
      expect(form.formData()).toEqual({ name: 'John', email: 'john@example.com', phone: '' });
    });

    it('should handle different value types with setField', () => {
      const form = formState<{ name: string; age: number; active: boolean }>({ name: '', age: 0, active: false });
      form.setField('name', 'John');
      form.setField('age', 25);
      form.setField('active', true);
      expect(form.formData()).toEqual({ name: 'John', age: 25, active: true });
    });

    it('should update field with empty string', () => {
      const form = formState({ name: 'John' });
      form.setField('name', '');
      expect(form.formData().name).toBe('');
    });

    it('should update field with null or undefined if supported', () => {
      const form = formState<{ optional: string | null | undefined }>({ optional: 'value' });
      form.setField('optional', null);
      expect(form.formData().optional).toBeNull();
      form.setField('optional', undefined);
      expect(form.formData().optional).toBeUndefined();
    });

    it('should allow overwriting with same value', () => {
      const form = formState({ name: 'John' });
      form.setField('name', 'John');
      expect(form.formData().name).toBe('John');
    });

    it('should work with complex value types', () => {
      const form = formState<{ tags: string[]; metadata: { role: string } }>({ tags: [], metadata: { role: '' } });
      form.setField('tags', ['admin', 'user']);
      form.setField('metadata', { role: 'admin' });
      expect(form.formData()).toEqual({ tags: ['admin', 'user'], metadata: { role: 'admin' } });
    });
  });

  describe('integration', () => {
    it('should handle a complete form workflow', () => {
      const initialState = { name: '', email: '', age: 0, acceptTerms: false };
      const form = formState(initialState);

      form.handleChange(change({ name: 'name', type: 'text', value: 'John Doe' }));
      form.handleChange(change({ name: 'email', type: 'email', value: 'john@example.com' }));
      form.handleChange(change({ name: 'age', type: 'number', value: '30' }));
      form.handleChange(change({ name: 'acceptTerms', type: 'checkbox', value: 'on', checked: true }));
      expect(form.formData()).toEqual({ name: 'John Doe', email: 'john@example.com', age: 30, acceptTerms: true });

      form.setField('name', 'Jane Doe');
      expect(form.formData().name).toBe('Jane Doe');

      form.resetForm();
      expect(form.formData()).toEqual(initialState);
    });

    it('should maintain state consistency across multiple operations', () => {
      const form = formState({ a: '', b: 0, c: false });
      form.setField('a', 'one');
      form.handleChange(change({ name: 'b', type: 'number', value: '2' }));
      form.handleChange(change({ name: 'c', type: 'checkbox', value: 'on', checked: true }));
      form.formData.update((prev) => ({ ...prev, a: 'two' }));
      expect(form.formData()).toEqual({ a: 'two', b: 2, c: true });
    });
  });

  describe('on real fields', () => {
    function field<T extends Element>(element: HTMLElement, name: string): T {
      return element.querySelector<T>(`[name="${name}"]`)!;
    }

    it('reads each kind of field from its own event', async () => {
      const { fixture, element } = mount(Form);
      await settle(fixture);
      const data = () => fixture.componentInstance.form.formData();

      const name = field<HTMLInputElement>(element, 'name');
      name.value = 'Barnaby Quist';
      name.dispatchEvent(new Event('input', { bubbles: true }));

      const age = field<HTMLInputElement>(element, 'age');
      age.value = '42';
      age.dispatchEvent(new Event('input', { bubbles: true }));

      const volume = field<HTMLInputElement>(element, 'volume');
      volume.value = '9';
      volume.dispatchEvent(new Event('input', { bubbles: true }));

      field<HTMLInputElement>(element, 'acceptTerms').click();

      const category = field<HTMLSelectElement>(element, 'category');
      category.value = 'support';
      category.dispatchEvent(new Event('change', { bubbles: true }));

      const tags = field<HTMLSelectElement>(element, 'tags');
      tags.options[0].selected = true;
      tags.options[2].selected = true;
      tags.dispatchEvent(new Event('change', { bubbles: true }));

      const description = field<HTMLTextAreaElement>(element, 'description');
      description.value = 'A long description';
      description.dispatchEvent(new Event('input', { bubbles: true }));

      expect(data()).toEqual({
        name: 'Barnaby Quist',
        age: 42,
        volume: 9,
        acceptTerms: true,
        category: 'support',
        tags: ['red', 'blue'],
        description: 'A long description',
      });
    });

    it('puts the fields back on reset', async () => {
      const { fixture, element } = mount(Form);
      await settle(fixture);
      const name = field<HTMLInputElement>(element, 'name');
      name.value = 'Barnaby Quist';
      name.dispatchEvent(new Event('input', { bubbles: true }));
      field<HTMLInputElement>(element, 'acceptTerms').click();
      await settle(fixture);

      fixture.componentInstance.form.resetForm();
      await settle(fixture);
      expect(name.value).toBe('');
      expect(field<HTMLInputElement>(element, 'acceptTerms').checked).toBe(false);
    });
  });
});
