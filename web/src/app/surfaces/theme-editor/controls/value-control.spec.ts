import { signal } from '@angular/core';
import { afterEach, describe, expect, it } from 'vitest';

import { formatShadow, parseShadow, type TokenType } from '@/lib/themes/engine/client';

import { clearBody, pressKey, settle } from '../../../testing/dom';
import { choose, hasNamed, mountAtelier, named, tick, type, words } from '../testing';
import { DRAFT_RESOURCES, type ControlProps } from './control';
import { ValueControl } from './value-control';

afterEach(clearBody);

const RESOURCES = {
  fonts: [{ family: 'Brass Serif', weights: [400, 700], styles: ['normal'] }],
  images: [{ path: 'textures/paper.webp', url: '/api/themes/assets/bundle:x/textures/paper.webp' }],
};

/** A control over `value`, with every value it commits; `apply` shows a commit as the editor would. */
async function control(kind: TokenType, value: string, props: Partial<ControlProps> = {}) {
  const base: ControlProps = { type: kind, label: 'Card, light', value, literal: value || null, ...props };
  const { fixture, element } = await mountAtelier(ValueControl, {
    inputs: { props: base },
    providers: [{ provide: DRAFT_RESOURCES, useValue: signal(RESOURCES) }],
  });
  const committed: string[] = [];
  fixture.componentInstance.committed.subscribe((next) => {
    committed.push(next);
    fixture.componentRef.setInput('props', { ...base, value: next, literal: next });
  });
  return { element, committed, settled: () => settle(fixture), field: (name: string) => named<HTMLInputElement>('input', name, element) };
}

const press = (element: ParentNode, name: string) => named<HTMLButtonElement>('button', name, element).click();

describe('a typed control', () => {
  it('shows a value its parser cannot read as text, with a word why, and leaves it alone', async () => {
    const { element, committed, field } = await control('length', 'clamp(1rem, 2vw, 3rem)');
    expect(field('Card, light value').value).toBe('clamp(1rem, 2vw, 3rem)');
    expect(words(element)).toContain('This value is beyond the controls');
    field('Card, light value').dispatchEvent(new Event('blur'));
    expect(committed).toEqual([]);
  });

  it('switches between the controls and the text', async () => {
    const { element, settled, committed } = await control('length', '1rem');
    press(element, 'Card, light: edit as text');
    await settled();
    expect(hasNamed('input', 'Card, light value', element)).toBe(true);
    press(element, 'Card, light: use the controls');
    await settled();
    expect(hasNamed('input', 'Card, light, amount', element)).toBe(true);
    expect(committed).toEqual([]);
  });

  it('starts an unset token from its placeholder and writes nothing until changed', async () => {
    const { committed, field } = await control('opacity', '', { placeholder: '0.5', literal: null });
    expect(field('Card, light, amount').value).toBe('0.5');
    expect(committed).toEqual([]);
    type(field('Card, light, amount'), '0.7');
    expect(committed).toEqual(['0.7']);
  });

  it('starts from what a followed value comes to, and changing it writes a value of its own', async () => {
    const { committed, field } = await control('length', 'var(--p-gap)', { literal: '2rem' });
    expect(field('Card, light, amount').value).toBe('2');
    type(field('Card, light, amount'), '3');
    expect(committed).toEqual(['3rem']);
  });
});

describe('lengths and radii', () => {
  it('writes a number and a unit, and remembers the number behind a keyword', async () => {
    const { element, committed, field, settled } = await control('length', '12px');
    type(field('Card, light, amount'), '14');
    await settled();
    const unit = named<HTMLSelectElement>('select', 'Card, light, unit', element);
    expect(unit.value).toBe('px');
    choose(unit, 'kw:auto');
    await settled();
    expect(hasNamed('input', 'Card, light, amount', element)).toBe(false);
    choose(named('select', 'Card, light, unit', element), 'rem');
    expect(committed).toEqual(['14px', 'auto', '14rem']);
  });

  it('keeps what is being typed while it is no number yet', async () => {
    const { committed, field, settled } = await control('length', '12px');
    type(field('Card, light, amount'), '');
    await settled();
    expect(committed).toEqual([]);
    expect(field('Card, light, amount').getAttribute('aria-invalid')).toBe('true');
    field('Card, light, amount').dispatchEvent(new Event('blur'));
    await settled();
    expect(field('Card, light, amount').value).toBe('12');
  });

  it('edits one corner of a radius, and joins them again', async () => {
    const { element, committed, field, settled } = await control('radius', '4px');
    const apart = () => element.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    tick(apart());
    await settled();
    type(field('Card, light, top right, amount'), '8');
    await settled();
    expect(committed).toEqual(['4px 8px 4px 4px']);
    expect(apart().checked).toBe(true);
    tick(apart(), false);
    expect(committed.at(-1)).toBe('4px');
  });
});

describe('shadows', () => {
  it('edits a layer, adds one, and says none', async () => {
    const { element, committed, field, settled } = await control('shadow', '0 2px 4px #000000');
    type(field('Card, light, layer 1, down, amount'), '3');
    await settled();
    expect(committed.at(-1)).toBe(formatShadow(parseShadow('0 3px 4px #000000')!));
    press(element, 'Add a layer to Card, light');
    await settled();
    expect(element.querySelectorAll('fieldset')).toHaveLength(2);
    press(element, 'No shadow for Card, light');
    await settled();
    expect(committed.at(-1)).toBe('none');
    expect(words(element)).toContain('No shadow at all.');
  });

  it('moves and removes a layer', async () => {
    const { element, committed, settled } = await control('shadow', '0 1px 1px #111111, 0 2px 2px #222222');
    press(element, 'Move Card, light, layer 2 up');
    await settled();
    expect(committed.at(-1)).toMatch(/#222222.*#111111/);
    press(element, 'Remove Card, light, layer 1');
    await settled();
    expect(committed.at(-1)).not.toContain('#222222');
  });
});

describe('fonts', () => {
  it('reorders, removes, adds a stack or a named family, and shows a sample', async () => {
    const { element, committed, field, settled } = await control('font-family', '"Brass Serif", serif');
    press(element, 'Move serif in Card, light up');
    await settled();
    expect(committed.at(-1)).toBe('serif, "Brass Serif"');
    press(element, 'Remove Brass Serif in Card, light');
    await settled();
    expect(named<HTMLButtonElement>('button', 'Remove serif in Card, light', element).disabled).toBe(true);
    const add = named<HTMLSelectElement>('select', 'Card, light, add a font', element);
    choose(add, 'font:Brass Serif');
    await settled();
    expect(committed.at(-1)).toContain('Brass Serif');
    expect(add.value).toBe('');
    type(field('Card, light, add a family by name'), 'Tide Sans');
    pressKey('Enter', field('Card, light, add a family by name'));
    await settled();
    expect(committed.at(-1)).toContain('Tide Sans');
    expect(words(element)).toContain('The butler, unflappable');
  });

  it('marks the weights the font in force declares', async () => {
    const { element, committed } = await control('font-weight', '400', { familyInForce: 'Brass Serif' });
    const select = named<HTMLSelectElement>('select', 'Card, light weight', element);
    expect(select.selectedOptions[0].textContent).toBe("400 Regular — the theme's font has it");
    expect(words(element)).toContain('The theme’s “Brass Serif” declares 400, 700; others are imitated by the browser.');
    choose(select, '600');
    expect(committed).toEqual(['600']);
  });
});

describe('the smaller controls', () => {
  it('chooses from a keyword’s options', async () => {
    const { element, committed } = await control('keyword', 'solid', { options: ['solid', 'dashed'] });
    choose(named('select', 'Card, light choice', element), 'dashed');
    expect(committed).toEqual(['dashed']);
  });

  it('writes a duration, and a transition without a delay of nothing', async () => {
    const duration = await control('duration', '150ms');
    type(duration.field('Card, light, amount'), '200');
    expect(duration.committed).toEqual(['200ms']);
    clearBody();
    const transition = await control('transition', 'opacity 150ms ease 50ms');
    type(transition.field('Card, light, transition 1, delay, amount'), '0');
    expect(transition.committed).toEqual(['opacity 150ms ease']);
  });

  it('moves opacity by its slider, its field and its unit', async () => {
    const { element, committed, field, settled } = await control('opacity', '0.5');
    type(field('Card, light, slider'), '25');
    await settled();
    expect(field('Card, light, amount').value).toBe('0.25');
    choose(named('select', 'Card, light, written as', element), '%');
    expect(committed).toEqual(['0.25', '25%']);
  });

  it('turns blur off and on, and a layer to auto', async () => {
    const blur = await control('blur', 'blur(4px)');
    const none = () => blur.element.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    tick(none());
    await blur.settled();
    expect(hasNamed('input', 'Card, light blur, amount', blur.element)).toBe(false);
    tick(none(), false);
    expect(blur.committed).toEqual(['none', 'blur(8px)']);
    clearBody();
    const layer = await control('z-index', '10');
    tick(layer.element.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
    expect(layer.committed).toEqual(['auto']);
  });

  it('offers the draft’s images, with a thumbnail, and names one that is gone', async () => {
    const { element, committed, settled } = await control('image', "url('lost.png')");
    const select = named<HTMLSelectElement>('select', 'Card, light image', element);
    expect(select.selectedOptions[0].textContent).toBe('lost.png (not in this draft)');
    choose(select, 'textures/paper.webp');
    await settled();
    expect(committed.at(-1)).toContain('textures/paper.webp');
    expect(element.querySelector('img')!.alt).toBe('Thumbnail of textures/paper.webp');
  });

  it('shows a plain number of nothing as nought', async () => {
    const { field, committed } = await control('number', '0');
    expect(field('Card, light, number').value).toBe('0');
    type(field('Card, light, number'), '1.5');
    expect(committed).toEqual(['1.5']);
  });
});

describe('colours and text', () => {
  it('refuses a colour it does not recognise, and Escape puts the old one back', async () => {
    const { element, committed, field, settled } = await control('color', '#112233');
    const text = field('Card, light value');
    type(text, 'bluish');
    await settled();
    expect(words(element)).toContain('Not a colour the atelier recognises; it will not be applied.');
    expect(document.getElementById(text.getAttribute('aria-describedby')!)).not.toBeNull();
    pressKey('Enter', text);
    expect(committed).toEqual([]);
    pressKey('Escape', text);
    await settled();
    expect(text.value).toBe('#112233');
  });

  it('keeps the alpha of the colour the picker replaces', async () => {
    const { committed, field } = await control('color', 'rgb(17 34 51 / 0.5)');
    type(field('Card, light colour picker'), '#445566');
    expect(committed).toHaveLength(1);
    expect(committed[0]).toMatch(/0\.5|80$/);
  });

  it('is text for raw values and for a keyword with no words', async () => {
    const { element } = await control('raw', 'anything at all');
    expect(hasNamed('input', 'Card, light value', element)).toBe(true);
    clearBody();
    const keyword = await control('keyword', 'solid', { options: null });
    expect(hasNamed('input', 'Card, light value', keyword.element)).toBe(true);
  });
});
