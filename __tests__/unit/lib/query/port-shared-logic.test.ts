/**
 * The 5.0 port's shared logic has one copy (spec 2 §5.4, "no twin").
 *
 * Phase A3 moved the pure parts of the React data hooks into `lib/`, where the
 * Angular app's `web/src/app/data/` imports them. Each React file still
 * exports the names its callers import; this holds each of those to the very
 * function `lib/` owns, so a second copy cannot grow back in a React file.
 */

import { describe, expect, it } from '@jest/globals'

import * as frameStream from '@/lib/chat/frame-stream'
import * as patchChat from '@/lib/chat/patch-chat'
import * as frameSchema from '@/lib/chat/stream-frame-schema'
import * as streamFrames from '@/lib/chat/stream-frames'
import * as draft from '@/lib/query/draft'
import * as entityLists from '@/lib/query/entity-lists'
import * as instanceReady from '@/lib/query/instance-ready'
import * as chatSettingsRow from '@/lib/settings/chat-settings-row'

import * as parseAgentStream from '@/components/agent-stream/parse-agent-stream'
import * as useChatSettingsMutation from '@/hooks/useChatSettingsMutation'
import * as useDraft from '@/lib/hooks/use-draft'
import * as useInstanceReady from '@/lib/hooks/use-instance-ready'
import * as usePlugins from '@/lib/hooks/use-plugins'
import * as useProfiles from '@/lib/hooks/use-profiles'

describe('logic the Angular app shares with React lives once, in lib/', () => {
  it('the React files re-export the lib functions themselves', () => {
    expect(useDraft.jsonEqual).toBe(draft.jsonEqual)
    expect(useInstanceReady.isInstanceReadyState).toBe(instanceReady.isInstanceReadyState)
    expect(useInstanceReady.INSTANCE_READY_POLL_MS).toBe(instanceReady.INSTANCE_READY_POLL_MS)
    expect(useProfiles.providersLoadErrorMessage).toBe(entityLists.providersLoadErrorMessage)
    expect(usePlugins.pluginLoadErrors).toBe(entityLists.pluginLoadErrors)
    expect(usePlugins.pluginProblemCount).toBe(entityLists.pluginProblemCount)
    expect(useChatSettingsMutation.putChatSettings).toBe(chatSettingsRow.putChatSettings)
    expect(useChatSettingsMutation.readChatSettings).toBe(chatSettingsRow.readChatSettings)
    expect(parseAgentStream.splitSseBuffer).toBe(frameStream.splitSseBuffer)
    expect(parseAgentStream.parseAgentSseLine).toBe(frameStream.parseAgentSseLine)
  })

  it('stream-frames re-exports the schema module, so there is one schema', () => {
    expect(streamFrames.StreamFrameSchema).toBe(frameSchema.StreamFrameSchema)
    expect(streamFrames.tagFrame).toBe(frameSchema.tagFrame)
    expect(streamFrames.doneLeavesNoReply).toBe(frameSchema.doneLeavesNoReply)
    expect(streamFrames.assertNever).toBe(frameSchema.assertNever)
  })

  describe('draftAdoptsServerValue', () => {
    const state = <T>(base: T, held: T) => ({ base, draft: held })

    it('adopts while the draft is clean and the server value moved', () => {
      expect(draft.draftAdoptsServerValue(state('a', 'a'), 'b')).toBe(true)
    })

    it('does not adopt a value equal to the base', () => {
      expect(draft.draftAdoptsServerValue(state({ n: 1 }, { n: 1 }), { n: 1 })).toBe(false)
      expect(draft.draftAdoptsServerValue(state('a', 'typed'), 'a')).toBe(false)
    })

    it('keeps a dirty draft that disagrees with the server', () => {
      expect(draft.draftAdoptsServerValue(state('a', 'typed'), 'b')).toBe(false)
    })

    it('adopts when the new server value is what was typed (a save landing)', () => {
      expect(draft.draftAdoptsServerValue(state('a', 'typed'), 'typed')).toBe(true)
    })

    it("uses the caller's equality", () => {
      const sameId = (a: { id: number }, b: { id: number }) => a.id === b.id
      expect(draft.draftAdoptsServerValue(state({ id: 1 }, { id: 1 }), { id: 1 }, sameId)).toBe(false)
      expect(draft.draftAdoptsServerValue(state({ id: 1 }, { id: 1 }), { id: 2 }, sameId)).toBe(true)
    })
  })

  describe('the character list address', () => {
    it('drops undefined filters, and an empty set altogether', () => {
      expect(entityLists.definedCharactersListFilters(undefined)).toBeUndefined()
      expect(entityLists.definedCharactersListFilters({})).toBeUndefined()
      expect(entityLists.definedCharactersListFilters({ controlledBy: undefined, npc: undefined })).toBeUndefined()
      expect(entityLists.definedCharactersListFilters({ controlledBy: 'user', archived: undefined })).toEqual({
        controlledBy: 'user',
      })
      expect(entityLists.definedCharactersListFilters({ npc: false })).toEqual({ npc: false })
    })

    it('writes each filter as the endpoint reads it', () => {
      expect(entityLists.charactersListUrl()).toBe('/api/v1/characters')
      expect(entityLists.charactersListUrl({ controlledBy: 'llm', archived: 'only', npc: true })).toBe(
        '/api/v1/characters?controlledBy=llm&archived=only&npc=true',
      )
    })
  })

  describe('the owner-store address and key', () => {
    it('follows the owner kind', () => {
      expect(entityLists.ownerStoresUrl({ kind: 'project', id: 'p1' })).toBe('/api/v1/projects/p1/mount-points')
      expect(entityLists.ownerStoresUrl({ kind: 'group', id: 'g1' })).toBe('/api/v1/groups/g1/mount-points')
      expect(entityLists.ownerStoresKey({ kind: 'project', id: 'p1' })).not.toEqual(
        entityLists.ownerStoresKey({ kind: 'group', id: 'p1' }),
      )
    })
  })

  describe('chatUpdateTouches', () => {
    it('finds a field at the top level or under chat', () => {
      expect(patchChat.chatUpdateTouches(undefined, 'title')).toBe(false)
      expect(patchChat.chatUpdateTouches({ chat: { title: 'x' } }, 'title')).toBe(true)
      expect(patchChat.chatUpdateTouches({ chat: { title: 'x' } }, 'projectId')).toBe(false)
      expect(patchChat.chatUpdateTouches({ turnMode: 'manual' } as never, 'turnMode')).toBe(true)
    })
  })

  describe('pollUntilInstanceReady', () => {
    const query = (state?: string) => ({ state: { data: state ? { state } : undefined } }) as never

    it('polls until the instance is ready, then stops', () => {
      expect(instanceReady.pollUntilInstanceReady(query())).toBe(instanceReady.INSTANCE_READY_POLL_MS)
      expect(instanceReady.pollUntilInstanceReady(query('needs-setup'))).toBe(instanceReady.INSTANCE_READY_POLL_MS)
      expect(instanceReady.pollUntilInstanceReady(query('needs-passphrase'))).toBe(
        instanceReady.INSTANCE_READY_POLL_MS,
      )
      expect(instanceReady.pollUntilInstanceReady(query('resolved'))).toBe(false)
      expect(instanceReady.pollUntilInstanceReady(query('needs-vault-storage'))).toBe(false)
    })
  })

  describe('parseFrameWith and readFramesWith', () => {
    it('reports an unrecognised kind once, to the reporter it was given', () => {
      const reports: frameSchema.UnrecognisedFrame[] = []
      const report = (unrecognised: frameSchema.UnrecognisedFrame) => reports.push(unrecognised)

      expect(frameSchema.parseFrameWith('{"kind":"content","text":"hi"}', report)).toEqual({
        kind: 'content',
        text: 'hi',
      })
      expect(frameSchema.parseFrameWith('{"kind":"a3-port-test-kind"}', report)).toBeNull()
      expect(frameSchema.parseFrameWith('{"kind":"a3-port-test-kind"}', report)).toBeNull()
      expect(reports).toHaveLength(1)
      expect(reports[0].kind).toBe('a3-port-test-kind')
    })

    it('reads with the parser it is handed', async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: one\n\ndata: two\n\n: comment\n'))
          controller.close()
        },
      })
      const parsed: string[] = []
      const outcome = await frameStream.readFramesWith(
        new Response(body),
        () => undefined,
        (raw) => {
          parsed.push(raw)
          return null
        },
      )
      expect(outcome).toBe('ended')
      expect(parsed).toEqual(['one', 'two'])
    })
  })
})
