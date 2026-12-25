/**
 * The name, title and face each Salon bubble wears.
 */

import { indexAvatarTimeline, type SalonAvatarSegment } from '@/lib/chat/salon-avatar'
import { BRAHMA_CARINA_ANSWERER_ID } from '@/lib/services/carina/brahma-answerer'
import { resolveMessageAvatar, type MessageAvatarContext } from '@/lib/ui/salon/message-avatar'
import type { Message, Participant } from '@/lib/ui/salon/types'

const image = { id: 'img', filepath: 'p.webp' } as never

const character = (id: string, name: string) => ({ id, name, title: `${name} title`, avatarUrl: `/${id}.webp`, defaultImage: image })

const seat = (id: string, name: string, over: Partial<Participant> = {}) =>
  ({ id: `seat-${id}`, type: 'CHARACTER', controlledBy: 'llm', isActive: true, character: character(id, name), ...over }) as Participant

const imogen = seat('a', 'Imogen')
const barnaby = seat('b', 'Barnaby', { controlledBy: 'user' })

const context = (over: Partial<MessageAvatarContext> = {}): MessageAvatarContext => ({
  participants: [imogen, barnaby],
  offSceneCharacters: [{ id: 'off', name: 'Cecily', title: 'Aunt', avatarUrl: '/off.webp' }] as never,
  user: { id: 'u', name: 'Operator', image: '/u.webp' } as never,
  timeline: indexAvatarTimeline([]),
  nameAt: () => null,
  ...over,
})

const message = (over: Partial<Message>) =>
  ({ id: 'm', role: 'ASSISTANT', createdAt: '2026-05-05T00:00:00.000Z', ...over }) as Message

const face = (c: { id: string; name: string }) => ({
  name: c.name,
  characterId: c.id,
  title: `${c.name} title`,
  avatarUrl: `/${c.id}.webp`,
  defaultImage: image,
})
const IMOGEN = face({ id: 'a', name: 'Imogen' })
const BARNABY = face({ id: 'b', name: 'Barnaby' })
const plain = (name: string, avatarUrl: string | null = null) => ({ name, title: null, avatarUrl, defaultImage: null })

const segment = (over: Partial<SalonAvatarSegment>) =>
  ({
    characterId: 'a',
    effectiveAt: '2026-01-01T00:00:00.000Z',
    imageId: 'i',
    imageUrl: '/then.webp',
    ownAvatar: false,
    missing: false,
    ...over,
  }) as SalonAvatarSegment

describe('a seated character’s line', () => {
  it('wears their name, title and current face', () => {
    expect(resolveMessageAvatar(context(), message({ participantId: 'seat-a' }))).toEqual(IMOGEN)
  })

  it('is drawn as its own seat, whoever else is seated', () => {
    expect(resolveMessageAvatar(context(), message({ participantId: 'seat-b' }))).toEqual(BARNABY)
    expect(resolveMessageAvatar(context(), message({ role: 'USER', participantId: 'seat-a' }))).toEqual(IMOGEN)
  })

  it('wears the face of the moment, without the current default image', () => {
    const ctx = context({ timeline: indexAvatarTimeline([segment({})]) })
    expect(resolveMessageAvatar(ctx, message({ participantId: 'seat-a' }))).toEqual({
      ...IMOGEN,
      avatarUrl: '/then.webp',
      defaultImage: null,
    })
  })

  it('wears the mask when a disguise had no portrait yet', () => {
    const ctx = context({ timeline: indexAvatarTimeline([segment({ placeholder: true, imageUrl: null })]) })
    expect(resolveMessageAvatar(ctx, message({ participantId: 'seat-a' }))).toEqual({
      ...IMOGEN,
      avatarUrl: null,
      defaultImage: null,
      placeholder: true,
    })
  })

  it('takes the disguise’s name, asked for by seat and time, and no title', () => {
    const nameAt = jest.fn(() => 'The Widow')
    expect(resolveMessageAvatar(context({ nameAt }), message({ participantId: 'seat-a' }))).toEqual({
      ...IMOGEN,
      name: 'The Widow',
      title: null,
      disguise: { name: 'The Widow', wearerName: 'Imogen' },
    })
    expect(nameAt).toHaveBeenCalledWith('seat-a', '2026-05-05T00:00:00.000Z')
  })

  it('copes with a character who has no face at all', () => {
    const bare = seat('a', 'Imogen', { character: { id: 'a', name: 'Imogen' } as never })
    expect(resolveMessageAvatar(context({ participants: [bare] }), message({ participantId: 'seat-a' }))).toMatchObject({
      avatarUrl: null,
      defaultImage: null,
    })
  })
})

describe('a line with no usable seat', () => {
  it('draws a user line as the active user-driven character', () => {
    expect(resolveMessageAvatar(context(), message({ role: 'USER' }))).toEqual(BARNABY)
  })

  it('puts that character’s disguise on a user line', () => {
    const nameAt = (id: string | null | undefined) => (id === 'seat-b' ? 'Stranger' : null)
    expect(resolveMessageAvatar(context({ nameAt }), message({ role: 'USER' }))).toMatchObject({ name: 'Stranger' })
  })

  it('draws a user line as the operator when no seat is theirs', () => {
    const ctx = context({ participants: [imogen, { ...barnaby, isActive: false }] })
    expect(resolveMessageAvatar(ctx, message({ role: 'USER' }))).toEqual(plain('Operator', '/u.webp'))
    const nameless = context({ participants: [imogen], user: { id: 'u' } as never })
    expect(resolveMessageAvatar(nameless, message({ role: 'USER' }))).toEqual(plain('User'))
    expect(resolveMessageAvatar(context({ participants: [], user: undefined }), message({ role: 'USER' }))).toBeNull()
  })

  it('draws an assistant line as the first active character', () => {
    const ctx = context({ participants: [{ ...imogen, isActive: false }, barnaby] })
    expect(resolveMessageAvatar(ctx, message({ participantId: 'gone' }))).toEqual(BARNABY)
    const nameAt = (id: string | null | undefined) => (id === 'seat-b' ? 'Stranger' : null)
    expect(resolveMessageAvatar({ ...ctx, nameAt }, message({}))).toMatchObject({ name: 'Stranger' })
  })

  it('names nobody when there is nobody', () => {
    expect(resolveMessageAvatar(context({ participants: undefined }), message({}))).toBeNull()
    expect(resolveMessageAvatar(context(), message({ role: 'SYSTEM' as never }))).toBeNull()
  })
})

describe('announcements and staff', () => {
  const announced = (characterId: string) => message({ customAnnouncer: { kind: 'character', characterId } as never, systemSender: 'host' as never })

  it('wears the announcing character over the staff sender', () => {
    expect(resolveMessageAvatar(context(), announced('b'))).toEqual(BARNABY)
  })

  it('wears the seated announcer’s disguise', () => {
    const ctx = context({ nameAt: () => 'Stranger' })
    expect(resolveMessageAvatar(ctx, announced('b'))).toMatchObject({ name: 'Stranger', title: null })
  })

  it('finds an off-scene announcer, else says so', () => {
    expect(resolveMessageAvatar(context(), announced('off'))).toEqual({
      name: 'Cecily',
      title: 'Aunt',
      avatarUrl: '/off.webp',
      defaultImage: null,
    })
    expect(resolveMessageAvatar(context(), announced('gone'))).toEqual(plain('Off-scene character'))
  })

  it('names a custom announcer, or calls it an announcement', () => {
    const custom = (displayName: string) => message({ customAnnouncer: { kind: 'custom', displayName } as never })
    expect(resolveMessageAvatar(context(), custom('Town Crier'))).toEqual(plain('Town Crier'))
    expect(resolveMessageAvatar(context(), custom(''))).toEqual(plain('Announcement'))
  })

  it('draws a staff line as that member', () => {
    const got = resolveMessageAvatar(context(), message({ systemSender: 'host' as never, participantId: 'seat-a' }))
    expect(got).toMatchObject({ avatarUrl: '/images/avatars/host-avatar.webp', defaultImage: null })
    expect(got?.name).toContain('Host')
  })
})

describe('a Carina answer', () => {
  const answer = (answererId?: string) =>
    message({ systemSender: 'carina' as never, carinaMeta: answererId ? ({ answererId } as never) : undefined })

  it('wears the answerer’s own face, seated or off-scene', () => {
    expect(resolveMessageAvatar(context(), answer('a'))).toEqual(IMOGEN)
    expect(resolveMessageAvatar(context(), answer('off'))).toMatchObject({ name: 'Cecily' })
  })

  it('has its own card for the Brahma Console', () => {
    expect(resolveMessageAvatar(context(), answer(BRAHMA_CARINA_ANSWERER_ID))).toEqual(
      plain('Brahma', '/images/avatars/brahma-avatar.webp'),
    )
  })

  it('falls back to the name Carina', () => {
    expect(resolveMessageAvatar(context(), answer('gone'))).toEqual(plain('Carina'))
    expect(resolveMessageAvatar(context(), answer())).toEqual(plain('Carina'))
  })
})
