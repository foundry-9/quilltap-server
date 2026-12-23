/**
 * The components a Salon shows a terminal with: the embed, the Call Board's
 * launcher, the pane, the picker and the tab's portal host. The counterpart of
 * `TerminalDialogLauncher.test.tsx` and `useTerminalEmbedControls.test.tsx`.
 */

import { ChangeDetectionStrategy, Component, signal, type Provider } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TerminalSessionMeta } from '@/lib/ui/terminal/mode-api';

import { byText, clearBody, mount, settle } from '../../testing/dom';
import { FakeWebSocket } from '../../testing/fake-web-socket';
import { jsonResponse, routedFetch } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { WorkspacePortals, WorkspaceTabRef, portalKey } from '../../workspace/workspace-tab';
import { WorkspaceService } from '../../workspace/workspace.service';
import { TerminalDialogLauncher } from './terminal-dialog-launcher';
import { TerminalEmbed } from './terminal-embed';
import { TerminalMode } from './terminal-mode';
import { TerminalPane } from './terminal-pane';
import { TerminalSessionPicker } from './terminal-session-picker';
import { TerminalView } from './terminal-view';
import { FakeResizeObserver, closeWith, fakeXterm, sessionMeta, socketsOf } from './testing';

const inPane = signal(false);
const openTab = vi.fn();
const error = vi.fn();
let exits: unknown[] = [];
const onExited = (event: Event) => exits.push((event as CustomEvent).detail);

const salon = (): Provider[] => [
  fakeXterm(),
  { provide: ToastService, useValue: { error } },
  { provide: WorkspaceService, useValue: { openTab } },
  { provide: WorkspaceTabRef, useValue: { id: 'salon-tab', tab: signal({ id: 'salon-tab', kind: 'terminal', title: '', payload: { chatId: 'chat-1' } }), visible: signal(true) } },
  { provide: TerminalMode, useValue: { shows: () => inPane() } },
];
const button = (name: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
const terminals = () => document.querySelectorAll('qt-terminal').length;

beforeEach(() => {
  inPane.set(false);
  exits = [];
  FakeWebSocket.reset();
  localStorage.clear();
  vi.stubGlobal('WebSocket', FakeWebSocket);
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  window.addEventListener('quilltap:terminal-exited', onExited);
});
afterEach(() => {
  window.removeEventListener('quilltap:terminal-exited', onExited);
  clearBody();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

@Component({ selector: 'qt-embed-host', changeDetection: ChangeDetectionStrategy.OnPush, imports: [TerminalEmbed], template: `<qt-terminal-embed sessionId="pty-1" chatId="chat-1" />` })
class EmbedHost {}

describe('TerminalEmbed', () => {
  async function draw() {
    const { fixture, element } = mount(EmbedHost, salon());
    await settle(fixture);
    return { fixture, element };
  }

  it('is titled by the shell, and holds a live terminal', async () => {
    const { fixture, element } = await draw();
    expect(element.querySelector('h3')!.textContent).toBe('Terminal');
    socketsOf('pty-1')[0].receive(sessionMeta());
    await settle(fixture);
    expect(element.querySelector('h3')!.textContent).toBe('Terminal — /bin/quillsh');
    expect(terminals()).toBe(1);
  });

  it('folds, and is folded when drawn again', async () => {
    const { fixture } = await draw();
    button('Collapse')!.click();
    await settle(fixture);
    expect(terminals()).toBe(0);
    expect(localStorage.getItem('terminalEmbed:pty-1:collapsed')).toBe('true');
    clearBody();
    await draw();
    expect(button('Expand')).not.toBeNull();
    expect(terminals()).toBe(0);
  });

  it('draws no second terminal while the pane shows the session', async () => {
    inPane.set(true);
    await draw();
    expect(terminals()).toBe(0);
    expect(byText('Showing in Terminal Mode pane.')).toBeTruthy();
    expect(byText('Go to pane →').title).toBe('Focus the Terminal Mode pane');
  });

  it('pops out into a tab that belongs to the chat', async () => {
    await draw();
    button('Pop out the terminal')!.click();
    expect(openTab).toHaveBeenCalledWith('terminal', { chatId: 'chat-1', sessionId: 'pty-1' }, { parentTabId: 'salon-tab' });
  });

  it('ends the shell, and says so when it could not', async () => {
    const { fetchImpl, requests } = routedFetch({ 'POST /api/v1/terminals/pty-1?action=kill': () => jsonResponse({ error: 'No.' }, 500) });
    vi.stubGlobal('fetch', fetchImpl);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await draw();
    button('Kill the terminal session')!.click();
    await vi.waitFor(() => expect(error).toHaveBeenCalledWith('Failed to terminate session'));
    expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual(['POST /api/v1/terminals/pty-1?action=kill']);
    log.mockRestore();
  });

  it('reports the exit once when the close arrives with it as an error', async () => {
    const { fixture } = await draw();
    const [socket] = socketsOf('pty-1');
    socket.receive({ type: 'exit', code: 0, signal: null });
    closeWith(socket, 1000);
    await settle(fixture);
    await settle(fixture);
    expect(exits).toEqual([{ chatId: 'chat-1', sessionId: 'pty-1' }]);
    expect(button('Kill the terminal session')).toBeNull();
  });

  it('does not report a connection error with no exit as an exit', async () => {
    const { fixture } = await draw();
    closeWith(socketsOf('pty-1')[0], 1008);
    await settle(fixture);
    expect(exits).toEqual([]);
    expect(button('Kill the terminal session')).not.toBeNull();
  });
});

@Component({ selector: 'qt-launcher-host', changeDetection: ChangeDetectionStrategy.OnPush, imports: [TerminalDialogLauncher], template: `<qt-terminal-dialog-launcher sessionId="pty-1" chatId="chat-1" />` })
class LauncherHost {}

describe('TerminalDialogLauncher', () => {
  it('mounts no terminal until its dialog opens, and none after it closes', async () => {
    const { fixture } = mount(LauncherHost, salon());
    await settle(fixture);
    expect(byText('Reaching the session…')).toBeTruthy();
    socketsOf('pty-1')[0].open();
    await settle(fixture);
    expect(byText('The session is running.')).toBeTruthy();
    expect(terminals()).toBe(0);

    byText('Open the terminal').click();
    await settle(fixture);
    expect(document.querySelector('[role="dialog"]')!.className).toContain('qt-call-board-dialog');
    expect(terminals()).toBe(1);

    button('Close')!.click();
    await settle(fixture);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(terminals()).toBe(0);
  });

  it('goes to the pane when the session is already showing there', async () => {
    inPane.set(true);
    const { fixture, element } = mount(LauncherHost, salon());
    const pane = document.createElement('div');
    pane.className = 'qt-doc-pane';
    pane.innerHTML = '<textarea class="xterm-helper-textarea"></textarea>';
    document.body.appendChild(pane);
    await settle(fixture);
    expect(element.textContent).not.toContain('Open the terminal');
    byText('Go to the terminal pane').click();
    expect(document.activeElement).toBe(pane.firstElementChild);
    expect(terminals()).toBe(0);
  });
});

const hidden = vi.fn();
const killed = vi.fn();
const toggled = vi.fn();

@Component({
  selector: 'qt-pane-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TerminalPane],
  template: `<qt-terminal-pane sessionId="pty-1" [mode]="mode()" (toggleFocusMode)="toggled()" (hidePane)="hidden()" (kill)="killed()" />`,
})
class PaneHost {
  readonly mode = signal<'split' | 'focus'>('split');
  readonly hidden = hidden;
  readonly killed = killed;
  readonly toggled = toggled;
}

describe('TerminalPane', () => {
  it('is titled by the shell and its label', async () => {
    const { fixture, element } = mount(PaneHost, salon());
    socketsOf('pty-1')[0].receive(sessionMeta('/bin/quillsh', 'The back room'));
    await settle(fixture);
    expect(element.querySelector('.qt-doc-title')!.textContent).toBe('Terminal — /bin/quillsh (The back room)');
  });

  it('maximizes and hides', async () => {
    const { fixture } = mount(PaneHost, salon());
    button('Maximize terminal')!.click();
    expect(toggled).toHaveBeenCalledTimes(1);
    fixture.componentInstance.mode.set('focus');
    await settle(fixture);
    expect(button('Restore split layout')!.title).toBe('Restore split layout');
    button('Close terminal pane')!.click();
    expect(hidden).toHaveBeenCalledTimes(1);
  });

  it('kills on the second click, and forgets the first after four seconds', () => {
    vi.useFakeTimers();
    const { fixture } = mount(PaneHost, salon());
    const asked = 'Click again to confirm: kill terminal and close pane';
    button('Kill terminal and close pane')!.click();
    fixture.detectChanges();
    expect(button(asked)!.className).not.toContain('opacity-70');
    vi.advanceTimersByTime(4_000);
    fixture.detectChanges();
    expect(killed).not.toHaveBeenCalled();

    button('Kill terminal and close pane')!.click();
    fixture.detectChanges();
    button(asked)!.click();
    expect(killed).toHaveBeenCalledTimes(1);
  });
});

const attached = vi.fn();
const spawned = vi.fn();

@Component({
  selector: 'qt-picker-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TerminalSessionPicker],
  template: `<qt-terminal-session-picker [open]="true" [sessions]="sessions" (attach)="attached($event)" (spawnNew)="spawned()" />`,
})
class PickerHost {
  readonly sessions: TerminalSessionMeta[] = [
    { id: 'pty-1', chatId: 'chat-1', shell: '/bin/quillsh', cwd: '/tmp/a', startedAt: '2026-12-01T10:00:00.000Z' },
    { id: 'pty-2', chatId: 'chat-1', shell: '/bin/quillsh', cwd: '/tmp/b', label: 'The back room', startedAt: '2026-12-01T10:00:00.000Z' },
  ];
  readonly attached = attached;
  readonly spawned = spawned;
}

describe('TerminalSessionPicker', () => {
  it('lists the running sessions and a new one', async () => {
    const { fixture } = mount(PickerHost);
    await settle(fixture);
    const rows = [...document.querySelectorAll('li')].map((row) => row.textContent!.replace(/\s+/g, ' ').trim());
    const started = `Started ${new Date('2026-12-01T10:00:00.000Z').toLocaleString()}`.replace(/\s+/g, ' ');
    expect(rows).toEqual([`Terminal — /bin/quillsh/tmp/a${started}`, `The back room/tmp/b${started}`, 'New terminal']);
    byText('The back room').click();
    expect(attached).toHaveBeenCalledWith('pty-2');
    byText('New terminal').click();
    expect(spawned).toHaveBeenCalledTimes(1);
  });
});

@Component({ selector: 'qt-view-host', changeDetection: ChangeDetectionStrategy.OnPush, imports: [TerminalView], template: `<qt-terminal-view />` })
class ViewHost {}

describe('TerminalView', () => {
  it("registers the place its chat's Salon draws the terminal in, and takes it back when the tab closes", async () => {
    const { fixture, element } = mount(ViewHost, salon());
    await settle(fixture);
    const portals = fixture.debugElement.injector.get(WorkspacePortals);
    const key = portalKey('terminal', 'chat-1');
    expect(portals.nodes()[key]).toBe(element.querySelector('.qt-tab-portal-host > .qt-tab-portal-mount'));
    fixture.destroy();
    expect(portals.nodes()[key]).toBeUndefined();
  });
});
