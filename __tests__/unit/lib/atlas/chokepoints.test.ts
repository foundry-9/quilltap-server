/**
 * The Atlas's fences (atlas spec §7): one writer of `Atlas/` files, one
 * builder of Atlas matchers, one door for the chat path and one for image
 * code, and no Atlas in avatars.
 */

import { defineFence } from '../../../helpers/fence'

const SOURCE = ['lib', 'server', 'web/src'] as const
const SEES = ['lib/atlas/vault-writes.ts', 'server/main.ts', 'web/src/app/app.ts'] as const

defineFence({
  name: 'Atlas files',
  door: 'the writers of lib/atlas/vault-writes.ts',
  roots: SOURCE,
  sees: SEES,
  find: [/projectArrayIntoVaultFolder\([^)]*ATLAS_FOLDER/, /writeDatabaseDocument\([^)]*['"`]Atlas\//],
  catches: [
    'await projectArrayIntoVaultFolder(mountPointId, ATLAS_FOLDER, entries)',
    'await writeDatabaseDocument(mountPointId, `Atlas/${name}.md`, text)',
  ],
  passes: ['await createAtlasInMount(mountPointId, entry)', "await writeDatabaseDocument(mountPointId, 'Notes/a.md', text)"],
})

defineFence({
  name: 'Atlas writers',
  door: 'the Atlas location (lib/atlas/location.ts)',
  roots: SOURCE,
  sees: SEES,
  find: /(?:create|update|delete)AtlasInMount|projectMountAtlas/,
  allowed: {
    'lib/atlas/vault-writes.ts': 'defines the writers',
    'lib/atlas/location.ts': 'the door itself',
  },
  catches: ['await updateAtlasInMount(mountPointId, id, patch)', 'await projectMountAtlas(mountPointId, entries)'],
  passes: ['await location.update(id, patch)'],
})

// The projection itself lives in the kernel (lib/mount-index/item-store.ts);
// a family that called it directly would bypass the bound serializer.
defineFence({
  name: 'item projection in the Atlas and the Inventory',
  door: "the family's item store (createItemFolderStore), bound in its vault-writes.ts",
  roots: ['lib/atlas', 'lib/inventory'],
  sees: ['lib/atlas/vault-writes.ts', 'lib/inventory/vault-writes.ts'],
  find: /projectArrayIntoVaultFolder\(/,
  catches: ['await projectArrayIntoVaultFolder(mountPointId, folder, items)'],
  passes: ['const store = createItemFolderStore<AtlasEntry>(config)'],
})

defineFence({
  name: 'item stores',
  door: "the family's own store in its vault-writes.ts: each family binds the kernel once",
  roots: SOURCE,
  sees: SEES,
  find: /createItemFolderStore[<(]/,
  allowed: {
    'lib/mount-index/item-store.ts': 'defines the kernel of every family',
    'lib/atlas/vault-writes.ts': "the Atlas's one binding",
    'lib/disguises/vault-writes.ts': "the Disguises' one binding",
    'lib/inventory/vault-writes.ts': "the Inventory's one binding",
  },
  catches: ['const store = createItemFolderStore<AtlasEntry>(config)', 'const store = createItemFolderStore(config)'],
  passes: ["import { createItemFolderStore } from '@/lib/mount-index/item-store'"],
})

defineFence({
  name: 'matchers that fold case',
  door: 'buildAtlasMatcher (lib/atlas/match.ts) through findAtlasMentions',
  roots: SOURCE,
  sees: SEES,
  find: /caseInsensitive:\s*true/,
  // The people rosters (`lib/chat/name-roster.ts`) behind these three fold case
  // because those scans always did. They are not Atlas matchers.
  allowed: {
    'lib/atlas/match.ts': 'the door itself',
    'lib/chat/turn-manager/skip-signal.ts': 'a people roster: the vocative scan',
    'lib/memory/about-character-resolution.ts': 'a people roster: memory attribution',
    'lib/services/scene-picture/prepare.ts': 'a people roster: who is in the picture',
  },
  catches: ['buildNameMatcher(name, { caseInsensitive: true })'],
  passes: ['buildNameMatcher(name, { caseInsensitive: false })'],
})

defineFence({
  name: 'Atlas matchers',
  door: 'findAtlasMentions (lib/atlas/mentions.ts)',
  roots: SOURCE,
  exclude: ['lib/atlas'],
  sees: ['lib/chat/name-roster.ts', 'server/main.ts', 'web/src/app/app.ts'],
  find: /buildAtlasMatcher\(/,
  catches: ['const matcher = buildAtlasMatcher(entries)'],
  passes: ['const found = findAtlasMentions(text, entries)'],
})

defineFence({
  name: 'the Atlas in lib/chat',
  door: 'the lore module (lib/atlas/prompt-section.ts) or findAtlasMentions (lib/atlas/mentions.ts)',
  roots: ['lib/chat'],
  sees: ['lib/chat/name-roster.ts'],
  find: /from '@\/lib\/atlas\/(?!(?:prompt-section|mentions)')/,
  catches: ["import { loadAtlas } from '@/lib/atlas/loader'", "import { x } from '@/lib/atlas/mentions-index'"],
  passes: ["import { findAtlasMentions } from '@/lib/atlas/mentions'", "import { x } from '@/lib/atlas/prompt-section'"],
})

defineFence({
  name: 'the Atlas in image code',
  door: 'lib/atlas/image-reference.ts',
  roots: [
    'lib/image-gen',
    'lib/tools/handlers/image-generation-handler.ts',
    'lib/background-jobs/handlers',
    'lib/memory/cheap-llm-tasks',
    'server/routes/v1/images',
    'server/routes/v1/image-profiles',
  ],
  sees: ['lib/image-gen/avatar-prompt.ts', 'lib/tools/handlers/image-generation-handler.ts'],
  find: /from '@\/lib\/atlas\/(?!image-reference')/,
  catches: ["import { findAtlasMentions } from '@/lib/atlas/mentions'"],
  passes: ["import { atlasImageReferences } from '@/lib/atlas/image-reference'"],
})

defineFence({
  name: 'the Atlas in avatars',
  door: 'nothing: an avatar never shows an Atlas entry',
  roots: ['lib/image-gen/avatar-prompt.ts', 'lib/background-jobs/handlers', 'lib/wardrobe', 'lib/inventory'],
  exclude: [/^lib\/background-jobs\/handlers\/(?!.*avatar)/],
  sees: ['lib/image-gen/avatar-prompt.ts', 'lib/background-jobs/handlers/character-avatar.ts'],
  find: /lib\/atlas/,
  catches: ["import { atlasImageReferences } from '@/lib/atlas/image-reference'"],
  passes: ["import { buildAvatarPrompt } from '@/lib/image-gen/avatar-prompt'"],
})
