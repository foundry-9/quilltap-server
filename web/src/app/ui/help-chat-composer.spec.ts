import { Component, computed, signal, viewChild } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ConsoleAttachments, PendingConsoleAttachment } from '../data/console-attachments';
import { clearBody, mount, pressKey, settle } from '../testing/dom';
import { HelpChatComposer, type ComposerSeed, type ComposerSend } from './help-chat-composer';

afterEach(clearBody);

@Component({
  selector: 'qt-composer-host',
  imports: [HelpChatComposer],
  template: `<qt-help-chat-composer [send]="send" [disabled]="disabled()" [seed]="seed()" [attachments]="attachments()" attachmentNote="Where it goes" />`,
})
class Host {
  send: ComposerSend = vi.fn();
  readonly disabled = signal(false);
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
    uploading: computed(() => pending().some((c) => c.status === 'uploading')),
    readyIds: computed(() => pending().flatMap((c) => (c.status === 'ready' && c.id ? [c.id] : []))),
    addFiles: vi.fn(),
    remove: vi.fn(),
    clearAfterSend: vi.fn((sentIds: readonly string[]) => pending.update((all) => all.filter((c) => c.id === null || !sentIds.includes(c.id)))),
  };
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
    expect(ready.clearAfterSend).toHaveBeenCalledWith(['f1']);
  });

  /** One ready attachment, sent, and the send not yet answered. */
  async function sending() {
    const view = compose();
    const answers: Array<(sent: boolean) => void> = [];
    const send = vi.fn((_content: string, _fileIds?: string[]) => new Promise<boolean>((resolve) => answers.push(resolve)));
    const attached = files(chip({ key: 'map', filename: 'map.png', id: 'f1' }));
    view.host.send = send;
    view.host.attachments.set(attached);
    await view.settled();
    view.sendButton().click();
    await view.settled();
    expect(send).toHaveBeenCalledWith('', ['f1']);
    return {
      ...view,
      send,
      attached,
      add: async (added: PendingConsoleAttachment) => {
        attached.pending.update((all) => [...all, added]);
        await view.settled();
      },
      answer: async (sent: boolean) => {
        answers.shift()!(sent);
        await new Promise((resolve) => setTimeout(resolve));
        await view.settled();
      },
      names: () => attached.pending().map((c) => c.filename),
      removeButton: (name: string) => view.element.querySelector<HTMLButtonElement>(`button[aria-label="Remove ${name}"]`)!,
    };
  }

  it('keeps a file added while a message is on its way for the next one (#1056)', async () => {
    const view = await sending();
    await view.add(chip({ key: 'notes', filename: 'notes.txt', id: 'f2' }));
    await view.answer(true);
    expect(view.names()).toEqual(['notes.txt']);
    view.sendButton().click();
    expect(view.send).toHaveBeenLastCalledWith('', ['f2']);
  });

  it('takes a dropped file while the box and the paperclip are off, as the help pages say (#1056)', async () => {
    const view = await sending();
    view.host.disabled.set(true);
    await view.settled();
    expect(view.field().disabled).toBe(true);
    expect(view.element.querySelector<HTMLButtonElement>('button[aria-label="Attach files"]')!.disabled).toBe(true);
    const notes = new File(['x'], 'notes.txt', { type: 'text/plain' });
    const drop = Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer: { files: [notes] } });
    view.element.querySelector('.qt-console-composer')!.dispatchEvent(drop);
    expect(view.attached.addFiles).toHaveBeenCalledWith([notes]);
  });

  it('keeps one still uploading when the message goes, and sends it once it is ready (#1056)', async () => {
    const view = await sending();
    await view.add(chip({ key: 'notes', filename: 'notes.txt', id: null, status: 'uploading' }));
    await view.answer(true);
    expect(view.names()).toEqual(['notes.txt']);
    expect(view.sendButton().disabled).toBe(true);
    view.attached.pending.set([chip({ key: 'notes', filename: 'notes.txt', id: 'f2' })]);
    await view.settled();
    view.sendButton().click();
    expect(view.send).toHaveBeenLastCalledWith('', ['f2']);
  });

  it('will not remove an attachment its message already names, until the message fails to go (#1057)', async () => {
    const view = await sending();
    await view.add(chip({ key: 'notes', filename: 'notes.txt', id: 'f2' }));
    expect(view.removeButton('map.png').disabled).toBe(true);
    view.removeButton('map.png').click();
    expect(view.attached.remove).not.toHaveBeenCalled();
    expect(view.names()).toEqual(['map.png', 'notes.txt']);
    view.removeButton('notes.txt').click();
    expect(view.attached.remove.mock.calls).toEqual([['notes']]);
    await view.answer(false);
    expect(view.removeButton('map.png').disabled).toBe(false);
    view.removeButton('map.png').click();
    expect(view.attached.remove).toHaveBeenLastCalledWith('map');
  });
});
