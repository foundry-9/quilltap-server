import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearBody, mount, settle } from '../../testing/dom';
import { jsonResponse, routedFetch, type RouteAnswer } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { TerminalMode, type TerminalModeChat } from './terminal-mode';

const row = (id: string, more: object = {}) => ({ id, chatId: 'chat-1', shell: '/bin/quillsh', cwd: '/tmp', startedAt: '2026-12-01T10:00:00.000Z', exitedAt: null, ...more });
const fetchChat = vi.fn();

@Component({ selector: 'qt-mode-host', changeDetection: ChangeDetectionStrategy.OnPush, template: '', providers: [TerminalMode] })
class Host {
  readonly chat = signal<TerminalModeChat | null>(null);
  readonly mode = inject(TerminalMode);
  constructor() {
    this.mode.connect({ chatId: () => 'chat-1', chat: this.chat, fetchChat });
  }
}

async function start(routes: Record<string, RouteAnswer>, chat: TerminalModeChat = {}) {
  const { fetchImpl, requests } = routedFetch({ 'PUT /api/v1/chats/chat-1': {}, ...routes });
  vi.stubGlobal('fetch', fetchImpl);
  const error = vi.fn();
  const { fixture } = mount(Host, [{ provide: ToastService, useValue: { error } }]);
  fixture.componentInstance.chat.set(chat);
  await settle(fixture);
  const saved = () => requests.filter((request) => request.method === 'PUT').map((request) => (request.body as { chat: object }).chat);
  return { fixture, host: fixture.componentInstance, mode: fixture.componentInstance.mode, error, requests, saved };
}

const answered = (condition: () => void) => vi.waitFor(condition);

afterEach(() => {
  clearBody();
  fetchChat.mockReset();
  vi.unstubAllGlobals();
});

describe('TerminalMode', () => {
  it('takes the pane from the chat when its session is running', async () => {
    const { mode, saved } = await start({ 'GET /api/v1/terminals/pty-1': { session: row('pty-1'), ringBuffer: '' } }, { terminalMode: 'focus', activeTerminalSessionId: 'pty-1', rightPaneVerticalSplit: 35 });
    await answered(() => expect(mode.terminalMode()).toBe('focus'));
    expect(mode.shows('pty-1')).toBe(true);
    expect(mode.shows('pty-2')).toBe(false);
    expect(mode.rightPaneVerticalSplit()).toBe(35);
    expect(saved()).toEqual([]);
  });

  it('does not return to a pane whose session has died', async () => {
    const { mode, saved } = await start({ 'GET /api/v1/terminals/pty-1': { session: row('pty-1', { exitedAt: '2026-12-01T11:00:00.000Z' }), ringBuffer: null } }, { terminalMode: 'split', activeTerminalSessionId: 'pty-1' });
    await answered(() => expect(saved()).toEqual([{ terminalMode: 'normal', activeTerminalSessionId: null }]));
    expect(mode.terminalMode()).toBe('normal');
    expect(mode.activeTerminalSessionId()).toBeNull();
  });

  it('starts a session when the chat has none running, and reads the chat again', async () => {
    const { mode, requests, saved } = await start({
      'GET /api/v1/terminals?chatId=chat-1': { sessions: [row('old', { live: false })] },
      'POST /api/v1/terminals': { session: row('pty-9') },
    });
    await mode.requestOpen();
    expect(mode.showTerminalPicker()).toBe(false);
    expect(requests.find((request) => request.method === 'POST')?.body).toEqual({ chatId: 'chat-1' });
    expect(mode.shows('pty-9')).toBe(true);
    expect(saved()).toEqual([{ terminalMode: 'split', activeTerminalSessionId: 'pty-9' }]);
    expect(fetchChat).toHaveBeenCalledTimes(1);
  });

  it('offers the sessions that are running, and attaches the one chosen', async () => {
    const { mode, requests } = await start({
      'GET /api/v1/terminals?chatId=chat-1': { sessions: [row('pty-2', { live: true }), row('old', { live: false })] },
      'GET /api/v1/terminals/pty-2': { session: row('pty-2'), ringBuffer: '' },
    });
    await mode.requestOpen();
    expect(mode.showTerminalPicker()).toBe(true);
    expect(mode.pickerSessions().map((session) => session.id)).toEqual(['pty-2']);
    await mode.attachExistingSession('pty-2');
    expect(mode.showTerminalPicker()).toBe(false);
    expect(mode.shows('pty-2')).toBe(true);
    expect(requests.some((request) => request.method === 'POST')).toBe(false);
  });

  it('hides the pane and comes back to the same session, though a stale chat is handed back', async () => {
    const { host, fixture, mode, saved } = await start({ 'GET /api/v1/terminals/pty-1': { session: row('pty-1'), ringBuffer: '' } }, { terminalMode: 'split', activeTerminalSessionId: 'pty-1' });
    await answered(() => expect(mode.shows('pty-1')).toBe(true));
    await mode.hidePane();
    expect(saved()).toEqual([{ terminalMode: 'normal' }]);
    host.chat.set({ terminalMode: 'split', activeTerminalSessionId: 'pty-1' });
    await settle(fixture);
    expect(mode.terminalMode()).toBe('normal');
    expect(mode.activeTerminalSessionId()).toBe('pty-1');
    await mode.requestOpen();
    expect(mode.shows('pty-1')).toBe(true);
  });

  it('ends the shell and closes the pane, and says when it could not', async () => {
    const { mode, requests, error } = await start(
      { 'GET /api/v1/terminals/pty-1': { session: row('pty-1'), ringBuffer: '' }, 'POST /api/v1/terminals/pty-1?action=kill': () => jsonResponse({}, 500) },
      { terminalMode: 'split', activeTerminalSessionId: 'pty-1' },
    );
    await answered(() => expect(mode.shows('pty-1')).toBe(true));
    await mode.killTerminal();
    expect(mode.activeTerminalSessionId()).toBeNull();
    expect(requests.at(-1)?.url).toBe('/api/v1/terminals/pty-1?action=kill');
    expect(error).toHaveBeenCalledWith('Failed to terminate session');
  });

  it('says when a session has already exited, and when one could not be started', async () => {
    const { mode, error } = await start({ 'POST /api/v1/terminals': () => jsonResponse({}, 500) });
    await mode.attachExistingSession('gone');
    expect(error).toHaveBeenLastCalledWith('That terminal session has already exited.');
    await mode.spawnNewSession();
    expect(error).toHaveBeenLastCalledWith('Failed to spawn terminal session');
    expect(mode.terminalMode()).toBe('normal');
  });

  it('empties the pane when its session ends, and only its own', async () => {
    const { mode } = await start({ 'GET /api/v1/terminals/pty-1': { session: row('pty-1'), ringBuffer: '' } }, { terminalMode: 'split', activeTerminalSessionId: 'pty-1' });
    await answered(() => expect(mode.shows('pty-1')).toBe(true));
    const end = (chatId: string, sessionId: string) => window.dispatchEvent(new CustomEvent('quilltap:terminal-exited', { detail: { chatId, sessionId } }));
    end('chat-1', 'pty-2');
    end('chat-2', 'pty-1');
    expect(mode.shows('pty-1')).toBe(true);
    end('chat-1', 'pty-1');
    expect(mode.activeTerminalSessionId()).toBeNull();
  });

  it('keeps the divider between a fifth and four fifths, and switches to full width and back', async () => {
    const { mode, saved } = await start({});
    mode.setRightPaneVerticalSplit(4.4);
    expect(mode.rightPaneVerticalSplit()).toBe(20);
    mode.setRightPaneVerticalSplit(99);
    expect(mode.rightPaneVerticalSplit()).toBe(80);
    mode.toggleFocusMode();
    expect(mode.terminalMode()).toBe('focus');
    mode.toggleFocusMode();
    expect(mode.terminalMode()).toBe('split');
    await answered(() => expect(saved()).toHaveLength(4));
  });
});
