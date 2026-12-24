/** The toolbar's buttons over the source view. Over the rich editor, `markdown-field.spec.ts`. */

import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import unicodeDataset from '../../../../public/unicode/unicode-index.v1.json';
import { clearBody, nextFrame } from '../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch } from '../testing/query-harness';
import { FormattingToolbar } from './formatting-toolbar';

const TEMPLATE = {
  id: 'screenplay',
  name: 'Screenplay',
  markdownAsterisks: false,
  delimiters: [
    { name: 'Aside', buttonName: 'Aside', delimiters: ['(', ')'], style: 'qt-chat-aside' },
    { name: 'Stage', buttonName: 'Stage', delimiters: '*', style: 'qt-chat-stage' },
  ],
};

@Component({
  selector: 'qt-toolbar-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormattingToolbar],
  template: `
    <textarea #area [value]="text()"></textarea>
    <qt-formatting-toolbar
      [editor]="null"
      [showSource]="true"
      [sourceTextarea]="area"
      [showRead]="read()"
      [narrationDelimiters]="narration()"
      [roleplayTemplateId]="template()"
      (sourceChanged)="text.set($event)"
    />
  `,
})
class Host {
  readonly text = signal('Hello world');
  readonly read = signal(false);
  readonly narration = signal<string | [string, string] | null>(null);
  readonly template = signal<string | null>(null);
}

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

async function draw() {
  const { fetchImpl, requests } = routedFetch({
    'GET /api/v1/roleplay-templates': [TEMPLATE],
    'GET /api/v1/settings/chat': {},
    'GET /unicode/unicode-index.v1.json': unicodeDataset,
  });
  vi.stubGlobal('fetch', fetchImpl);
  configureQueryTestBed(createTestQueryClient());
  const fixture = TestBed.createComponent(Host);
  const element = fixture.nativeElement as HTMLElement;
  document.body.append(element);
  await fixture.whenStable();
  const area = element.querySelector('textarea')!;
  const names = () => [...element.querySelectorAll('.qt-formatting-toolbar button')].map((button) => button.getAttribute('aria-label') ?? button.textContent!.trim());
  const press = async (name: string) => {
    [...element.querySelectorAll<HTMLButtonElement>('.qt-formatting-toolbar button')].find((button) => (button.getAttribute('aria-label') ?? button.textContent!.trim()).startsWith(name))!.click();
    await fixture.whenStable();
    await nextFrame();
  };
  return { fixture, host: fixture.componentInstance, element, area, names, press, requests };
}

describe('over the source view', () => {
  it.each([
    ['Bold', [0, 5], '**Hello** world'],
    ['Heading 2', [3, 3], '## Hello world'],
  ] as const)('%s edits the text and puts the caret back', async (name, [start, end], expected) => {
    const { host, area, press } = await draw();
    area.setSelectionRange(start, end);
    await press(name);
    expect(host.text()).toBe(expected);
    expect(area.value).toBe(expected);
    expect(document.activeElement).toBe(area);
  });

  it('puts a picked symbol in at the caret, over what is selected', async () => {
    const { host, area, element, press, fixture } = await draw();
    area.setSelectionRange(5, 11);
    await press('Insert a symbol');
    const search = element.querySelector<HTMLInputElement>('.qt-emoji-picker-search')!;
    search.focus();
    search.value = 'u+2192';
    search.dispatchEvent(new Event('input'));
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(element.querySelector('.qt-emoji-picker-cell')).not.toBeNull();
    });
    element.querySelector<HTMLButtonElement>('.qt-emoji-picker-cell')!.click();
    await fixture.whenStable();
    await nextFrame();
    expect(host.text()).toBe('Hello\u2192');
    expect(document.activeElement).toBe(area);
    expect(area.selectionStart).toBe(6);
    expect(element.querySelector('.qt-emoji-picker')).toBeNull();
  });

  it('puts in a fence where nothing is selected', async () => {
    const { host, area, press } = await draw();
    area.setSelectionRange(11, 11);
    await press('Code');
    expect(host.text()).toMatch(/^Hello world\n?```/);
  });

  it('wraps a selection in the narration delimiters', async () => {
    const { host, area, press, fixture } = await draw();
    host.narration.set(['[', ']']);
    await fixture.whenStable();
    area.setSelectionRange(0, 5);
    await press('Nar');
    expect(host.text()).toBe('[Hello] world');
  });
});

describe('the buttons', () => {
  it("are the chat's template's too, without Bold where ** means nothing, and with one button for narration", async () => {
    const { host, names, fixture, requests, press, area } = await draw();
    expect(requests.map((request) => request.url)).not.toContain('/api/v1/roleplay-templates');
    expect(names().some((name) => name.startsWith('Bold'))).toBe(true);
    host.narration.set('*');
    host.template.set('screenplay');
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(names().some((name) => name.startsWith('Aside'))).toBe(true);
    });
    expect(names().some((name) => name.startsWith('Bold'))).toBe(false);
    expect(names().some((name) => name.startsWith('Stage'))).toBe(false);
    area.setSelectionRange(0, 5);
    await press('Aside');
    expect(host.text()).toBe('(Hello) world');
  });

  it('are all off while the document is read', async () => {
    const { host, element, fixture } = await draw();
    host.read.set(true);
    await fixture.whenStable();
    expect([...element.querySelectorAll<HTMLButtonElement>('.qt-formatting-toolbar button')].every((button) => button.disabled)).toBe(true);
  });
});
