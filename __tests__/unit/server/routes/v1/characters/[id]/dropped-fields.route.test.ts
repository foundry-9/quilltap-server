/**
 * PUT /api/v1/characters/[id] answers 400 for a field dropped in 4.17
 * (refactor-4-17-data-model-leftovers §5.3, decision 6).
 *
 * `defaultRoleplayTemplateId` was stored on a character and never read; the
 * column is gone and the strict request schemas no longer name it, so a
 * caller that still sends it is told so rather than having it silently
 * dropped. The route runs through a stand-in for the context middleware that
 * maps a `ZodError` the way the real one does (`validationError`).
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }))

const CHAR_ID = '11111111-1111-4111-8111-111111111111'
const TEMPLATE_ID = '22222222-2222-4222-8222-222222222222'

const mockUpdate = jest.fn(async (id: string, patch: Record<string, unknown>) => ({ id, ...patch }))

jest.mock('@/lib/api/middleware', () => ({
  exists: (entity: unknown) => entity != null,
  createContextParamsHandler:
    (handler: (req: any, ctx: any, params: any) => Promise<any>) =>
    async (req: any, { params }: { params: Promise<Record<string, string>> }) => {
      try {
        return await handler(
          req,
          {
            user: { id: 'user-1' },
            repos: {
              characters: {
                findByIdRaw: async (id: string) => ({ id, userId: 'user-1', name: 'Odile Brass' }),
                update: mockUpdate,
              },
            },
          },
          await params,
        )
      } catch (error) {
        const { z } = jest.requireActual('zod')
        if (error instanceof z.ZodError) return jest.requireActual('@/lib/api/responses').validationError(error)
        throw error
      }
    },
}))

// The request carries no `?action=`, so dispatch takes the plain update.
jest.mock('@/lib/api/middleware/actions', () => ({
  dispatchAction: (_req: unknown, _spec: unknown, _handlers: unknown, fallback: () => Promise<unknown>) => fallback(),
}))

jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))

import { PUT } from '@/server/routes/v1/characters/[id]/route'
import { createCharacterSchema, updateCharacterSchema } from '@/lib/characters/api-schemas'

function put(body: unknown) {
  return PUT({ json: async () => body } as never, { params: Promise.resolve({ id: CHAR_ID }) } as never)
}

beforeEach(() => {
  mockUpdate.mockClear()
})

describe('PUT /api/v1/characters/[id] — fields dropped in 4.17', () => {
  it('answers 400 naming defaultRoleplayTemplateId, and writes nothing', async () => {
    const res = await put({ name: 'Odile Brass', defaultRoleplayTemplateId: TEMPLATE_ID })
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(JSON.stringify(body)).toContain('defaultRoleplayTemplateId')
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('answers 400 for a null defaultRoleplayTemplateId too', async () => {
    const res = await put({ defaultRoleplayTemplateId: null })
    expect(res.status).toBe(400)
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('still takes the same body without the dropped key', async () => {
    const res = await put({ name: 'Odile Brass' })
    expect(res.status).toBe(200)
    expect(mockUpdate).toHaveBeenCalledTimes(1)
  })

  it('the create schema refuses the key as well', () => {
    expect(createCharacterSchema.safeParse({ name: 'Odile Brass', defaultRoleplayTemplateId: TEMPLATE_ID }).success).toBe(false)
    expect(updateCharacterSchema.safeParse({ defaultRoleplayTemplateId: TEMPLATE_ID }).success).toBe(false)
  })
})
