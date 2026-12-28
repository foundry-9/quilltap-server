/**
 * The three routes that write an image-aesthetic file treat blank content as
 * "delete the file". A body they cannot read must therefore be a 400, never
 * blank content (#920): a truncated body used to answer 200 and delete it.
 *
 * Runs each route's exported PUT through the real middleware, which is what
 * turns the thrown parse and schema errors into the 400.
 */

jest.mock('@/lib/auth/session');
jest.mock('@/lib/repositories/factory');
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true,
    waitForReady: async () => true,
    getPhase: () => 'ready',
    isPepperResolved: () => true,
    getPepperState: () => 'resolved',
    isLockedMode: () => false,
    getStartupStop: () => null,
  },
}));
jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getGeneralMountPointIdOrThrow: jest.fn(async () => 'mount-1'),
}));
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }));
jest.mock('@/lib/image-gen/aesthetic', () => ({
  ...jest.requireActual('@/lib/image-gen/aesthetic'),
  writeAesthetic: jest.fn(),
  writeStoreFile: jest.fn(),
}));

import { PUT as putDefault } from '@/server/routes/v1/system/image-aesthetics/route';
import { PUT as putProject } from '@/server/routes/v1/projects/[id]/route';
import { PUT as putCharacter } from '@/server/routes/v1/characters/[id]/route';
import { getServerSession } from '@/lib/auth/session';
import { getRepositoriesSafe } from '@/lib/repositories/factory';
import { DEPICTION_GUIDELINES_FILENAME, writeAesthetic, writeStoreFile } from '@/lib/image-gen/aesthetic';

const BASE = 'http://localhost/api/v1';
const user = { id: 'user-1' };

function put(url: string, body: string): Request {
  return new Request(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body });
}

const routes = [
  {
    name: 'the default aesthetic',
    send: (body: string) => putDefault(put(`${BASE}/system/image-aesthetics?kind=lantern`, body)),
    writer: writeAesthetic as jest.Mock,
    target: 'lantern',
  },
  {
    name: 'a project aesthetic',
    send: (body: string) =>
      putProject(put(`${BASE}/projects/project-1?action=aesthetic&kind=aurora`, body), {
        params: Promise.resolve({ id: 'project-1' }),
      }),
    writer: writeAesthetic as jest.Mock,
    target: 'aurora',
  },
  {
    name: "a character's depiction guidelines",
    send: (body: string) =>
      putCharacter(put(`${BASE}/characters/character-1?action=depiction-guidelines`, body), {
        params: Promise.resolve({ id: 'character-1' }),
      }),
    writer: writeStoreFile as jest.Mock,
    target: DEPICTION_GUIDELINES_FILENAME,
  },
];

beforeEach(() => {
  jest.clearAllMocks();
  (getServerSession as jest.Mock).mockResolvedValue({ user });
  (getRepositoriesSafe as jest.Mock).mockResolvedValue({
    users: { findById: async () => user },
    projects: { findById: async (id: string) => ({ id, officialMountPointId: 'mount-1' }) },
    characters: { findByIdRaw: async (id: string) => ({ id, characterDocumentMountPointId: 'mount-1' }) },
  });
});

describe.each(routes)('PUT $name', ({ send, writer, target }) => {
  it.each([
    ['a truncated body', '{"content": "Watercolo'],
    ['no body', ''],
    ['a wrong key', '{"text": "Watercolour"}'],
    ['a wrong type', '{"content": 5}'],
    ['null content', '{"content": null}'],
    ['a body that is not an object', 'null'],
  ])('answers 400 to %s and leaves the file alone', async (_label, body) => {
    const res = await send(body);

    expect(res.status).toBe(400);
    expect(writer).not.toHaveBeenCalled();
  });

  it.each(['Watercolour, soft light.', ''])('writes an explicit content of %j', async (content) => {
    const res = await send(JSON.stringify({ content }));

    expect(res.status).toBe(200);
    expect(writer.mock.calls).toEqual([['mount-1', target, content]]);
  });
});
