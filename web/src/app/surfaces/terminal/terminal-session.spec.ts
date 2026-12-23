import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearBody, mount } from '../../testing/dom';
import { FakeWebSocket } from '../../testing/fake-web-socket';
import { injectTerminalSession } from './terminal-session';
import { closeWith, sessionMeta } from './testing';

@Component({ selector: 'qt-session-host', changeDetection: ChangeDetectionStrategy.OnPush, template: '' })
class Host {
  readonly id = signal('pty-1');
  readonly session = injectTerminalSession(this.id);
}

function start() {
  const { fixture } = mount(Host);
  return { fixture, host: fixture.componentInstance, session: fixture.componentInstance.session };
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeWebSocket.reset();
  vi.stubGlobal('WebSocket', FakeWebSocket);
});
afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('injectTerminalSession', () => {
  it('connects to this server, and sends only while the socket is open', () => {
    const { session } = start();
    const socket = FakeWebSocket.last;
    expect(socket.url).toBe(`ws://${window.location.host}/api/v1/terminals/pty-1/stream`);
    expect(session.state()).toBe('connecting');
    session.send('early');
    expect(socket.sent).toEqual([]);

    socket.open();
    expect(session.state()).toBe('live');
    session.send('ls\r');
    session.resize(100, 30);
    expect(socket.sent.map((sent) => JSON.parse(sent))).toEqual([
      { type: 'input', data: 'ls\r' },
      { type: 'resize', cols: 100, rows: 30 },
    ]);
  });

  it('keeps output for a listener that comes later', () => {
    const { session } = start();
    FakeWebSocket.last.open();
    FakeWebSocket.last.receive({ type: 'output', data: 'one ' });
    const heard: string[] = [];
    const stop = session.onData((chunk) => heard.push(chunk));
    FakeWebSocket.last.receive({ type: 'output', data: 'two' });
    stop();
    FakeWebSocket.last.receive({ type: 'output', data: 'three' });
    expect(heard).toEqual(['one ', 'two']);
  });

  it('pings every thirty seconds while connected', () => {
    start();
    FakeWebSocket.last.open();
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.last.sent).toEqual([JSON.stringify({ type: 'ping' }), JSON.stringify({ type: 'ping' })]);
  });

  it('keeps the exit when the close that follows reads as an error', () => {
    const { session } = start();
    FakeWebSocket.last.open();
    FakeWebSocket.last.receive(sessionMeta());
    expect(session.meta()?.shell).toBe('/bin/quillsh');
    FakeWebSocket.last.receive({ type: 'exit', code: 4, signal: null });
    expect(session.state()).toBe('exited');
    closeWith(FakeWebSocket.last, 1000);
    expect(session.state()).toBe('error');
    expect(session.exitInfo()).toEqual({ code: 4, signal: undefined });
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.sockets).toHaveLength(1);
  });

  it('connects again after a dropped connection, three times, waiting longer each time', () => {
    const { session } = start();
    for (const [wait, count] of [[2_000, 2], [4_000, 3], [6_000, 4]] as const) {
      closeWith(FakeWebSocket.last, 1006);
      vi.advanceTimersByTime(wait - 1);
      expect(FakeWebSocket.sockets).toHaveLength(count - 1);
      vi.advanceTimersByTime(1);
      expect(FakeWebSocket.sockets).toHaveLength(count);
    }
    closeWith(FakeWebSocket.last, 1006);
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.sockets).toHaveLength(4);
    expect(session.state()).toBe('error');
  });

  it('does not connect again when the server refuses it', () => {
    const { session } = start();
    closeWith(FakeWebSocket.last, 1008);
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.sockets).toHaveLength(1);
    expect(session.state()).toBe('error');
  });

  it('passes on word of a new chat message', () => {
    const heard: unknown[] = [];
    const listen = (event: Event) => heard.push((event as CustomEvent).detail);
    window.addEventListener('quilltap:chat-update', listen);
    start();
    FakeWebSocket.last.receive({ type: 'chat-update', chatId: 'chat-1', reason: 'ariel-terminal-output' });
    window.removeEventListener('quilltap:chat-update', listen);
    expect(heard).toEqual([{ chatId: 'chat-1', reason: 'ariel-terminal-output' }]);
  });

  it('moves to another session, and lets go when it is destroyed', () => {
    const { fixture, host } = start();
    const first = FakeWebSocket.last;
    host.id.set('pty-2');
    fixture.detectChanges();
    expect(first.readyState).toBe(FakeWebSocket.CLOSED);
    expect(FakeWebSocket.last.url).toContain('/pty-2/');
    fixture.destroy();
    expect(FakeWebSocket.last.readyState).toBe(FakeWebSocket.CLOSED);
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.sockets).toHaveLength(2);
  });
});
