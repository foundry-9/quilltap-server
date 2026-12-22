import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { clearBody, mount, settle } from '../../testing/dom';
import {
  ResultNavigationCombobox,
  mintListboxId,
  resultNavigation,
  searchOptionId,
  type ResultNavigation,
} from './result-navigation';

function key(name: string, init: KeyboardEventInit = {}): KeyboardEvent {
  return new KeyboardEvent('keydown', { key: name, cancelable: true, ...init });
}

describe('searchOptionId', () => {
  it('joins the parts under the listbox id and replaces what an id should not hold', () => {
    expect(searchOptionId('box', 'chats', 'abc-1')).toBe('box-chats-abc-1');
    expect(searchOptionId('box', 'documents', 'notes/a b.md')).toBe('box-documents-notes_a_b_md');
  });
});

describe('mintListboxId', () => {
  it('gives a new id each time, under the prefix', () => {
    const first = mintListboxId('qt-search-bar-results');
    const second = mintListboxId('qt-search-bar-results');
    expect(first).toMatch(/^qt-search-bar-results-\d+$/);
    expect(second).not.toBe(first);
  });
});

describe('resultNavigation', () => {
  let list: HTMLElement;
  let clicks: string[];
  const open = signal(true);
  const resetKey = signal('term');
  const current = signal(false);
  const searchNow = vi.fn();
  const onOpen = vi.fn();
  let navigation: ResultNavigation;

  const addOption = (id: string) => {
    const option = document.createElement('div');
    option.id = id;
    option.setAttribute('role', 'option');
    option.addEventListener('click', () => clicks.push(id));
    list.appendChild(option);
  };

  beforeEach(() => {
    list = document.createElement('div');
    document.body.appendChild(list);
    clicks = [];
    open.set(true);
    resetKey.set('term');
    current.set(false);
    searchNow.mockClear();
    onOpen.mockClear();
    for (const id of ['one', 'two', 'three']) addOption(id);
    navigation = resultNavigation({
      list: () => list,
      listboxId: 'box',
      isOpen: open,
      resetKey,
      resultsCurrent: current,
      searchNow,
      onOpen,
    });
  });

  afterEach(() => document.body.replaceChildren());

  it('moves down and up through the options, wrapping at either end', () => {
    expect(navigation.activeId()).toBeNull();
    const down = key('ArrowDown');
    expect(navigation.onKeyDown(down)).toBe(true);
    expect(down.defaultPrevented).toBe(true);
    expect(navigation.activeId()).toBe('one');
    navigation.onKeyDown(key('ArrowDown'));
    navigation.onKeyDown(key('ArrowDown'));
    expect(navigation.activeId()).toBe('three');
    navigation.onKeyDown(key('ArrowDown'));
    expect(navigation.activeId()).toBe('one');
    navigation.onKeyDown(key('ArrowUp'));
    expect(navigation.activeId()).toBe('three');
  });

  it('starts from the last option when Up is pressed with none active', () => {
    navigation.onKeyDown(key('ArrowUp'));
    expect(navigation.activeId()).toBe('three');
  });

  it('opens a closed list with an arrow key and moves nothing', () => {
    open.set(false);
    expect(navigation.onKeyDown(key('ArrowDown'))).toBe(true);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(navigation.activeId()).toBeNull();
  });

  it('takes an arrow key over an empty list without an active option', () => {
    list.replaceChildren();
    expect(navigation.onKeyDown(key('ArrowDown'))).toBe(true);
    expect(navigation.activeId()).toBeNull();
  });

  it('jumps to the first and last option with Home and End while open', () => {
    expect(navigation.onKeyDown(key('End'))).toBe(true);
    expect(navigation.activeId()).toBe('three');
    expect(navigation.onKeyDown(key('Home'))).toBe(true);
    expect(navigation.activeId()).toBe('one');
  });

  it('leaves Home and End to the text field while closed or empty', () => {
    open.set(false);
    const closed = key('Home');
    expect(navigation.onKeyDown(closed)).toBe(false);
    expect(closed.defaultPrevented).toBe(false);
    open.set(true);
    list.replaceChildren();
    expect(navigation.onKeyDown(key('End'))).toBe(false);
  });

  it('clicks the active option on Enter', () => {
    navigation.onKeyDown(key('ArrowDown'));
    navigation.onKeyDown(key('ArrowDown'));
    const enter = key('Enter');
    expect(navigation.onKeyDown(enter)).toBe(true);
    expect(enter.defaultPrevented).toBe(true);
    expect(clicks).toEqual(['two']);
    expect(searchNow).not.toHaveBeenCalled();
  });

  it('clicks the first option on Enter when the results answer the term in the box', () => {
    current.set(true);
    navigation.onKeyDown(key('Enter'));
    expect(clicks).toEqual(['one']);
  });

  it('searches on Enter when the results are not the term in the box, or the list is closed', () => {
    navigation.onKeyDown(key('Enter'));
    expect(clicks).toEqual([]);
    expect(searchNow).toHaveBeenCalledTimes(1);
    current.set(true);
    open.set(false);
    navigation.onKeyDown(key('Enter'));
    expect(clicks).toEqual([]);
    expect(searchNow).toHaveBeenCalledTimes(2);
  });

  it('forgets the active option when the reset key changes', () => {
    navigation.onKeyDown(key('ArrowDown'));
    expect(navigation.activeId()).toBe('one');
    resetKey.set('another term');
    expect(navigation.activeId()).toBeNull();
    resetKey.set('term');
    expect(navigation.activeId()).toBe('one');
  });

  it('names the active option to the input only while the list is open', () => {
    navigation.onKeyDown(key('ArrowDown'));
    expect(navigation.activeDescendant()).toBe('one');
    open.set(false);
    expect(navigation.activeDescendant()).toBeNull();
    expect(navigation.activeId()).toBe('one');
  });

  it('ignores a key pressed while a composition is under way, and any other key', () => {
    expect(navigation.onKeyDown(key('Enter', { isComposing: true }))).toBe(false);
    expect(navigation.onKeyDown(key('a'))).toBe(false);
    expect(navigation.onKeyDown(key('Escape'))).toBe(false);
    expect(searchNow).not.toHaveBeenCalled();
  });

  it('answers with no options when there is no list', () => {
    const bare = resultNavigation({
      list: () => null,
      listboxId: 'none',
      isOpen: () => true,
      resetKey: () => '',
      resultsCurrent: () => true,
      searchNow,
    });
    expect(bare.onKeyDown(key('ArrowDown'))).toBe(true);
    bare.onKeyDown(key('Enter'));
    expect(searchNow).toHaveBeenCalledTimes(1);
  });
});

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ResultNavigationCombobox],
  template: `
    <input type="text" aria-label="Search" [qtResultNavigation]="navigation" />
    <div #list id="box" role="listbox" aria-label="Search results"><div id="row" role="option" aria-selected="false">Row</div></div>
  `,
})
class Host {
  readonly open = signal(false);
  readonly navigation = resultNavigation({
    list: () => document.getElementById('box'),
    listboxId: 'box',
    isOpen: this.open,
    resetKey: () => '',
    resultsCurrent: () => false,
    searchNow: () => {},
  });
}

describe('input[qtResultNavigation]', () => {
  afterEach(() => clearBody());

  it('draws the combobox attributes from the navigation', async () => {
    const { fixture, element } = mount(Host);
    const input = element.querySelector('input') as HTMLInputElement;
    expect(input.getAttribute('role')).toBe('combobox');
    expect(input.getAttribute('aria-autocomplete')).toBe('list');
    expect(input.getAttribute('aria-controls')).toBe('box');
    expect(input.getAttribute('aria-expanded')).toBe('false');
    expect(input.hasAttribute('aria-activedescendant')).toBe(false);

    fixture.componentInstance.open.set(true);
    fixture.componentInstance.navigation.onKeyDown(key('ArrowDown'));
    await settle(fixture);
    expect(input.getAttribute('aria-expanded')).toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe('row');
  });
});
