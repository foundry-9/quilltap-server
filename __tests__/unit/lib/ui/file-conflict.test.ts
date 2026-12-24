/** What the duplicate-file dialog says of each kind of clash. */

import { getConflictDescription } from '@/lib/ui/file-conflict'

describe('getConflictDescription', () => {
  it.each([
    ['filename', 'A file with this name already exists in the project.'],
    ['content', 'This exact file already exists in the project (with a different name).'],
    ['both', 'This exact file already exists with the same name.'],
  ] as const)('describes a %s clash', (type, words) => {
    expect(getConflictDescription(type)).toBe(words)
  })
})
