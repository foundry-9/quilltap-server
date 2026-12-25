/** What is said while filing items into folders, and after. */

import { filedMessage, filingFailure, filingSubject, sharedFolder, type ItemFolderPickerWording } from '@/lib/folder-browser/item-filing'

const wording: ItemFolderPickerWording = {
  rootLabel: 'Wardrobe (top level)',
  noun: 'item',
  rootPhrase: 'the top of the wardrobe',
  rests: ['hangs', 'hang'],
  moveNote: '',
  copyNote: '',
  describeError: (_e, fallback) => fallback,
}
const hat = { id: '1', title: 'Straw Hat' }
const cane = { id: '2', name: 'Cane' }

describe('filingSubject', () => {
  it('quotes one item by title, else name, and counts several', () => {
    expect(filingSubject([hat], 'item')).toBe('"Straw Hat"')
    expect(filingSubject([cane], 'item')).toBe('"Cane"')
    expect(filingSubject([{ id: '3' }], 'item')).toBe('""')
    expect(filingSubject([hat, cane], 'item')).toBe('2 items')
    expect(filingSubject([hat, cane], 'accessory')).toBe('2 accessories')
  })
})

describe('sharedFolder', () => {
  it('is the folder all sit in, ignoring case', () => {
    expect(sharedFolder([{ id: '1', folder: 'Hats' }, { id: '2', folder: 'hats' }])).toBe('Hats')
  })
  it('is the root when none has a folder', () => {
    expect(sharedFolder([{ id: '1' }, { id: '2', folder: null }])).toBe('')
    expect(sharedFolder([])).toBe('')
  })
  it('is null when they differ', () => {
    expect(sharedFolder([{ id: '1', folder: 'Hats' }, { id: '2' }])).toBeNull()
  })
})

describe('filedMessage', () => {
  it('tells where one moved item rests, by the folder the server answered', () => {
    expect(filedMessage('move', [hat], 'hats/summer', [{ folder: 'Hats/Summer' }], wording)).toBe(
      '"Straw Hat" now hangs in "Hats › Summer"',
    )
  })
  it('keeps the asked folder when the server names none', () => {
    expect(filedMessage('move', [hat], 'Hats', [], wording)).toBe('"Straw Hat" now hangs in "Hats"')
  })
  it('speaks of the root in its own words, and of several in the plural', () => {
    expect(filedMessage('move', [hat, cane], '', [{ folder: '' }], wording)).toBe(
      '2 items now hang in the top of the wardrobe',
    )
  })
  it('speaks of copies', () => {
    expect(filedMessage('copy', [hat], 'Hats', [], wording)).toBe('A copy of "Straw Hat" now hangs in "Hats"')
    expect(filedMessage('copy', [hat, cane], 'Hats', [], wording)).toBe('Copies of 2 items now hang in "Hats"')
  })
})

describe('filingFailure', () => {
  it('names the noun and the act', () => {
    expect(filingFailure('move', wording)).toBe('The items would not be moved')
    expect(filingFailure('copy', wording)).toBe('The items would not be copied')
  })
})
