/**
 * The shared-helper gates (refactor-4-17-shared-utilities.md §7; the rules are
 * "Shared helpers (`lib/utils/`)" in docs/developer/rules/platform.md).
 *
 * Each helper the tree used to write again in every file has one door. Every
 * block below holds one family to its door:
 *
 *  - **strict** blocks allow no copy outside the door's own files (`homes`)
 *    and the `allowed` files, each with its reason. An allowed file that no
 *    longer matches fails too: delete the entry, so it cannot be reused.
 *  - **tolerant** blocks hold a per-file `baseline` of the copies that are
 *    left, which must equal the tree exactly (gates spec, settled 9): a new or
 *    grown count fails (use the door), and a lower or gone count fails until
 *    the baseline is lowered in the same commit, so it only shrinks.
 *
 * Scanned: `lib app server components hooks first-startup`, tests
 * left out, comments stripped. `lib/char-insert/`, `lib/slash-commands/`,
 * `lib/smart-typography/` and `lib/punctuation-lint/` may not import `@/lib/*`
 * (eslint.config.mjs), so they cannot use a door and are not scanned (§3).
 */

import { compareWithBaseline, readSourceFiles, stripComments } from '../../../helpers/source-tree'

const RULES = 'docs/developer/rules/platform.md, "Shared helpers (`lib/utils/`)"'

const SCAN = {
  roots: ['lib', 'server', 'web/src', 'first-startup'],
  exclude: ['lib/char-insert/', 'lib/slash-commands/', 'lib/smart-typography/', 'lib/punctuation-lint/'],
}

interface Hit {
  line: number
  text: string
}

interface Block {
  name: string
  /** What to write instead, for the failure message. */
  door: string
  /** Each is run with the `g` flag over the comment-stripped source. */
  patterns: RegExp[]
  /** Replaces `patterns` when a regular expression alone cannot say what a copy is. */
  find?: (code: string) => Hit[]
  /** The door's own files: never counted. */
  homes?: readonly string[]
  /** Roots scanned for this block beyond the shared ones (`SCAN`). */
  extraRoots?: readonly string[]
  /** Files allowed to match, each with its reason. Each must still match. */
  allowed?: Readonly<Record<string, string>>
  /** A tolerant block's per-file counts. Absent: the block is strict. */
  baseline?: Readonly<Record<string, number>>
  /** Lines the block must catch, and lines it must let through. */
  catches: readonly string[]
  passes: readonly string[]
}

function lineOf(code: string, index: number): number {
  let line = 1
  for (let i = 0; i < index; i++) if (code.charCodeAt(i) === 10) line++
  return line
}

function snippet(code: string, index: number, length: number): string {
  return code.slice(index, index + Math.min(length, 140)).replace(/\s+/g, ' ').trim()
}

function hitsOf(block: Block, code: string): Hit[] {
  if (block.find) return block.find(code)
  const hits: Hit[] = []
  for (const pattern of block.patterns) {
    const flags = pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g'
    for (const m of code.matchAll(new RegExp(pattern.source, flags))) {
      hits.push({ line: lineOf(code, m.index ?? 0), text: snippet(code, m.index ?? 0, m[0].length) })
    }
  }
  return hits.sort((a, b) => a.line - b.line)
}

// ─── Patterns that need more than a regular expression ───────────────────────

/**
 * The text of a definition starting at `from`: a braced body to its closing
 * brace, or an arrow's expression body to the end of its line.
 */
function definitionBody(src: string, from: number): string {
  let depth = 0
  for (let i = from; i < src.length; i++) {
    const c = src[i]
    if (depth === 0 && c === '=' && src[i + 1] === '>') {
      let j = i + 2
      while (j < src.length && /\s/.test(src[j])) j++
      if (src[j] === '{') {
        i = j - 1
        continue
      }
      let d = 0
      for (let k = j; k < src.length; k++) {
        const ch = src[k]
        if ('([{'.includes(ch)) d++
        else if (')]}'.includes(ch)) {
          if (d === 0) return src.slice(from, k)
          d--
        } else if ((ch === '\n' || ch === ';') && d === 0) return src.slice(from, k)
      }
      return src.slice(from)
    }
    if (c === '{' && depth === 0) {
      let d = 0
      for (let k = i; k < src.length; k++) {
        if (src[k] === '{') d++
        else if (src[k] === '}' && --d === 0) return src.slice(from, k + 1)
      }
      return src.slice(from)
    }
    if ('(['.includes(c)) depth++
    else if (')]'.includes(c)) depth--
  }
  return src.slice(from)
}

/** §1 row 4: a cut followed by an ellipsis on one line. */
const TRUNCATE_INLINE = /\.(?:slice|substring)\(0,[^)]*\).*(?:…|\.\.\.['"`])/
/** §7: a function named `clip`, `cut` or `truncate*`. */
const TRUNCATE_NAMED =
  /(?:\bfunction\s+(?:clip|cut|truncate)\w*\s*[<(]|\b(?:const|let|var)\s+(?:clip|cut|truncate)\w*\s*(?::[^=\n]+)?=\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*(?::[^=\n]+)?=>|^[ \t]*(?:(?:private|public|protected|static|async)\s+)*(?:clip|cut|truncate)\w*\s*\([^)]*\)\s*(?::[^{\n]+)?\{)/gim
const HEAD_CUT = /\.(?:slice|substring)\(\s*0\s*,/

function findTruncations(code: string): Hit[] {
  const hits: Hit[] = []
  for (const m of code.matchAll(new RegExp(TRUNCATE_INLINE.source, 'g'))) {
    hits.push({ line: lineOf(code, m.index ?? 0), text: snippet(code, m.index ?? 0, m[0].length) })
  }
  for (const m of code.matchAll(TRUNCATE_NAMED)) {
    const at = m.index ?? 0
    if (HEAD_CUT.test(definitionBody(code, at))) {
      hits.push({ line: lineOf(code, at), text: snippet(code, at, m[0].length) })
    }
  }
  return hits.sort((a, b) => a.line - b.line)
}

/** §1 row 2c: a module-level `*TTL*` constant the file checks itself (not one it hands to `createCache` as `ttlMs`). */
const TTL_CONSTANT = /^(?:export\s+)?const\s+((?:\w*_)?TTL(?:_\w*)?)\s*[:=]/gm

function findOwnTtls(code: string): Hit[] {
  const hits: Hit[] = []
  for (const m of code.matchAll(TTL_CONSTANT)) {
    const name = m[1]
    const declaredAt = (m.index ?? 0) + m[0].indexOf(name)
    const ownUse = [...code.matchAll(new RegExp(`\\b${name}\\b`, 'g'))].some(({ index = 0 }) => {
      if (index === declaredAt) return false
      const lineStart = code.lastIndexOf('\n', index) + 1
      return !/\bttlMs\s*:/.test(code.slice(lineStart, index))
    })
    if (ownUse) hits.push({ line: lineOf(code, m.index ?? 0), text: snippet(code, m.index ?? 0, m[0].length) })
  }
  return hits
}

/**
 * The first argument of a `writeFile` call: a name, or an expression with one
 * level of parentheses (`path.join(dir, 'x.json')`), up to its comma
 * (S3.P11 rework 8).
 */
const WRITE_TARGET = String.raw`(?:[^,()]|\([^()]*\))+`
/** §1 row 5: a JSON state file written in place, its body built in the call. */
const STATE_WRITE_INLINE = new RegExp(String.raw`writeFile(?:Sync)?\(${WRITE_TARGET},\s*(?:\`\$\{)?JSON\.stringify`, 'g')
/** A name given a `JSON.stringify(…)` body in the file (`const content = JSON.stringify(data)`). */
const JSON_BODY_NAME = /\b(?:(?:const|let|var)\s+)?([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*(?:`\$\{)?JSON\.stringify\(/g
/** A `writeFile` / `writeFileSync` whose data argument is a bare name. */
const WRITE_OF_NAME = new RegExp(String.raw`\bwriteFile(?:Sync)?\(\s*${WRITE_TARGET},\s*([A-Za-z_$][\w$]*)\s*[,)]`, 'g')

/**
 * §1 row 5, widened by refactor-4-17-instance-core.md §6 Phase 11 (#562): the
 * inline form, and a write whose data is a name the same file gave a
 * `JSON.stringify(…)` body. A write of any other name (a buffer, a body read
 * from elsewhere) is not counted: it is not known to be a state file.
 */
function findStateFileWrites(code: string): Hit[] {
  const hits: Hit[] = []
  for (const m of code.matchAll(STATE_WRITE_INLINE)) {
    hits.push({ line: lineOf(code, m.index ?? 0), text: snippet(code, m.index ?? 0, m[0].length) })
  }
  const jsonBodies = new Set([...code.matchAll(JSON_BODY_NAME)].map((m) => m[1]))
  for (const m of code.matchAll(WRITE_OF_NAME)) {
    if (jsonBodies.has(m[1])) {
      hits.push({ line: lineOf(code, m.index ?? 0), text: snippet(code, m.index ?? 0, m[0].length) })
    }
  }
  return hits.sort((a, b) => a.line - b.line)
}

// ─── The blocks ──────────────────────────────────────────────────────────────

const BLOCKS: Block[] = [
  {
    name: 'title-sort',
    door: 'compareTitles (lib/utils/title-sort.ts) for a list of names or titles a person wrote',
    // §1 row 1, widened (§9, Phase 2) to any `…name…`, `…title…` or `…label…`
    // field and a lower-cased or trimmed one, so `groupName`, `mountPointName`
    // and the New Chat picker's `name.toLowerCase()` are seen.
    patterns: [/\.\w*(?:name|title|label)\w*\??(?:\.(?:toLowerCase|toLocaleLowerCase|trim)\(\))*\??\.localeCompare\(/i],
    homes: ['lib/utils/title-sort.ts'],
    // §5.1's exemption table, by category.
    allowed: {
      // model — text a model reads; the order is part of the prompt.
      'lib/chat/context/standing-instructions.ts': 'model (§5.1)',
      'lib/memory/recall/inner-circle.ts': 'model (§5.1)',
      'lib/research/documents.ts': 'model (§5.1)',
      'lib/research/outline.ts': 'model (§5.1)',
      'lib/research/records.ts': 'model (§5.1)',
      'lib/scriptorium/annotation-merger.ts': 'model: read through read-conversation-handler.ts (§9, Phase 2)',
      'lib/services/aurora-notifications/core-whisper.ts': 'model (§5.1)',
      'lib/services/host-notifications/writer.ts': 'model (§5.1)',
      'lib/services/prospero-notifications/writer.ts': 'model (§5.1)',
      'lib/tools/almanack/phase2-machinery.ts': 'model (§5.1)',
      'lib/tools/almanack/phase5-personae.ts': 'model (§5.1)',
      'lib/tools/handlers/self-inventory/builders.ts': 'model (§5.1)',
      // canonical — order for hashing or stable output.
      'lib/themes/schemas.ts': 'canonical (§5.1)',
      'lib/tools/canonicalize.ts': 'canonical (§5.1)',
      // path — file and folder names sort as on disk.
      'server/routes/v1/system/directories/handler.ts': 'path (§5.1)',
      'lib/folder-browser/view.ts': 'path (§5.1)',
      'web/src/app/surfaces/library/library-listing.ts':
        'path: a store\'s file names, as the folder browser sorts them (§5.1; seen once the pattern widened, §9 Phase 11)',
      // vocabulary — names the code ships.
      'lib/ui/api-keys.ts': 'vocabulary: provider display names (§9, Phase 2)',
    },
    catches: [
      'items.sort((a, b) => a.name.localeCompare(b.name))',
      'groups.sort((a, b) => a.groupName.localeCompare(b.groupName))',
      'rows.sort((a, b) => a.title?.localeCompare(b.title ?? ""))',
      'list.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))',
      'opts.sort((a, b) => a.displayName.localeCompare(b.displayName))',
    ],
    passes: ['items.sort((a, b) => compareTitles(a.name, b.name))', 'ids.sort((a, b) => a.id.localeCompare(b.id))'],
  },
  {
    name: 'keyed-lock',
    door: 'createKeyedLock(name) (lib/utils/keyed-lock.ts) for one-at-a-time per key',
    // §1 row 2a's two patterns.
    patterns: [
      /\.get\([^)]*\)\s*\?\?\s*Promise\.resolve\(\)/,
      /\b\w+\s*=\s*\w+\.catch\(\s*\(\)\s*=>\s*(?:undefined|\{\s*\})\s*\)/,
    ],
    homes: ['lib/utils/keyed-lock.ts'],
    catches: [
      'const prev = chains.get(key) ?? Promise.resolve()',
      'tail = run.catch(() => undefined)',
      'const next = prev.catch(() => {})',
    ],
    passes: ['const run = withLock(key, fn)', 'await prev.catch(() => undefined)'],
  },
  {
    name: 'single-flight',
    door:
      'createSingleFlight(name) (lib/utils/single-flight.ts) to share a call in flight, or createKeyedLock(name) to queue',
    // §7's `keyed-lock` row, second half: a module-level, class-field or
    // processSingleton `Map<…, Promise<…>>`. A map local to one call is a
    // memo for that call and is not caught.
    patterns: [
      /^(?:export\s+)?(?:const|let|var)\s[^\n]*\bMap<[^>\n]*,\s*Promise</m,
      /^[ \t]+(?:private|protected|public|readonly|static)\b[^\n]*\bMap<[^>\n]*,\s*Promise</m,
      /\bprocessSingleton\b[^\n]*\bMap<[^>\n]*,\s*Promise</,
    ],
    homes: ['lib/utils/keyed-lock.ts', 'lib/utils/single-flight.ts'],
    allowed: {
      'lib/embedding/vector-store.ts': 'getStore checks a load against unloads and keeps its own map (§4, §5.2, §7)',
      'lib/ui/diagrams/export-png.ts':
        'fontDataUrls: a client memo, one per page, that keeps a font and forgets a failure (§7)',
      'lib/logging/transports/file.ts':
        'per-stem write queues on the transport instance, seeded with its init and never cleared (§9, Phase 3)',
      'web/src/app/surfaces/document/chat-documents.ts': 'the renames under way for one open chat, waited for by its saves',
      'web/src/app/surfaces/qtap-links/qtap-links.ts': 'a page-long memo: each link target is asked about once',
      'web/src/app/workspace/workspace.service.ts': 'a close being decided, joined by a second click; the map is the app\'s one workspace\'s',
    },
    catches: [
      'const inFlight = new Map<string, Promise<Result>>()',
      'export let pending: Map<string, Promise<void>> = new Map()',
      '  private loading: Map<string, Promise<Store>> = new Map()',
      "const s = processSingleton('x.flights', () => new Map<string, Promise<number>>())",
    ],
    passes: ['  const byChat = new Map<string, Promise<string | null>>()', 'const cache = createSingleFlight<Result>("x")'],
  },
  {
    name: 'cache',
    door: 'createCache(name, { maxEntries, ttlMs }) (lib/utils/cache.ts) for a bounded cache',
    // §1 row 2c, first half: FIFO eviction by hand.
    patterns: [/\.keys\(\)\.next\(\)\.value/],
    homes: ['lib/utils/cache.ts'],
    catches: ['const oldest = map.keys().next().value'],
    passes: ['const first = list[0]', 'for (const k of cache.keys()) cache.delete(k)'],
  },
  {
    name: 'cache-ttl',
    door: 'createCache(name, { ttlMs }) (lib/utils/cache.ts) for a value kept for a while',
    // §1 row 2c, second half: a `*TTL*` constant with the file's own expiry
    // check. A constant handed to createCache as `ttlMs` is the door's.
    patterns: [],
    find: findOwnTtls,
    // §1's 13-file list minus the gatekeeper (moved, Phase 4). Each keeps its
    // own TTL until the file is next changed for another reason (settled 7);
    // the four llm single-flight modules' entry maps among them (§9, Phase 4).
    baseline: {
      'lib/embedding/search-degradation-log.ts': 1,
      'lib/llm/cheap-model-resolver.ts': 1,
      'lib/llm/local-reachability.ts': 2,
      'lib/llm/model-catalog.ts': 2,
      'lib/llm/output-ceiling.ts': 2,
      'lib/llm/pricing-fetcher.ts': 3,
      'lib/memory/admission/admit.ts': 1,
      'lib/memory/time/calendar.ts': 1,
      'lib/progress/operation-progress.ts': 1,
      'lib/share-utils.ts': 1,
      'lib/themes/registry-client.ts': 1,
    },
    catches: ['const CACHE_TTL_MS = 60_000\nif (Date.now() - at < CACHE_TTL_MS) return hit'],
    passes: ["const CACHE_TTL_MS = 60_000\nconst c = createCache<X>('x', {\n  ttlMs: CACHE_TTL_MS,\n})"],
  },
  {
    name: 'atomic-write',
    door: 'writeFileAtomic / writeFileAtomicSync (lib/files/atomic-write.ts) for a state file',
    // §1 row 5: a JSON state file written in place, inline or through a
    // name given a JSON.stringify body (widened for #562).
    patterns: [],
    find: findStateFileWrites,
    homes: ['lib/files/atomic-write-core.ts'],
    // The five reasons of §5.5.
    baseline: {
      'lib/database/backends/sqlite/instance-lock-core.ts': 1, // spec 3 (the instance lock's own temp-then-rename)
      'lib/backup/backup-service.ts': 1, // a backup staging directory
      'lib/themes/convert-images.ts': 2, // one-shot theme conversion output
      'lib/themes/convert-fonts.ts': 1, // one-shot theme conversion output
      // Seen by the #562 widening: the text of a scaffolded plugin's own
      // build script (a template string), not a write Quilltap makes.
      'lib/cli-core/plugins/templates/index.ts': 1,
    },
    catches: [
      'await fs.writeFile(registryPath, JSON.stringify(registry, null, 2))',
      'fs.writeFileSync(file, `${JSON.stringify(state)}\\n`)',
      // #562: the key file's in-place writes, through a name.
      'const content = JSON.stringify(data, null, 2);\nfs.writeFileSync(filePath, content, { mode: 0o600 });',
      'const cleaned = JSON.stringify(raw, null, 2)\nfs.writeFileSync(filePath, cleaned)',
      'let body: string = JSON.stringify(state)\nawait fs.promises.writeFile(target, body)',
      // S3.P11 rework 8: a target built with path.join.
      "const body = JSON.stringify(state)\nfs.writeFileSync(path.join(dir, 'x.json'), body)",
      "fs.writeFileSync(path.join(dir, 'x.json'), JSON.stringify(state))",
    ],
    passes: [
      'await writeFileAtomic(registryPath, JSON.stringify(registry, null, 2))',
      'const body = JSON.stringify(state)\nwriteFileAtomicSync(target, body, { mode: 0o600 })',
      'fs.writeFileSync(outPath, buffer)',
      'const meta = JSON.stringify(m)\nfs.writeFileSync(outPath, bytes)',
    ],
  },
  {
    name: 'atomic-write-temp',
    door: 'writeFileAtomic(target, data, { tempSuffix? }) (lib/files/atomic-write.ts), never a hand-rolled temp-then-rename',
    // §7: a `.tmp` / `.qtwrite` / DISK_TEMP_SUFFIX temporary name. The body
    // lives in the logger-free core (instance-core §6 Phase 11);
    // atomic-write.ts only binds the server's logger to it.
    patterns: [/['"`][^'"`\n]*\.(?:tmp|qtwrite)\b[^'"`\n]*['"`]/, /\bDISK_TEMP_SUFFIX\b/],
    homes: ['lib/files/atomic-write-core.ts'],
    allowed: {
      'lib/mount-index/sync/types.ts': 'defines DISK_TEMP_SUFFIX (§7)',
      'lib/mount-index/sync/apply-disk.ts': 'passes DISK_TEMP_SUFFIX to writeFileAtomic as tempSuffix (§5.5)',
      'lib/mount-index/sync/walk-disk.ts': 'skips a stray DISK_TEMP_SUFFIX file (§5.5)',
      'lib/mount-index/move-file-on-disk.ts':
        'rewriteLink replaces a symbolic link by a new one renamed over it; writeFileAtomic writes only file contents (#1134)',
      'lib/database/backends/sqlite/instance-lock-core.ts': 'the instance lock keeps its temp file until spec 3 (§3, §5.5)',
    },
    catches: ["const tmp = `${target}.tmp`", "const tmp = path.join(dir, '.registry.json.qtwrite')"],
    passes: ["await writeFileAtomic(target, body, { tempSuffix: '.partial' })", 'const tmpDir = os.tmpdir()'],
  },
  {
    name: 'truncate',
    door: 'truncateText(text, max, { ellipsis?, wordBoundary?, trimEnd? }) (lib/utils/truncate-text.ts) to cut text to a length',
    // §1 row 4, and a function named clip, cut or truncate* whose body cuts
    // with slice(0, / substring(0, (§7).
    patterns: [],
    find: findTruncations,
    homes: ['lib/utils/truncate-text.ts'],
    allowed: {
      'lib/llm/message-formatter.ts':
        'truncateAtForeignSpeaker cuts at a matched speaker tag, not at a length (§9, Phase 11)',
      'lib/tokens/token-counter.ts':
        'truncateToTokenLimit keeps its own 80% word-boundary rule after the truncateText cut (§9, Phase 6)',
    },
    baseline: {
      // Text that only reaches a log line moves when its file is touched (§5.4, settled 7).
      'lib/characters/archive-service.ts': 2,
      'lib/import/ndjson-reader.ts': 2,
      'lib/mount-index/folder-ops.ts': 1,
      'lib/mount-index/sync/apply-store.ts': 1,
      'lib/services/character-rename.service.ts': 1,
      // Found by this gate's named-function pattern, not in §9's lists (§9, Phase 11).
      'lib/atlas/prompt-section.ts': 1, // cutAtlasEntryBlock: a word-boundary cut inside a token-fit loop
      'lib/services/librarian-notifications/writer.ts': 1, // truncateForAnnouncement: a bare head cut a model reads
    },
    catches: [
      "const s = text.length > 80 ? text.slice(0, 80) + '…' : text",
      'return `${line.substring(0, 117)}...`',
      'function clip(text: string, max: number) {\n  return text.slice(0, max)\n}',
      'const truncateName = (s: string) => s.slice(0, 20)',
    ],
    passes: [
      'const s = truncateText(text, 80)',
      'const firstThree = items.slice(0, 3)',
      'function cutList(items: string[]) {\n  return items.length\n}',
    ],
  },
  {
    name: 'safe-json',
    door: 'parseJsonOr(raw, fallback, guard?) (lib/utils/safe-json.ts) for stored JSON with a default',
    // §1 row 6a, the multi-line form.
    patterns: [
      /try\s*\{([^{}]{0,240}?)JSON\.parse\(([^{}]{0,240}?)\}\s*catch\s*(\([^)]*\))?\s*\{\s*(\/\/[^\n]*\n\s*)*return\s*(null|undefined|\[\]|\{\}|[A-Za-z_]\w*)?\s*;?\s*\}/,
    ],
    homes: ['lib/utils/safe-json.ts', 'lib/llm/llm-json.ts'],
    // The private try-parse blocks, moved when their file is touched (settled 7; §9, Phase 8).
    baseline: {
      'server/routes/v1/chats/[id]/actions/retry-image-uncensored.ts': 1,
      'web/src/app/surfaces/help/help-state.ts': 1,
      'web/src/app/surfaces/help/help-stream.ts': 1,
      'web/src/app/ui/floating-dialog.ts': 1,
      'lib/brahma-console/context-remap.ts': 1,
      'lib/calliope/proposals.ts': 2,
      'lib/chat/character-keyed-fields.ts': 1,
      'lib/chat/frame-stream.ts': 1,
      'lib/chat/stream-frame-schema.ts': 1,
      'lib/chat/turn-manager/cycle-order.ts': 1,
      'lib/chat/turn-manager/selection.ts': 1,
      'lib/database/repositories/chat-disguise-timeline.repository.ts': 1,
      'lib/database/repositories/chats.repository.ts': 2,
      'lib/database/repositories/doc-mount-points.repository.ts': 1,
      'lib/database/repositories/memories.repository.ts': 2,
      'lib/embedding/float32-conversion.ts': 1,
      'lib/import/quilltap-import/message-id-remap.ts': 1,
      'lib/memory/retire.ts': 1,
      'lib/memory/settings-legacy.ts': 1,
      'lib/plugins/installer.ts': 2,
      'lib/plugins/manifest-loader.ts': 1,
      'lib/scenarios/source-remap.ts': 1,
      'lib/schemas/chat.types.ts': 1,
      'lib/search-replace/structured-text.ts': 1,
      'lib/themes/bundle-archive.ts': 1,
    },
    catches: [
      'try {\n  return JSON.parse(raw)\n} catch {\n  return null\n}',
      'try { const v = JSON.parse(text); return v } catch (e) { return fallback }',
    ],
    passes: ['return parseJsonOr(raw, null)', 'try {\n  return JSON.parse(raw)\n} catch (e) {\n  throw new Error("bad")\n}'],
  },
  {
    name: 'llm-json',
    door: 'parseLLMJson / parseLLMJsonObject (lib/llm/llm-json.ts) for JSON a model wrote',
    // §7: the stage helpers and jsonrepair outside the door (§9, Phase 8).
    patterns: [/\b(?:stripCodeFences|repairTruncatedJson|escapeControlCharsInStrings)\b/, /['"`]jsonrepair['"`]/],
    homes: ['lib/llm/llm-json.ts'],
    catches: [
      'const data = JSON.parse(stripCodeFences(reply))',
      "import { jsonrepair } from 'jsonrepair'",
      'const fixed = repairTruncatedJson(text)',
    ],
    passes: ['const data = parseLLMJson(reply, llmJsonDebug("task"))'],
  },
  {
    name: 'slug',
    door: 'slugify(text, options) (lib/utils/slug.ts) to turn a name into a slug',
    // §1 row 7a.
    patterns: [/\.replace\(\/\[\^a-z0-9\]\+\/g/],
    homes: ['lib/utils/slug.ts'],
    catches: ["const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-')"],
    passes: ["const id = slugify(name, { maxLength: 60 })", "const k = s.replace(/[^a-z0-9-]/g, '')"],
  },
  {
    name: 'name-fold',
    door: 'foldName(name) (lib/utils/fold-name.ts) to compare names as identity',
    // §1 row 7b (any locale argument too), and a private `foldName` beside the door (§9, Phase 9).
    patterns: [/\.toLocaleLowerCase\(/, /\b(?:function\s+foldName\b|(?:const|let|var)\s+foldName\s*=)/],
    homes: ['lib/utils/fold-name.ts'],
    // Search matching is not identity and keeps its own folds (§5.7).
    allowed: {
      'server/routes/v1/chats/route.ts': 'search: the chat-title filter (§5.7)',
      'lib/mentions/mention-typeahead.ts': 'search: mention typeahead (§5.7)',
      'lib/pascal/custom-tool.types.ts': 'search (§5.7)',
      'lib/pascal/trigger-phrases.ts': 'search: trigger phrases (§5.7)',
      'lib/research/text.ts': 'search: its private foldName strips accents for name search (§9, Phase 9)',
    },
    catches: ['if (a.toLocaleLowerCase() === b.toLocaleLowerCase()) return', "const k = s.toLocaleLowerCase('tr')", 'function foldName(s: string) {'],
    passes: ['if (foldName(a) === foldName(b)) return', 'const k = s.toLowerCase()'],
  },
  {
    name: 'sleep',
    door: 'sleepSync(ms) (lib/utils/sleep.ts), or await sleep(ms) wherever the code can await',
    // §1 row 8, and a private sleepSync.
    patterns: [/while\s*\(\s*Date\.now\(\)\s*</, /\bfunction\s+sleepSync\b/],
    homes: ['lib/utils/sleep.ts'],
    allowed: {
      'lib/database/backends/sqlite/instance-lock-core.ts': 'keeps its own sleepSync until spec 3 (§3, §5.8; §9, Phase 10)',
    },
    catches: ['while (Date.now() < end) {}', 'function sleepSync(ms: number) {'],
    passes: ['sleepSync(50)', 'while (Date.now() - start < budget && more()) step()'],
  },
  {
    name: 'ip-classifier',
    door: 'parseIPv4 / parseIPv6 / normalizeHost / isNonPublicAddress from lib/net/ip-classifier.ts',
    // §7 (settled 15: a guard only; the host has one copy).
    patterns: [
      /\bfunction\s+(?:parseIPv4|parseIPv6|normalizeHost|isNonPublicAddress)\b/,
      /\b(?:const|let|var)\s+(?:parseIPv4|parseIPv6|normalizeHost|isNonPublicAddress)\s*=/,
    ],
    homes: ['lib/net/ip-classifier.ts'],
    catches: ['function parseIPv4(host: string) {', 'const isNonPublicAddress = (a: string) => false'],
    passes: ["import { isNonPublicAddress } from '@/lib/net/ip-classifier'"],
  },
  {
    name: 'node-require',
    door: "nodeRequire (lib/utils/node-require.ts) for a file on disk or an external package's own file; an import for anything else",
    // v5-0-server.md §5.8: the server's source is ES modules (Vite's runner,
    // the Rolldown bundle), where a bare `require` and `module` do not exist.
    patterns: [/(?<![.\w$])require\s*(?:\(|\.(?:main|resolve|cache)\b)/, /\bcreateRequire\s*\(/],
    homes: ['lib/utils/node-require.ts'],
    // The migrations run in the server's process, from its bundle.
    extraRoots: ['migrations'],
    allowed: {
      'lib/cli-core/plugins/templates/index.ts': "the source of a new plugin's test, inside a template string; it runs in the plugin's project",
    },
    catches: ["const { x } = require('./child-client')", 'if (require.main === module) {', "createRequire(import.meta.url)('../x.js')"],
    passes: ["const v = nodeRequire('better-sqlite3/package.json')", 'nativeRequire(modulePath)', "const r = await import('./x')"],
  },
]

// ─── The scan ────────────────────────────────────────────────────────────────

const FILES = readSourceFiles(SCAN).map((f) => ({ rel: f.rel, code: stripComments(f.text) }))

function scan(block: Block): Map<string, Hit[]> {
  const homes = new Set(block.homes ?? [])
  const found = new Map<string, Hit[]>()
  const extra = block.extraRoots
    ? readSourceFiles({ roots: block.extraRoots }).map((f) => ({ rel: f.rel, code: stripComments(f.text) }))
    : []
  for (const { rel, code } of [...FILES, ...extra]) {
    if (homes.has(rel)) continue
    const hits = hitsOf(block, code)
    if (hits.length > 0) found.set(rel, hits)
  }
  return found
}

function describeHits(rel: string, hits: Hit[], limit = 5): string {
  const lines = hits.slice(0, limit).map((h) => `    ${rel}:${h.line}: ${h.text}`)
  if (hits.length > limit) lines.push(`    … and ${hits.length - limit} more`)
  return lines.join('\n')
}

function fail(block: Block, heading: string, body: string[]): never {
  throw new Error(`[${block.name}] ${heading}\n${body.join('\n')}\n\nSee ${RULES}.`)
}

function checkBlock(block: Block): void {
  const found = scan(block)
  const allowed = block.allowed ?? {}

  const counted = new Map([...found].filter(([rel]) => !(rel in allowed)))
  if (block.baseline === undefined) {
    if (counted.size > 0) {
      fail(block, `A copy outside the door. Use ${block.door}.`, [...counted].map(([rel, hits]) => describeHits(rel, hits)))
    }
  } else {
    const counts = Object.fromEntries([...counted].map(([rel, hits]) => [rel, hits.length]))
    const diff = compareWithBaseline(counts, block.baseline)
    const newer = [...diff.added, ...diff.grown]
    if (newer.length > 0) {
      fail(
        block,
        `A new copy (the baseline only shrinks). Use ${block.door}.`,
        newer.map(
          (rel) => `  ${rel}: ${counts[rel]} (baseline ${block.baseline?.[rel] ?? 0})\n${describeHits(rel, counted.get(rel) ?? [])}`,
        ),
      )
    }
    const stale = [...diff.shrunk, ...diff.gone]
    if (stale.length > 0) {
      fail(
        block,
        'Fewer copies than the baseline: lower it to the tree in this commit (gates spec, settled 9).',
        stale.map((rel) => `  ${rel}: ${counts[rel] ?? 0} (baseline ${block.baseline?.[rel]})`),
      )
    }
  }
}

function checkAllowances(block: Block): void {
  const found = scan(block)
  const stale = Object.keys(block.allowed ?? {}).filter((rel) => !found.has(rel))
  if (stale.length > 0) {
    fail(block, 'An allowed file no longer matches: delete its entry.', stale.map((rel) => `  ${rel}`))
  }
}

function checkPattern(block: Block): void {
  for (const line of block.catches) expect({ line, hits: hitsOf(block, line).length > 0 }).toEqual({ line, hits: true })
  for (const line of block.passes) expect({ line, hits: hitsOf(block, line).length }).toEqual({ line, hits: 0 })
}

describe('shared-helper gates', () => {
  it('scans the tree', () => {
    expect(FILES.length).toBeGreaterThan(2000)
    const rels = new Set(FILES.map((f) => f.rel))
    for (const rel of ['lib/error-utils.ts', 'server/main.ts', 'web/src/app/app.ts']) {
      expect(rels.has(rel)).toBe(true)
    }
  })

  for (const block of BLOCKS) {
    describe(`${block.name} (${block.baseline === undefined ? 'strict' : 'tolerant'})`, () => {
      it('no copy beyond the door, its allowances and its baseline', () => checkBlock(block))
      if (block.allowed) it('every allowance still applies', () => checkAllowances(block))
      it('the pattern catches a copy and lets the door through', () => checkPattern(block))
    })
  }
})

// ─── Singleton names ─────────────────────────────────────────────────────────

/**
 * §7 `singleton-names`: two createKeyedLock / createSingleFlight / createCache /
 * processSingleton calls with the same literal name share one piece of state.
 * Each helper keeps its state under `<helper>.<name>`, so names collide within
 * a helper, and with a processSingleton of the full key.
 */
const SINGLETON_CALL =
  /\b(createKeyedLock|createSingleFlight|createCache|processSingleton)\s*(?:<[^;{}]*?>)?\(\s*(['"`])([^'"`$\\]*)\2\s*[,)]/g
const SINGLETON_PREFIX: Record<string, string> = {
  createKeyedLock: 'keyed-lock.',
  createSingleFlight: 'single-flight.',
  createCache: 'cache.',
  processSingleton: '',
}

function singletonKeys(files: { rel: string; code: string }[]): Map<string, string[]> {
  const keys = new Map<string, string[]>()
  for (const { rel, code } of files) {
    for (const m of code.matchAll(SINGLETON_CALL)) {
      const key = SINGLETON_PREFIX[m[1]] + m[3]
      keys.set(key, [...(keys.get(key) ?? []), `${rel}:${lineOf(code, m.index ?? 0)}`])
    }
  }
  return keys
}

function duplicates(keys: Map<string, string[]>): string[] {
  return [...keys].filter(([, sites]) => sites.length > 1).map(([key, sites]) => `  ${key}: ${sites.join(', ')}`)
}

describe('singleton-names (strict)', () => {
  it('no two calls share a literal name', () => {
    const keys = singletonKeys(FILES)
    expect(keys.size).toBeGreaterThan(30)
    const dupes = duplicates(keys)
    if (dupes.length > 0) {
      throw new Error(
        `[singleton-names] Two calls share one name, so they share one piece of state. ` +
          `Give each a name of its own, after its module.\n${dupes.join('\n')}\n\nSee ${RULES}.`,
      )
    }
  })

  it('the pattern catches a shared name', () => {
    const sample = [
      { rel: 'a.ts', code: "const lock = createKeyedLock('x.writes')" },
      { rel: 'b.ts', code: "const m = processSingleton<Map<string, Promise<void>>>('keyed-lock.x.writes', () => new Map())" },
      { rel: 'c.ts', code: "const c = createCache<string>('x.writes', { maxEntries: 8 })" },
      { rel: 'd.ts', code: 'const t = processSingleton(`x.${name}`, () => 1)' },
    ]
    expect(duplicates(singletonKeys(sample))).toEqual(['  keyed-lock.x.writes: a.ts:1, b.ts:1'])
  })
})
