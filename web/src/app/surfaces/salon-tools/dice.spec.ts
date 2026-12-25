import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PendingToolCall } from '@/lib/ui/salon/stream-helpers';

import { clearBody, mount, pressKey, pressMouse, settle } from '../../testing/dom';
import { SALON_PROVIDERS } from '../salon/salon-session';
import { CHAT_ID, SalonServer, button, connectSession, openSalon } from '../salon/testing';
import { SalonDice } from './dice';
import { PendingToolCalls } from './pending-tool-calls';
import { fill, press, words } from './testing';

const ROLL = `POST /api/v1/chats/${CHAT_ID}?action=rng`;
const answer = { preview: true, result: { summary: '2d6 = 7', formattedText: '3 + 4', requestPrompt: 'Roll 2d6', arguments: { type: 6, rolls: 2 } } };

@Component({
  selector: 'qt-diced-salon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SalonDice],
  template: `<qt-salon-dice [chosen]="chosen" />`,
  providers: SALON_PROVIDERS,
})
class DicedSalon {
  readonly session = connectSession();
  readonly chosen = vi.fn();
}

async function open(answers: Record<string, unknown> = { [ROLL]: answer }) {
  const server = new SalonServer([], {}, answers);
  const salon = await openSalon(DicedSalon);
  press('Random number generator', salon.element);
  await salon.until(() => expect(salon.element.querySelector('[role="group"]')).not.toBeNull());
  return { ...salon, server };
}

afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the dice', () => {
  it('are rolled at once, as many as asked, and wait in the composer', async () => {
    const { element, host, server, session, until } = await open();
    expect(button(element, 'Decrease d6 count').disabled).toBe(true);
    press('Increase d6 count', element);
    await until(() => expect(() => button(element, 'Roll 2d6')).not.toThrow());
    press('Roll 2d6', element);
    await until(() => expect(session.composer.pendingToolResults()).toMatchObject([{ summary: '2d6 = 7', formattedResult: '3 + 4' }]));
    expect(server.asked('POST', `/api/v1/chats/${CHAT_ID}?action=rng`)[0].body).toEqual({ type: 6, rolls: 2, preview: true });
    await until(() => expect(element.querySelector('[role="group"]')).toBeNull());
    expect(host.chosen).toHaveBeenCalledTimes(1);
  });

  it('of any size are asked for, within reason', async () => {
    const { element, server, until } = await open();
    const rolls = () => server.asked('POST', `/api/v1/chats/${CHAT_ID}?action=rng`);
    press('Custom Roll', element);
    await until(() => expect(element.querySelector('[aria-label="Sides per die"]')).not.toBeNull());
    fill(element.querySelector('[aria-label="Sides per die"]'), '1');
    await until(() => expect(() => button(element, 'Roll 1d1')).not.toThrow());
    press('Roll 1d1', element);
    await until(() => expect(words(element)).toContain('Sides must be between 2 and 1000'));
    expect(rolls()).toEqual([]);
    fill(element.querySelector('[aria-label="Sides per die"]'), '12');
    fill(element.querySelector('[aria-label="Number of rolls"]'), '3');
    await until(() => expect(() => button(element, 'Roll 3d12')).not.toThrow());
    press('Roll 3d12', element);
    await until(() => expect(rolls()[0]?.body).toEqual({ type: 12, rolls: 3, preview: true }));
  });

  it('that would not roll say why, among the rolls', async () => {
    const { element, session, until } = await open({ [ROLL]: () => new Response('{"error":"The cup is empty."}', { status: 400 }) });
    press('Flip Coin', element);
    await until(() => expect(words(element)).toContain('The cup is empty.'));
    expect(session.composer.pendingToolResults()).toEqual([]);
  });

  it('are a group the button discloses, never a menu, which may not hold fields', async () => {
    const { element, until } = await open();
    const toggle = button(element, 'Random number generator');
    expect(element.querySelector('[role^="menu"]')).toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.hasAttribute('aria-haspopup')).toBe(false);
    expect(document.getElementById(toggle.getAttribute('aria-controls')!)?.getAttribute('aria-label')).toBe('Dice to roll');
    button(element, 'Custom Roll').focus();
    pressKey('Escape', document.activeElement!);
    await until(() => expect(element.querySelector('[role="group"]')).toBeNull());
    expect(document.activeElement).toBe(toggle);
    expect(toggle.hasAttribute('aria-controls')).toBe(false);
  });

  it('are put away by a press elsewhere', async () => {
    const { element, until } = await open();
    pressMouse(document.body);
    await until(() => expect(element.querySelector('[role="group"]')).toBeNull());
  });
});

@Component({
  selector: 'qt-pending-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PendingToolCalls],
  template: `<qt-pending-tool-calls [calls]="calls()" [beforeProse]="true" />`,
})
class PendingHost {
  readonly calls = signal<PendingToolCall[]>([]);
}

describe('the calls of a reply still arriving', () => {
  it('are open while one is under way, then say how they ended', async () => {
    const { fixture, element } = mount(PendingHost);
    const set = async (...status: PendingToolCall['status'][]) => {
      fixture.componentInstance.calls.set(status.map((one, at) => ({ id: `${at}`, name: at ? 'rng' : 'search_web', status: one, arguments: { query: 'tea' } })));
      await settle(fixture);
    };
    expect(element.querySelector('details')).toBeNull();
    await set('pending', 'success');
    expect(element.querySelector('details')!.open).toBe(true);
    expect(element.querySelector('.qt-chat-message-tools-before-prose')).not.toBeNull();
    expect(words(element.querySelector('summary')!)).toBe('Web Search, rng');
    expect(words(element)).toContain('search_web (query: tea)');
    await set('success', 'success');
    expect(element.querySelector('details')!.open).toBe(false);
    expect(words(element.querySelector('summary')!)).toContain('Complete');
    await set('success', 'error');
    expect(words(element.querySelector('summary')!)).toContain('Error');
  });
});
