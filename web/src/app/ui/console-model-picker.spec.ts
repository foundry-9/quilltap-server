import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { clearBody, pressKey, pressMouse, settle } from '../testing/dom';
import { ConsoleModelPicker } from './console-model-picker';

afterEach(clearBody);

const PROFILES = ['One', 'Two'].map((name) => ({ id: name.toLowerCase(), name, provider: 'P', modelName: 'm' }));

async function picker(activeId: string | null) {
  const fixture = TestBed.createComponent(ConsoleModelPicker);
  document.body.appendChild(fixture.nativeElement as HTMLElement);
  fixture.componentRef.setInput('profiles', PROFILES);
  fixture.componentRef.setInput('activeId', activeId);
  await settle(fixture);
  const element = fixture.nativeElement as HTMLElement;
  const toggle = element.querySelector('button')!;
  return { fixture, element, toggle, list: () => element.querySelector('[role="listbox"]') };
}

describe('the console model picker', () => {
  it('names the model in use, and reports another', async () => {
    const { fixture, element, toggle, list } = await picker('two');
    expect(toggle.title).toBe('Two (P · m)');
    const chosen: string[] = [];
    fixture.componentInstance.selected.subscribe((id) => chosen.push(id));
    toggle.click();
    await settle(fixture);
    const options = [...element.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options.map((option) => option.getAttribute('aria-selected'))).toEqual(['false', 'true']);
    options[0].click();
    await settle(fixture);
    expect(chosen).toEqual(['one']);
    expect(list()).toBeNull();
  });

  it('closes on Escape and on a press elsewhere, and asks for a model when none is chosen', async () => {
    const { fixture, toggle, list } = await picker(null);
    expect(toggle.textContent?.trim()).toBe('Choose a model');
    for (const leave of [() => pressKey('Escape'), () => pressMouse(document.body)]) {
      toggle.click();
      await settle(fixture);
      expect(list()).not.toBeNull();
      leave();
      await settle(fixture);
      expect(list()).toBeNull();
    }
  });
});
