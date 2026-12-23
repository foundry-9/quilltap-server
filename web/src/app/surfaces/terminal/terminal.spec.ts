import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearBody, mount, settle } from '../../testing/dom';
import { FakeWebSocket } from '../../testing/fake-web-socket';
import { Terminal } from './terminal';
import { FakeResizeObserver, FakeXterm, closeWith, fakeXterm } from './testing';

@Component({
  selector: 'qt-terminal-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Terminal],
  template: `@if (shown()) { <qt-terminal sessionId="pty-1" /> }`,
})
class Host {
  readonly shown = signal(true);
}

async function draw() {
  const mounted = mount(Host, [fakeXterm()]);
  await settle(mounted.fixture);
  return { ...mounted, term: FakeXterm.made[0], socket: FakeWebSocket.last };
}

const sizes = (socket: FakeWebSocket) => socket.sent.map((sent) => JSON.parse(sent)).filter((message) => message.type === 'resize');

beforeEach(() => {
  FakeWebSocket.reset();
  FakeResizeObserver.made = [];
  vi.stubGlobal('WebSocket', FakeWebSocket);
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
});
afterEach(() => {
  clearBody();
  document.documentElement.removeAttribute('style');
  vi.unstubAllGlobals();
});

describe('Terminal', () => {
  it('fills its place on the terminal surface, in the colours of the theme', async () => {
    document.documentElement.style.setProperty('--qt-terminal-bg', '#101820');
    const { element, term } = await draw();
    expect(element.querySelector('.qt-terminal-surface')!.className).toBe('block relative qt-terminal-surface h-full w-full');
    expect(term.options).toMatchObject({ rows: 24, cols: 80, fontSize: 13, scrollback: 1000, theme: { background: '#101820', foreground: '#000000' } });
    expect((term.options['theme'] as object)).toHaveProperty('cursorAccent', undefined);
  });

  it('shows the output and sends what is typed', async () => {
    const { term, socket } = await draw();
    socket.open();
    socket.receive({ type: 'output', data: '$ ' });
    expect(term.written).toBe('$ ');
    term.type('ls');
    expect(socket.sent).toContain(JSON.stringify({ type: 'input', data: 'ls' }));
  });

  it('tells the shell its size and takes the caret once connected, and again when resized', async () => {
    const { fixture, term, socket } = await draw();
    const before = term.focused;
    socket.open();
    await settle(fixture);
    expect(sizes(socket)).toEqual([{ type: 'resize', cols: 80, rows: 24 }]);
    expect(term.focused).toBe(before + 1);
    term.cols = 120;
    FakeResizeObserver.made[0].notify();
    expect(sizes(socket).at(-1)).toEqual({ type: 'resize', cols: 120, rows: 24 });
  });

  it('says that the session ended, once, and takes no more typing', async () => {
    const { fixture, term, socket } = await draw();
    socket.open();
    socket.receive({ type: 'exit', code: 3, signal: null });
    closeWith(socket, 1000);
    await settle(fixture);
    await settle(fixture);
    expect(term.written).toBe('\r\n[session ended — exit code 3]\r\n');
    expect(term.textarea.disabled).toBe(true);
  });

  it('names the signal that ended it', async () => {
    const { fixture, term, socket } = await draw();
    socket.receive({ type: 'exit', code: -1, signal: 'session_not_found' });
    await settle(fixture);
    expect(term.written).toBe('\r\n[session ended — signal session_not_found]\r\n');
  });

  it('keeps every key for the shell but F6', async () => {
    const { term } = await draw();
    expect(term.onKey(new KeyboardEvent('keydown', { key: 'Tab' }))).toBe(true);
    const f6 = new KeyboardEvent('keydown', { key: 'F6', cancelable: true });
    expect(term.onKey(f6)).toBe(false);
    expect(f6.defaultPrevented).toBe(true);
  });

  it('is taken down with its socket', async () => {
    const { fixture, term, socket } = await draw();
    fixture.componentInstance.shown.set(false);
    await settle(fixture);
    expect(term.disposed).toBe(true);
    expect(FakeResizeObserver.made[0].connected).toBe(false);
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
  });
});
