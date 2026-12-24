/** The words on an Inherit choice: what it gives and where that comes from. */

import { inheritOptionLabel, inheritedNote, inheritedSourceText, onOffText } from '@/lib/ui/salon/inherited-setting-label'

describe('inherited setting labels', () => {
  it.each([
    [{ source: 'project', sourceName: 'Harbour Lights' }, 'from project Harbour Lights'],
    [{ source: 'project' }, 'from the project'],
    [{ source: 'character', sourceName: 'Ottoline' }, 'from character Ottoline'],
    [{ source: 'character' }, 'from the character'],
    [{ source: 'instance' }, 'from Settings'],
    [{ source: 'default' }, 'default'],
    [{ source: 'chat' }, ''],
  ])('names the source of %j', (inherited, words) => {
    expect(inheritedSourceText(inherited as never)).toBe(words)
  })

  it('labels the option, plain when unknown', () => {
    expect(inheritOptionLabel({ source: 'instance' } as never, '9 turns')).toBe('Inherit (9 turns, from Settings)')
    expect(inheritOptionLabel({ source: 'chat' } as never, 'on')).toBe('Inherit (on)')
    expect(inheritOptionLabel(null, 'on')).toBe('Inherit')
    expect(inheritOptionLabel(undefined, 'on')).toBe('Inherit')
  })

  it('notes an inherited value', () => {
    expect(inheritedNote({ source: 'default' } as never, 'off')).toBe('Inherited (off, default)')
  })

  it('words a switch', () => {
    expect(onOffText(true)).toBe('on')
    expect(onOffText(undefined)).toBe('off')
    expect(onOffText(1, 'shown', 'hidden')).toBe('shown')
    expect(onOffText(false, 'shown', 'hidden')).toBe('hidden')
  })
})
