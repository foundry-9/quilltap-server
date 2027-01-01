/**
 * The scope that lines are written in, for the mark of a line that drew on a file
 * closed to embedding: from the read on, in that scope and in no other.
 */

import { hasClosedFileText, isWritingLines, noteClosedFileText, scopeOfTheseLines, whileWritingLines, withClosedFileMark } from '@/lib/process/closed-file-text'

const line = { type: 'message', content: 'Good day.' }

describe('whileWritingLines', () => {
  it('marks the lines written after a closed file was read, and not those before', async () => {
    await whileWritingLines(async () => {
      expect(withClosedFileMark(line)).toBe(line)
      await Promise.resolve().then(noteClosedFileText)
      expect(withClosedFileMark(line)).toEqual({ ...line, drewOnClosedFile: true })
    })
  })

  it('two at once, and one inside another, keep to themselves', async () => {
    let goOn!: () => void
    const noted = new Promise<void>((resolve) => { goOn = resolve })
    const reader = whileWritingLines(async () => {
      noteClosedFileText()
      const inner = await whileWritingLines(async () => hasClosedFileText())
      goOn()
      return [hasClosedFileText(), inner]
    })
    const other = whileWritingLines(async () => {
      await noted
      return hasClosedFileText()
    })
    expect(await Promise.all([reader, other])).toEqual([[true, false], false])
  })

  it('outside one nothing is noted, and an event that is no line is never marked', async () => {
    noteClosedFileText()
    expect([isWritingLines(), hasClosedFileText()]).toEqual([false, false])
    expect(withClosedFileMark(line)).toBe(line)
    const event = { type: 'system' }
    await whileWritingLines(async () => {
      noteClosedFileText()
      expect(withClosedFileMark(event)).toBe(event)
    })
  })

  it('work that another request does for these lines marks them, and only them', async () => {
    let forThese!: ReturnType<typeof scopeOfTheseLines>
    let goOn!: () => void
    const done = new Promise<void>((resolve) => { goOn = resolve })
    const held = whileWritingLines(async () => {
      forThese = scopeOfTheseLines()
      await done
      return hasClosedFileText()
    })
    const answer = await whileWritingLines(async () => {
      const said = await forThese(async () => { noteClosedFileText(); return 'answered' })
      return [said, hasClosedFileText()]
    })
    goOn()
    expect(answer).toEqual(['answered', false])
    expect(await held).toBe(true)
    expect(await scopeOfTheseLines()(async () => isWritingLines())).toBe(false)
  })
})
