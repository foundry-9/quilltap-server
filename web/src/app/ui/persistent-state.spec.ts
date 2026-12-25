import { ChangeDetectionStrategy, Component, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { clearBody, mount, settle } from '../testing/dom';
import { booleanCodec, persistentState, type PersistentStateCodec } from './persistent-state';

const listCodec: PersistentStateCodec<string[]> = {
  parse: (raw: string) => {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as string[]) : undefined;
  },
  serialize: (value: string[]) => JSON.stringify(value),
};

/** A panel that remembers whether it is open, the way a surface would. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button type="button" [attr.aria-expanded]="open()" (click)="open.set(!open())">Details</button>
  `,
})
class Panel {
  readonly open = persistentState('qt.test.flag', false, booleanCodec);
}

describe('persistentState', () => {
  beforeEach(() => window.localStorage.clear());

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearBody();
  });

  /** The signal, made in an injection context, with its first write-back done. */
  function make<T>(key: string, initial: T, codec: PersistentStateCodec<T>): WritableSignal<T> {
    const value = TestBed.runInInjectionContext(() => persistentState(key, initial, codec));
    TestBed.tick();
    return value;
  }

  it('starts from the stored value', () => {
    window.localStorage.setItem('qt.test.flag', 'true');
    expect(make('qt.test.flag', false, booleanCodec)()).toBe(true);
  });

  it('keeps the initial value when nothing is stored, and writes it back', () => {
    const value = make('qt.test.flag', false, booleanCodec);
    expect(value()).toBe(false);
    expect(window.localStorage.getItem('qt.test.flag')).toBe('false');
  });

  it('writes every change under its key', () => {
    const value = make('qt.test.flag', false, booleanCodec);
    value.update((prev) => !prev);
    TestBed.tick();
    expect(value()).toBe(true);
    expect(window.localStorage.getItem('qt.test.flag')).toBe('true');
  });

  it('ignores a stored value the codec rejects', () => {
    window.localStorage.setItem('qt.test.list', '{"not":"a list"}');
    expect(make<string[]>('qt.test.list', ['a'], listCodec)()).toEqual(['a']);
  });

  it('keeps the initial value when the stored text is malformed', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    window.localStorage.setItem('qt.test.list', 'not json');
    expect(make<string[]>('qt.test.list', ['a'], listCodec)()).toEqual(['a']);
    expect(warn).toHaveBeenCalledWith('Unable to load stored preference', expect.objectContaining({ key: 'qt.test.list' }));
  });

  it('takes another tab’s write to the same key, and ignores other keys and malformed text', () => {
    const value = make<string[]>('qt.test.list', [], listCodec);
    window.dispatchEvent(new StorageEvent('storage', { key: 'qt.other', newValue: '["x"]' }));
    expect(value()).toEqual([]);
    window.dispatchEvent(new StorageEvent('storage', { key: 'qt.test.list', newValue: 'not json' }));
    expect(value()).toEqual([]);
    window.dispatchEvent(new StorageEvent('storage', { key: 'qt.test.list', newValue: '["b","c"]' }));
    expect(value()).toEqual(['b', 'c']);
  });

  it('ignores another tab removing the key', () => {
    const value = make<string[]>('qt.test.list', ['a'], listCodec);
    window.dispatchEvent(new StorageEvent('storage', { key: 'qt.test.list', newValue: null }));
    expect(value()).toEqual(['a']);
  });

  it('keeps the initial value, and keeps working, where storage is blocked', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    });
    const value = make('qt.test.flag', false, booleanCodec);
    expect(value()).toBe(false);
    value.set(true);
    TestBed.tick();
    expect(value()).toBe(true);
    expect(warn).toHaveBeenCalledWith('Unable to load stored preference', { key: 'qt.test.flag', error: 'blocked' });
    expect(warn).toHaveBeenCalledWith('Unable to persist stored preference', { key: 'qt.test.flag', error: 'blocked' });
  });

  it('stops listening to other tabs when its owner is destroyed', () => {
    const value = make<string[]>('qt.test.list', [], listCodec);
    TestBed.resetTestingModule();
    window.dispatchEvent(new StorageEvent('storage', { key: 'qt.test.list', newValue: '["late"]' }));
    expect(value()).toEqual([]);
  });

  it('remembers a panel across visits', async () => {
    const first = mount(Panel);
    await settle(first.fixture);
    const button = first.element.querySelector('button')!;
    expect(button.getAttribute('aria-expanded')).toBe('false');
    button.click();
    await settle(first.fixture);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(window.localStorage.getItem('qt.test.flag')).toBe('true');

    clearBody();
    const second = mount(Panel);
    await settle(second.fixture);
    expect(second.element.querySelector('button')!.getAttribute('aria-expanded')).toBe('true');
  });
});
