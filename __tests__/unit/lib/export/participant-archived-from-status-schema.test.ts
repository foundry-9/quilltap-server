/**
 * A seat parked by a character archive carries `archivedFromStatus` (4.16)
 * in the `.qtap` export, so a rehydrate after import gives the seat back the
 * status it held.
 *
 * Two gates have to agree: the published JSON Schema (what a third party
 * validates a bundle against) and `ChatParticipantSchema` (what the import
 * parses). An export written before the field existed has none and must
 * still validate.
 */

import { describe, it, expect } from '@jest/globals'
import fs from 'fs'
import path from 'path'
import Ajv2020 from 'ajv/dist/2020'
import addFormats from 'ajv-formats'

import { ChatParticipantBaseSchema, ParticipantStatusEnum } from '@/lib/schemas/chat.types'

const schema = JSON.parse(
  fs.readFileSync(path.join(process.cwd(), 'public/schemas/qtap-export.schema.json'), 'utf8'),
)

const ajv = new Ajv2020({ strict: false, allErrors: true })
addFormats(ajv)
ajv.addSchema(schema)
const validateParticipant = ajv.compile({ $ref: `${schema.$id}#/$defs/ChatParticipant` })

function participant(extra: Record<string, unknown> = {}) {
  return {
    participantId: '00000000-0000-4000-8000-0000000000a1',
    type: 'CHARACTER',
    status: 'absent',
    ...extra,
  }
}

describe('ChatParticipant.archivedFromStatus in the .qtap schema', () => {
  it('declares the same statuses the participant schema does, plus null', () => {
    const declared = schema.$defs.ChatParticipant.properties.archivedFromStatus
    expect(declared).toBeDefined()
    expect([...declared.enum].sort((a, b) => String(a).localeCompare(String(b)))).toEqual(
      [...ParticipantStatusEnum.options, null].sort((a, b) => String(a).localeCompare(String(b))),
    )
  })

  it('accepts a parked seat, a cleared one, and one from before the field existed', () => {
    for (const p of [participant({ archivedFromStatus: 'silent' }), participant({ archivedFromStatus: null }), participant()]) {
      const ok = validateParticipant(p)
      expect(validateParticipant.errors ?? []).toEqual([])
      expect(ok).toBe(true)
    }
  })

  it('rejects a status the participant schema does not know', () => {
    expect(validateParticipant(participant({ archivedFromStatus: 'archived' }))).toBe(false)
  })

  it('agrees with the participant schema the import parses', () => {
    const shape = ChatParticipantBaseSchema.shape.archivedFromStatus
    expect(shape.parse('silent')).toBe('silent')
    expect(shape.parse(null)).toBeNull()
    expect(shape.parse(undefined)).toBeUndefined()
    expect(() => shape.parse('archived')).toThrow()
  })
})
