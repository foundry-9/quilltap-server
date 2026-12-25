/**
 * What is said when a theme file will not open as a draft, and when it opens
 * under another id.
 */

import { ApiFetchError } from '@/lib/query/fetcher'
import { idChangedNotice, importRefusal } from '@/lib/ui/theme-editor/import-refusal'

const refusal = (status: number, info?: unknown) => importRefusal('dusk.qtap-theme', new ApiFetchError('raw', status, info))
const fileName = 'dusk.qtap-theme'

describe('importRefusal', () => {
  it('lists the errors of an archive that would not install', () => {
    expect(refusal(422, { error: 'x', details: { errors: ['one', 2] } })).toEqual({
      fileName,
      message: 'This file is not a theme that would install, for these reasons:',
      errors: ['one', '2'],
    })
  })

  it('says a one-sentence refusal once', () => {
    expect(refusal(422, { details: { reason: 'refused', errors: ['Version 1 is retired.'] } })).toEqual({
      fileName,
      message: 'Version 1 is retired.',
      errors: [],
    })
    expect(refusal(422, { error: 'Refused', details: { reason: 'refused' } }).message).toBe('Refused')
  })

  it('says a file is too large, in the server words or its own', () => {
    expect(refusal(413, { error: 'Over 20 MB' })).toEqual({ fileName, message: 'Over 20 MB', errors: [] })
    expect(refusal(413).message).toBe('That file is larger than a theme may be.')
    expect(refusal(413, { details: { errors: ['huge.png'] } }).errors).toEqual(['huge.png'])
  })

  it("gives the server's sentence, else its own", () => {
    expect(refusal(500, { error: 'Disk full', details: { errors: 'nope' } })).toEqual({
      fileName,
      message: 'Disk full',
      errors: [],
    })
    expect(refusal(500).message).toBe('The atelier could not open that file.')
  })

  it('reads any other failure', () => {
    expect(importRefusal(fileName, new Error('offline'))).toEqual({ fileName, message: 'offline', errors: [] })
    expect(importRefusal(fileName, null).message).toBe('The atelier could not open that file.')
  })
})

describe('idChangedNotice', () => {
  it('names both ids', () => {
    expect(idChangedNotice({ bundleId: 'dusk', draft: { id: 'dusk-2' } } as never)).toBe(
      'The file calls itself “dusk”, and that name was already taken, so this draft is “dusk-2”. Install it and it arrives as “dusk-2” beside the other.',
    )
  })
})
