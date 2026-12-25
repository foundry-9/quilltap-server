import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { FloatingConsole } from './floating-console';
import { API, buttonNamed, configure, conversation, heldReply, seen, server, tidy, type, words } from './testing';

tidy();
afterEach(() => localStorage.clear());

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

describe('the floating Console', () => {
  it('has a button above every dialog, which shows and hides it', async () => {
    const held = heldReply();
    server({ ...conversation('c1', []), [`POST ${API}/c1/messages`]: () => held.response });
    localStorage.setItem('quilltap:brahma-floating-last-id', 'c1');
    configure();
    const door = TestBed.inject(FloatingConsole);
    TestBed.tick();
    const launcher = await seen(() => buttonNamed('Open the Brahma Console'));
    expect(launcher.hasAttribute('data-qt-floating-layer')).toBe(true);
    expect(launcher.getAttribute('aria-pressed')).toBe('false');
    await seen(() => expect(door.isEligible()).toBe(true));

    launcher.click();
    await seen(() => expect(dialog()?.classList).toContain('qt-floating-dialog-topmost'));
    expect(launcher.getAttribute('aria-label')).toBe('Hide the Brahma Console');
    const box = await seen(() => {
      const field = dialog()!.querySelector('textarea')!;
      expect(field.disabled).toBe(false);
      return field;
    });
    expect(document.querySelector('h1')).toBeNull();
    type(box, 'What opens the cabinet?');
    await seen(() => expect(buttonNamed('Send').disabled).toBe(false));
    buttonNamed('Send').click();
    await seen(() => expect(words(dialog())).toContain('Thinking…'));

    launcher.click();
    await seen(() => expect(dialog()).toBeNull());
    held.frame({ kind: 'content', text: 'A brass key.' });
    launcher.click();
    await seen(() => expect(words(dialog())).toContain('A brass key.'));
    expect(words(dialog())).toContain('What opens the cabinet?');
  });
});
