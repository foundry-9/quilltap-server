import { Component, signal, viewChild } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ConsoleAttachments, PendingConsoleAttachment } from '../data/console-attachments';
import { clearBody, mount, pressKey, settle } from '../testing/dom';
import { HelpChatComposer, type ComposerSeed, type ComposerSend } from './help-chat-composer';

afterEach(clearBody);

@Component({
  selector: 'qt-composer-host',
  imports: [HelpChatComposer],
  template: `<qt-help-chat-composer [send]="send" [seed]="seed()" [attachments]="attachments()" attachmentNote="Where it goes" />`,
})
class Host {
  send: ComposerSend = vi.fn();
  readonly seed = signal<ComposerSeed | null>(null);
  readonly attachments = signal<ConsoleAttachments | undefined>(undefined);
  readonly composer = viewChild.required(HelpChatComposer);
}

function compose() {
  const { fixture, element } = mount(Host);
  const field = () => element.querySelector('textarea')!;
  return {
    host: fixture.componentInstance,
    element,
    field,
    settled: () => settle(fixture),
    sendButton: () => element.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!,
    type: (text: string) => {
      field().value = text;
      field().dispatchEvent(new Event('input'));
    },
  };
}

const chip = (over: Partial<PendingConsoleAttachment>): PendingConsoleAttachment => ({ key: 'k', filename: 'a.txt', mimeType: 'text/plain', size: 1, previewUrl: null, status: 'ready', id: 'f1', error: null, ...over });

function files(...chips: PendingConsoleAttachment[]) {
  const pending = signal<readonly PendingConsoleAttachment[]>(chips);
  return {
    pending,
    uploading: () => pending().some((c) => c.status === 'uploading'),
    readyIds: () => pending().flatMap((c) => (c.status === 'ready' && c.id ? [c.id] : [])),
    addFiles: vi.fn(),
    remove: vi.fn(),
    clearAfterSend: vi.fn(() => pending.set([])),
  } as unknown as ConsoleAttachments & { addFiles: ReturnType<typeof vi.fn>; clearAfterSend: ReturnType<typeof vi.fn> };
}

describe('the help chat composer', () => {
  it('sends what is typed on Enter, trimmed, and clears; Shift+Enter does not send', async () => {
    const view = compose();
    expect(view.sendButton().disabled).toBe(true);
    view.type('  Hello  ');
    pressKey('Enter', view.field(), { shiftKey: true });
    expect(view.host.send).not.toHaveBeenCalled();
    pressKey('Enter', view.field());
    await view.settled();
    expect(view.host.send).toHaveBeenCalledWith('Hello');
    expect(view.field().value).toBe('');
  });

  it('holds the text until the outcome, and keeps it when the message stays', async () => {
    const view = compose();
    let settleSend!: (sent: boolean) => void;
    const send = vi.fn(() => new Promise<boolean>((resolve) => (settleSend = resolve)));
    view.host.send = send;
    await view.settled();
    view.type('Hello');
    await view.settled();
    view.sendButton().click();
    view.sendButton().click();
    await Promise.resolve();
    expect(view.field().value).toBe('Hello');
    expect(send).toHaveBeenCalledTimes(1);
    settleSend(false);
    await vi.waitFor(async () => {
      await view.settled();
      expect(view.sendButton().disabled).toBe(false);
    });
    expect(view.field().value).toBe('Hello');
  });

  it('takes a seed with a new nonce, and the caret goes to its end', async () => {
    const view = compose();
    view.host.seed.set({ text: 'About the card. ', nonce: 1 });
    await view.settled();
    expect(view.field().value).toBe('About the card. ');
    expect(document.activeElement).toBe(view.field());
    view.type('Mine now');
    view.host.seed.set({ text: 'Again', nonce: 1 });
    await view.settled();
    expect(view.field().value).toBe('Mine now');
    view.host.seed.set({ text: 'Afresh', nonce: 2 });
    await view.settled();
    expect(view.field().value).toBe('Afresh');
  });

  it('waits for uploads, then sends attachments alone', async () => {
    const view = compose();
    expect(view.element.querySelector('[aria-label="Attach files"]')).toBeNull();
    const uploading = files(chip({ status: 'uploading', id: null }));
    view.host.attachments.set(uploading);
    await view.settled();
    expect(view.sendButton().disabled).toBe(true);
    expect(view.sendButton().title).toBe('Waiting for the attachments to finish uploading');
    const ready = files(chip({}));
    view.host.attachments.set(ready);
    await view.settled();
    expect(view.element.querySelector('.qt-console-attachment-note')!.textContent).toBe('Where it goes');
    view.sendButton().click();
    expect(view.host.send).toHaveBeenCalledWith('', ['f1']);
    expect(ready.clearAfterSend).toHaveBeenCalled();
  });
});
