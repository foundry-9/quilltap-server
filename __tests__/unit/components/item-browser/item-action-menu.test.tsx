/**
 * The shared ⋮ menu (`ItemActionMenu`) every folder-of-items row carries:
 *
 *  - falsy entries are dropped, and a menu with nothing in it renders nothing;
 *  - opening it focuses the first enabled entry; ↓ / ↑ wrap, Home / End jump,
 *    disabled entries are skipped;
 *  - Escape closes it and returns focus to the ⋮ button;
 *  - an outside click closes it;
 *  - choosing an entry closes the menu and runs it;
 *  - an entry with children is a submenu drilled into in place: choosing it
 *    (or →) shows *Back* and the children, ← or *Back* returns;
 *  - an entry with `checked` is a `menuitemcheckbox` carrying `aria-checked`,
 *    traversed by the arrow keys with the ordinary entries;
 *  - a folder row's menu (`ItemFolderRow`) closes on Escape too.
 */

import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { ItemActionMenu } from '@/components/item-browser/ItemActionMenu'
import { ItemFolderRow } from '@/components/item-browser/ItemFolderRow'

const open = () => fireEvent.click(screen.getByRole('button', { name: 'More actions' }))
const items = () => screen.getAllByRole('menuitem')

describe('ItemActionMenu', () => {
  describe('ticked entries', () => {
    const toggle = jest.fn()
    const entries = [
      { key: 'edit', label: 'Edit', onSelect: jest.fn() },
      { key: 'on', label: 'She/Her/Her', checked: true, onSelect: () => toggle('on') },
      { key: 'off', label: 'He/Him/His', checked: false, onSelect: () => toggle('off') },
      { key: 'locked', label: 'Everyone', checked: true, disabled: true, onSelect: () => toggle('locked') },
      { key: 'delete', label: 'Delete', onSelect: jest.fn() },
    ]

    beforeEach(() => toggle.mockClear())

    it('renders a checked entry as a menuitemcheckbox with aria-checked and a tick', () => {
      render(<ItemActionMenu entries={entries} />)
      open()
      const on = screen.getByRole('menuitemcheckbox', { name: 'She/Her/Her' })
      const off = screen.getByRole('menuitemcheckbox', { name: 'He/Him/His' })
      expect(on).toHaveAttribute('aria-checked', 'true')
      expect(off).toHaveAttribute('aria-checked', 'false')
      expect(on.querySelector('[data-menu-tick]')).toHaveTextContent('✓')
      expect(off.querySelector('[data-menu-tick]')).toBeEmptyDOMElement()
    })

    it('leaves entries without `checked` exactly as they were', () => {
      render(<ItemActionMenu entries={entries} />)
      open()
      expect(items().map((b) => b.textContent)).toEqual(['Edit', 'Delete'])
      for (const plain of items()) {
        expect(plain).not.toHaveAttribute('aria-checked')
        expect(plain.querySelector('[data-menu-tick]')).toBeNull()
      }
    })

    it('arrow keys traverse a list mixing both roles, skipping a disabled toggle', () => {
      render(<ItemActionMenu entries={entries} />)
      open()
      const menu = screen.getByRole('menu')
      expect(document.activeElement).toHaveTextContent('Edit')
      fireEvent.keyDown(menu, { key: 'ArrowDown' })
      expect(document.activeElement).toHaveTextContent('She/Her/Her')
      fireEvent.keyDown(menu, { key: 'ArrowDown' })
      expect(document.activeElement).toHaveTextContent('He/Him/His')
      fireEvent.keyDown(menu, { key: 'ArrowDown' })
      expect(document.activeElement).toHaveTextContent('Delete')
      fireEvent.keyDown(menu, { key: 'ArrowDown' })
      expect(document.activeElement).toHaveTextContent('Edit')
      fireEvent.keyDown(menu, { key: 'End' })
      expect(document.activeElement).toHaveTextContent('Delete')
      fireEvent.keyDown(menu, { key: 'ArrowUp' })
      expect(document.activeElement).toHaveTextContent('He/Him/His')
    })

    it('choosing a toggle runs it and closes the menu, focus back on the button', () => {
      render(<ItemActionMenu entries={entries} />)
      open()
      fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'He/Him/His' }))
      expect(toggle).toHaveBeenCalledWith('off')
      expect(screen.queryByRole('menu')).toBeNull()
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More actions' }))
    })
  })

  describe('submenus', () => {
    const give = jest.fn()
    const entries = [
      { key: 'edit', label: 'Edit', onSelect: jest.fn() },
      {
        key: 'give',
        label: 'Give to…',
        children: [
          { key: 'give-a', label: 'Marcus', onSelect: () => give('Marcus') },
          { key: 'give-b', label: 'Oldwyn', onSelect: () => give('Oldwyn') },
        ],
      },
    ]

    beforeEach(() => give.mockClear())

    it('drills into the children in place and runs the one chosen', () => {
      render(<ItemActionMenu entries={entries} />)
      open()
      const parent = screen.getByRole('menuitem', { name: /Give to…/ })
      expect(parent).toHaveAttribute('aria-haspopup', 'menu')
      fireEvent.click(parent)
      // Still open, now showing Back and the children.
      expect(items().map((b) => b.textContent)).toEqual(['‹ Back', 'Marcus', 'Oldwyn'])
      expect(document.activeElement).toHaveTextContent('Back')
      fireEvent.click(screen.getByRole('menuitem', { name: 'Oldwyn' }))
      expect(give).toHaveBeenCalledWith('Oldwyn')
      expect(screen.queryByRole('menu')).toBeNull()
    })

    it('→ opens the submenu, ← returns to the entry that opened it', () => {
      render(<ItemActionMenu entries={entries} />)
      open()
      const menu = screen.getByRole('menu')
      fireEvent.keyDown(menu, { key: 'ArrowDown' })
      expect(document.activeElement).toHaveTextContent('Give to…')
      fireEvent.keyDown(menu, { key: 'ArrowRight' })
      expect(items().map((b) => b.textContent)).toEqual(['‹ Back', 'Marcus', 'Oldwyn'])
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'ArrowLeft' })
      expect(items().map((b) => b.textContent)).toEqual(['Edit', 'Give to…›'])
      expect(document.activeElement).toHaveTextContent('Give to…')
      expect(give).not.toHaveBeenCalled()
    })

    it('opens at the top level again after being closed inside a submenu', () => {
      render(<ItemActionMenu entries={entries} />)
      open()
      fireEvent.click(screen.getByRole('menuitem', { name: /Give to…/ }))
      fireEvent.keyDown(document, { key: 'Escape' })
      open()
      expect(items().map((b) => b.textContent)).toEqual(['Edit', 'Give to…›'])
    })
  })

  it('drops falsy entries and renders nothing when none remain', () => {
    const { container, rerender } = render(<ItemActionMenu entries={[false, null, undefined]} />)
    expect(container).toBeEmptyDOMElement()
    rerender(<ItemActionMenu entries={[false, { key: 'edit', label: 'Edit', onSelect: jest.fn() }]} />)
    open()
    expect(items().map((b) => b.textContent)).toEqual(['Edit'])
  })

  it('focuses the first enabled entry and moves with the arrow keys, skipping disabled ones', () => {
    render(
      <ItemActionMenu
        entries={[
          { key: 'a', label: 'Alpha', onSelect: jest.fn(), disabled: true },
          { key: 'b', label: 'Bravo', onSelect: jest.fn() },
          { key: 'c', label: 'Charlie', onSelect: jest.fn() },
          { key: 'd', label: 'Delta', onSelect: jest.fn() },
        ]}
      />,
    )
    open()
    const menu = screen.getByRole('menu')
    expect(document.activeElement).toHaveTextContent('Bravo')
    fireEvent.keyDown(menu, { key: 'ArrowDown' })
    expect(document.activeElement).toHaveTextContent('Charlie')
    fireEvent.keyDown(menu, { key: 'End' })
    expect(document.activeElement).toHaveTextContent('Delta')
    fireEvent.keyDown(menu, { key: 'ArrowDown' })
    expect(document.activeElement).toHaveTextContent('Bravo')
    fireEvent.keyDown(menu, { key: 'ArrowUp' })
    expect(document.activeElement).toHaveTextContent('Delta')
    fireEvent.keyDown(menu, { key: 'Home' })
    expect(document.activeElement).toHaveTextContent('Bravo')
  })

  it('closes on Escape and gives focus back to the button', () => {
    render(<ItemActionMenu entries={[{ key: 'edit', label: 'Edit', onSelect: jest.fn() }]} />)
    open()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More actions' }))
  })

  it('closes on an outside click', () => {
    render(
      <div>
        <p>elsewhere</p>
        <ItemActionMenu entries={[{ key: 'edit', label: 'Edit', onSelect: jest.fn() }]} />
      </div>,
    )
    open()
    fireEvent.mouseDown(screen.getByText('elsewhere'))
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('runs the chosen entry and closes', () => {
    const onDelete = jest.fn()
    render(<ItemActionMenu entries={[{ key: 'delete', label: 'Delete', destructive: true, onSelect: onDelete }]} />)
    open()
    const del = screen.getByRole('menuitem', { name: 'Delete' })
    expect(del).toHaveClass('qt-text-destructive')
    fireEvent.click(del)
    expect(onDelete).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('stays shut while disabled', () => {
    render(<ItemActionMenu disabled entries={[{ key: 'edit', label: 'Edit', onSelect: jest.fn() }]} />)
    expect(screen.getByRole('button', { name: 'More actions' })).toBeDisabled()
  })
})

describe('ItemFolderRow', () => {
  const row = { path: 'Formal', name: 'Formal', itemCount: 2 }

  it('closes its folder menu on Escape (it used to close only on mouse-leave)', () => {
    render(
      <ItemFolderRow row={row} manageable onOpen={jest.fn()} onRename={jest.fn()} onDelete={jest.fn()} testId="row" />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Folder actions for Formal' }))
    expect(screen.getByRole('menu')).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('puts extra entries between Rename and Delete', () => {
    render(
      <ItemFolderRow
        row={row}
        manageable
        onOpen={jest.fn()}
        onRename={jest.fn()}
        onDelete={jest.fn()}
        testId="row"
        extraEntries={[{ key: 'copy', label: 'Copy to…', onSelect: jest.fn() }]}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Folder actions for Formal' }))
    expect(items().map((b) => b.textContent)).toEqual(['Rename', 'Copy to…', 'Delete'])
  })
})

describe('ItemActionMenu with a visible trigger', () => {
  it('shows the trigger content, names the menu by its label, and keeps the menu behaviour', () => {
    const onSelect = jest.fn()
    render(
      <ItemActionMenu
        label="Reset the staged composition"
        trigger={{ content: 'Reset…' }}
        entries={[
          { key: 'defaults', label: 'Reset to defaults', onSelect },
          { key: 'clear', label: 'Clear all', onSelect: jest.fn() },
        ]}
      />,
    )
    const button = screen.getByRole('button', { name: 'Reset…' })
    expect(button).toHaveAttribute('title', 'Reset the staged composition')
    fireEvent.click(button)
    expect(screen.getByRole('menu', { name: 'Reset the staged composition' })).toBeInTheDocument()
    expect(document.activeElement).toHaveTextContent('Reset to defaults')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reset to defaults' }))
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(button)
  })

  it('takes an accessible name for an icon trigger', () => {
    render(
      <ItemActionMenu
        label="Add to a slot"
        trigger={{ content: '+', ariaLabel: 'Add to a slot' }}
        entries={[{ key: 'top', label: 'Top', onSelect: jest.fn() }]}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Add to a slot' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
  })
})
