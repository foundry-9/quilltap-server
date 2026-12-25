import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { $createParagraphNode, $createTextNode, $getRoot } from 'lexical';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PROMPT_FIELD_HINTS } from '@/lib/ui/prompt-fields/field-hints';

import { RichEditor } from '../../../editor/rich-editor';
import { clearBody } from '../../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch } from '../../../testing/query-harness';
import { CharacterMarkdownField } from './markdown-field';

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

async function field() {
  vi.stubGlobal('fetch', routedFetch({ 'GET /api/v1/settings/chat': {} }).fetchImpl);
  configureQueryTestBed(createTestQueryClient());
  const value = signal('As it was.');
  const hold = signal(false);
  const epoch = signal(0);
  const change = vi.fn();
  const commit = vi.fn();
  const fixture = TestBed.createComponent(CharacterMarkdownField);
  fixture.componentRef.setInput('binding', { value, hold, epoch, change, commit });
  fixture.componentRef.setInput('hint', PROMPT_FIELD_HINTS.identity);
  const element = fixture.nativeElement as HTMLElement;
  document.body.append(element);
  await fixture.whenStable();
  const type = async (text: string) => {
    const editor = (fixture.debugElement.query(By.directive(RichEditor)).componentInstance as RichEditor).editor()!;
    editor.update(() => void $getRoot().clear().append($createParagraphNode().append($createTextNode(text))), { discrete: true });
    await fixture.whenStable();
  };
  const shown = async () => {
    await fixture.whenStable();
    return element.querySelector('[contenteditable]')!.textContent;
  };
  return { fixture, element, value, hold, epoch, change, commit, type, shown };
}

describe('a character’s prose field', () => {
  it('takes a value written elsewhere, but not while it is held; then as soon as it is not', async () => {
    const { value, hold, type, shown, change } = await field();
    value.set('Written elsewhere.');
    expect(await shown()).toBe('Written elsewhere.');
    await type('Mine.');
    expect(change).toHaveBeenLastCalledWith('Mine.');
    hold.set(true);
    value.set('Written over it.');
    expect(await shown()).toBe('Mine.');
    hold.set(false);
    expect(await shown()).toBe('Written over it.');
  });

  it('takes the value afresh on a new epoch, held or not, even the one it opened with', async () => {
    const { hold, epoch, type, shown } = await field();
    await type('Mine.');
    hold.set(true);
    epoch.set(1);
    expect(await shown()).toBe('As it was.');
  });

  it('commits when the focus leaves it altogether, not on the way to its own toolbar', async () => {
    const { element, commit } = await field();
    const text = element.querySelector('[contenteditable]')!;
    text.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: element.querySelector('button') }));
    expect(commit).not.toHaveBeenCalled();
    text.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    expect(commit).toHaveBeenCalledOnce();
  });
});
