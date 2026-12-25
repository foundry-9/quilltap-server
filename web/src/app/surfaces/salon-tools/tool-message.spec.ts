import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearBody, mount, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch } from '../../testing/query-harness';
import { IMAGES_HIDDEN } from '../../ui/avatar';
import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import { MessageRow } from '../salon/message-row';
import { SALON_PIECE_PROVIDERS } from '../salon/salon-pieces';
import { SALON_PROVIDERS } from '../salon/salon-session';
import { CHAT_ID, SalonServer, button, connectSession, message, openSalon } from '../salon/testing';
import { SalonToolMessage } from './salon-tool-message';
import { press, words } from './testing';
import { ToolMessage, type ToolMessageAuthor, type ToolMessageData } from './tool-message';

@Component({
  selector: 'qt-tool-message-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ToolMessage],
  template: `<qt-tool-message
    [message]="message()"
    [embedded]="embedded()"
    [author]="author()"
    [characterName]="caller()"
    [retryable]="retryable()"
    (pictureOpened)="said.push($event)"
    (tryUncensored)="said.push($event)"
    (attachmentDeleted)="said.push($event)"
  />`,
})
class Host {
  readonly message = signal<ToolMessageData>({ id: 'm', content: '{}', createdAt: '2026-04-09T00:00:00.000Z' });
  readonly embedded = signal(false);
  readonly author = signal<ToolMessageAuthor | null>(null);
  readonly caller = signal<string | null>(null);
  readonly retryable = signal(false);
  readonly said: unknown[] = [];
}

const PICTURE = { id: 'file-1', filename: 'portrait.webp', filepath: 'uploads/portrait.webp', mimeType: 'image/webp' };

async function show(content: object | string, more: Partial<ToolMessageData> = {}, given: Partial<Record<'embedded' | 'author' | 'caller' | 'retryable', unknown>> = {}, imagesHidden = false) {
  const toasts = { success: vi.fn(), error: vi.fn() };
  configureQueryTestBed(createTestQueryClient());
  const { fixture, element } = mount(Host, [
    { provide: ToastService, useValue: toasts },
    { provide: DialogService, useValue: { confirm: vi.fn().mockResolvedValue(true) } },
    { provide: IMAGES_HIDDEN, useValue: signal(imagesHidden) },
  ]);
  const host = fixture.componentInstance;
  host.message.update((m) => ({ ...m, content: typeof content === 'string' ? content : JSON.stringify(content), ...more }));
  for (const [name, value] of Object.entries(given)) (host as unknown as Record<string, { set(v: unknown): void }>)[name].set(value);
  await settle(fixture);
  return { fixture, element, host, toasts, settled: () => settle(fixture) };
}

afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a tool call', () => {
  it('that stands alone says who ran what, and what came of it', async () => {
    const { element } = await show(
      { tool: 'wardrobe_wear', success: true, result: { operations: [{ effect_summary: 'Layered "Velvet Coat" into top.' }], coverage_summary: 'Wearing a velvet coat.' } },
      {},
      { caller: 'Riya' },
    );
    expect(element.querySelector('.qt-chat-message-row-tool')?.getAttribute('data-role')).toBe('tool');
    expect(element.querySelector('.qt-chat-tool-call')?.getAttribute('data-tool')).toBe('wardrobe_wear');
    expect(words(element)).toContain('Riya ran Put On Success');
    expect(words(element.querySelector('.qt-chat-wardrobe-notice')!)).toBe('Wardrobe Layered "Velvet Coat" into top. Wearing a velvet coat.');
  });

  it('in a character’s bubble has no row, no face and no “ran”', async () => {
    const { element } = await show({ tool: 'rng', success: true, result: '17' }, {}, { embedded: true, caller: 'Riya' });
    expect(element.querySelector('.qt-chat-tool-embedded')).not.toBeNull();
    expect(element.querySelector('.qt-chat-message-row-tool')).toBeNull();
    expect(words(element)).toContain('Random Number Generator Success');
    expect(words(element)).not.toContain('Riya');
  });

  it('of the operator’s, made privately, is a whisper under their face', async () => {
    const { element } = await show(
      { toolName: 'search', success: false, initiatedBy: 'user', operatorName: 'Ottoline', result: 'Nothing.' },
      { targetParticipantIds: ['seat-ada'] },
      { author: { name: 'Prospero', avatarUrl: '/images/prospero.webp' } },
    );
    expect(element.querySelector('img')?.getAttribute('src')).toBe('/images/prospero.webp');
    expect(words(element)).toContain('Prospero whisper Ottoline ran search Failed');
  });

  it('opens its request and its response, as they were sent, and copies each', async () => {
    const written: string[] = [];
    vi.stubGlobal('navigator', { clipboard: { writeText: async (text: string) => void written.push(text) } });
    const { element, settled, toasts } = await show({ tool: 'search', success: true, arguments: { query: 'the lamp' }, result: '{"found":1}' });
    expect(element.querySelector('pre')).toBeNull();
    [...element.querySelectorAll('button')].find((one) => words(one).endsWith('Tool Request'))!.click();
    [...element.querySelectorAll('button')].find((one) => words(one).endsWith('Tool Response'))!.click();
    await settled();
    expect([...element.querySelectorAll('pre')].map((pre) => pre.textContent)).toEqual(['{\n  "query": "the lamp"\n}', '{\n  "found": 1\n}']);
    press('Copy request', element);
    press('Copy response', element);
    await vi.waitFor(() => expect(toasts.success.mock.calls).toEqual([['Request copied to clipboard'], ['Response copied to clipboard']]));
    expect(written).toEqual(['{\n  "query": "the lamp"\n}', '{\n  "found": 1\n}']);
  });

  it('shown by another message draws nothing, and one that cannot be read says so', async () => {
    const { element, host, settled } = await show({ tool: 'run_custom', success: true, delegatedDisplay: true, result: 'x' });
    expect(words(element)).toBe('');
    host.message.update((m) => ({ ...m, content: 'not json' }));
    await settled();
    expect(words(element)).toContain('unknown Failed');
    expect(words(element)).toContain('Unable to parse tool result');
  });
});

describe('a painted picture', () => {
  it('waits in the response, opens the viewer, and says who refused it', async () => {
    const { element, host, settled } = await show(
      { tool: 'generate_image', success: true },
      { attachments: [PICTURE], routeTrail: [{ provider: 'OPENAI', model: 'one', outcome: 'refused' }] as unknown as ToolMessageData['routeTrail'] },
    );
    expect(words(element)).toContain('Tried:');
    expect(words(element)).toContain('1 image');
    expect(element.querySelector('img[alt="portrait.webp"]')).toBeNull();
    [...element.querySelectorAll('button')].find((one) => words(one).endsWith('Tool Response'))!.click();
    await settled();
    element.querySelector<HTMLElement>('img[alt="portrait.webp"]')!.closest('button')!.click();
    expect(host.said).toEqual([{ src: '/uploads/portrait.webp', filename: 'portrait.webp', fileId: 'file-1' }]);
  });

  it('is offered to the uncensored desk only where the caller may, and only a picture', async () => {
    const { element, host, settled } = await show({ tool: 'generate_image', success: false, result: 'Refused.' });
    expect(words(element)).not.toContain('Try uncensored');
    host.retryable.set(true);
    await settled();
    press('Try uncensored', element);
    expect(host.said).toEqual(['m']);
    host.message.update((m) => ({ ...m, content: JSON.stringify({ tool: 'search', success: false, result: 'No.' }) }));
    await settled();
    expect(words(element)).not.toContain('Try uncensored');
  });

  it('is a tile while pictures are hidden', async () => {
    const { element } = await show({ tool: 'show_image', success: true, result: 'ok' }, { attachments: [PICTURE] }, {}, true);
    expect(element.querySelector('img')).toBeNull();
    expect(element.querySelector('[aria-label="Image hidden: portrait.webp"]')).not.toBeNull();
  });

  it('whose file is gone can be let go of', async () => {
    const { fetchImpl, requests } = routedFetch({ 'DELETE /api/v1/images/file-1': {} });
    vi.stubGlobal('fetch', fetchImpl);
    const { element, host, settled } = await show({ tool: 'doc_write_file', success: true, result: 'Saved' }, { attachments: [PICTURE] });
    element.querySelector('img')!.dispatchEvent(new Event('error'));
    await vi.waitFor(() => expect(words(element)).toContain('Image Deleted'));
    press('Remove', element);
    await vi.waitFor(() => expect(host.said).toEqual(['file-1']));
    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual(['HEAD /uploads/portrait.webp', 'DELETE /api/v1/images/file-1']);
    await settled();
    expect(words(element)).not.toContain('Image Deleted');
    expect(element.querySelector('img')).toBeNull();
  });

  it('that only failed to load is not called deleted, and can be tried again', async () => {
    vi.stubGlobal('fetch', routedFetch({ 'HEAD /uploads/portrait.webp': {} }).fetchImpl);
    const { element, settled } = await show({ tool: 'doc_write_file', success: true, result: 'Saved' }, { attachments: [PICTURE] });
    element.querySelector('img')!.dispatchEvent(new Event('error'));
    await vi.waitFor(() => expect(words(element)).toContain('Image Not Loaded'));
    expect(words(element)).not.toContain('Remove');
    press('Try again', element);
    await settled();
    expect(element.querySelector('img')).not.toBeNull();
  });

  /** A generated picture's card with its response opened, where its thumbnail is. */
  async function showGenerated() {
    const shown = await show({ tool: 'generate_image', success: true, result: 'Painted.' }, { attachments: [PICTURE] });
    [...shown.element.querySelectorAll('button')].find((one) => words(one).endsWith('Tool Response'))!.click();
    await shown.settled();
    return shown;
  }

  it('just generated, that only failed to load, can be tried again', async () => {
    vi.stubGlobal('fetch', routedFetch({ 'HEAD /uploads/portrait.webp': {} }).fetchImpl);
    const { element, settled } = await showGenerated();
    element.querySelector('img')!.dispatchEvent(new Event('error'));
    await vi.waitFor(() => expect(words(element)).toContain('Image Not Loaded'));
    expect(element.querySelector('img')).toBeNull();
    expect(words(element)).not.toContain('Remove');
    press('Try again', element);
    await settled();
    expect(element.querySelector('img[alt="portrait.webp"]')).not.toBeNull();
    expect(words(element)).not.toContain('Image Not Loaded');
  });

  it('just generated, whose file is gone, can be let go of, and the response stays', async () => {
    const { fetchImpl, requests } = routedFetch({ 'DELETE /api/v1/images/file-1': {} });
    vi.stubGlobal('fetch', fetchImpl);
    const { element, host, settled } = await showGenerated();
    element.querySelector('img')!.dispatchEvent(new Event('error'));
    await vi.waitFor(() => expect(words(element)).toContain('Image Deleted'));
    press('Remove', element);
    await vi.waitFor(() => expect(host.said).toEqual(['file-1']));
    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual(['HEAD /uploads/portrait.webp', 'DELETE /api/v1/images/file-1']);
    await settled();
    expect(words(element)).not.toContain('Image Deleted');
    expect(element.querySelector('img')).toBeNull();
    expect(element.querySelector('pre')?.textContent).toBe('Painted.');
  });
});

@Component({
  selector: 'qt-tooled-salon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageRow, SalonToolMessage],
  template: `@for (line of session.renderMessages(); track line.id) {
    @if (line.role === 'TOOL') { <qt-salon-tool-message [message]="line" /> } @else { <qt-message-row [message]="line" /> }
  }`,
  providers: [...SALON_PROVIDERS, ...SALON_PIECE_PROVIDERS],
})
class TooledSalon {
  readonly session = connectSession();
}

describe('in the transcript', () => {
  it('a character’s call sits in its bubble; the operator’s stands alone under their name', async () => {
    new SalonServer([
      message('m-1', 'ASSISTANT', 'Let me look.'),
      message('t-1', 'TOOL', JSON.stringify({ tool: 'search', success: true, result: 'Found.' }), { participantId: null }),
      message('t-2', 'TOOL', JSON.stringify({ tool: 'rng', success: true, initiatedBy: 'user', operatorName: 'Ada Thimble', result: '4' }), { participantId: null }),
    ]);
    const { element, until } = await openSalon(TooledSalon);
    await until(() => expect(element.querySelectorAll('.qt-chat-tool-call')).toHaveLength(2));
    const bubble = element.querySelector('[data-message-id="m-1"]')!;
    expect(words(bubble)).toContain('Search Success');
    const alone = element.querySelector('.qt-chat-message-row-tool')!;
    expect(words(alone)).toContain('Ada Thimble ran rng');
    expect(() => button(alone, 'Copy response')).not.toThrow();
  });

  it('a refused picture is put to the uncensored desk', async () => {
    const RETRY = `POST /api/v1/chats/${CHAT_ID}?action=retry-image-uncensored`;
    const server = new SalonServer([message('t-1', 'TOOL', JSON.stringify({ tool: 'generate_image', success: false, result: 'Refused.' }), { participantId: null })], {}, { [RETRY]: {} });
    const { element, until } = await openSalon(TooledSalon);
    await until(() => press('Try uncensored', element));
    await until(() => expect(server.asked('POST', RETRY.slice(5)).map((asked) => asked.body)).toEqual([{ toolMessageId: 't-1' }]));
  });

  it('is not offered that desk in a chat that is Locked', async () => {
    new SalonServer([message('t-1', 'TOOL', JSON.stringify({ tool: 'generate_image', success: false, result: 'Refused.' }), { participantId: null })], { conciergeMode: 'locked' } as object);
    const { element, until } = await openSalon(TooledSalon);
    await until(() => expect(words(element)).toContain('Refused.'));
    expect(words(element)).not.toContain('Try uncensored');
  });
});
