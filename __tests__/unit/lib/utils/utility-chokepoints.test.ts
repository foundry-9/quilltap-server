/**
 * @jest-environment node
 *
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
 * Scanned: `lib app components hooks instrumentation.ts first-startup`, tests
 * left out, comments stripped. `lib/char-insert/`, `lib/slash-commands/`,
 * `lib/smart-typography/` and `lib/punctuation-lint/` may not import `@/lib/*`
 * (eslint.config.mjs), so they cannot use a door and are not scanned (§3).
 */

import { compareWithBaseline, readSourceFiles, stripComments } from '../../../helpers/source-tree'

const RULES = 'docs/developer/rules/platform.md, "Shared helpers (`lib/utils/`)"'

const SCAN = {
  roots: ['lib', 'app', 'components', 'hooks', 'instrumentation.ts', 'first-startup'],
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
      'app/api/v1/system/directories/handler.ts': 'path (§5.1)',
      'lib/folder-browser/view.ts': 'path (§5.1)',
      'components/library/LibraryBrowser.tsx':
        'path: a store\'s file names, as the folder browser sorts them (§5.1; seen once the pattern widened, §9 Phase 11)',
      // vocabulary — names the code ships.
      'components/settings/api-keys/ApiKeyModal.tsx': 'vocabulary: provider display names (§9, Phase 2)',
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
      'components/chat/diagrams/export-png.ts':
        'fontDataUrls: a client memo, one per page, that keeps a font and forgets a failure (§7)',
      'lib/logging/transports/file.ts':
        'per-stem write queues on the transport instance, seeded with its init and never cleared (§9, Phase 3)',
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
      'app/api/v1/system/restore/route.ts': 1,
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
      'lib/file-storage/watcher.ts': 3,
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
      'app/api/v1/chats/[id]/actions/retry-image-uncensored.ts': 1,
      'components/agent-stream/parse-agent-stream.ts': 1,
      'components/brahma-console/brahma-sql-tool-call.ts': 1,
      'components/chat/ToolMessage.tsx': 1,
      'components/custom-tools/ProvingBench.tsx': 1,
      'lib/brahma-console/context-remap.ts': 1,
      'lib/calliope/proposals.ts': 2,
      'lib/chat/character-keyed-fields.ts': 1,
      'lib/chat/stream-frames.ts': 1,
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
      'app/api/v1/chats/route.ts': 'search: the chat-title filter (§5.7)',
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
]

/**
 * The error-message family is gated on its own below: its baseline is the
 * codemod's work list (§5.3), batch by batch, to zero in Phase 12e, when the
 * ESLint rule replaces this block (settled 3).
 */
const ERROR_MESSAGE: Block = {
  name: 'error-message',
  door:
    'getErrorMessage(e, fallback?) for text, toError(e) for the logger (lib/error-utils.ts); ' +
    'scripts/codemods/error-message.ts rewrites a batch of directories',
  // §1 row 3's loose form and row 3b, across line breaks, for an identifier,
  // `this` or a property chain.
  patterns: [
    /((?:this|[\w$]+)(?:\??\.[\w$]+)*)\s+instanceof\s+Error\s*\?\s*\1\.message\s*:/,
    /((?:this|[\w$]+)(?:\??\.[\w$]+)*)\s+instanceof\s+Error\s*\?\s*\1\s*:\s*undefined\b/,
  ],
  homes: ['lib/error-utils.ts'],
  // The inline copies left, per file: 1,666 in 669 files at Phase 11. Phases 12a–12e
  // lower it batch by batch (§5.3); 12e removes this block for the ESLint rule.
  baseline: {
    'app/api/plugin-routes/[...path]/route.ts': 1,
    'app/api/themes/assets/[...path]/route.ts': 2,
    'app/api/themes/fonts/[...path]/route.ts': 2,
    'app/api/v1/api-keys/[id]/route.ts': 5,
    'app/api/v1/api-keys/route.ts': 7,
    'app/api/v1/characters/[id]/avatar-rolls/[fileId]/route.ts': 2,
    'app/api/v1/characters/[id]/avatar-rolls/route.ts': 2,
    'app/api/v1/characters/[id]/handlers/delete.ts': 1,
    'app/api/v1/characters/[id]/handlers/get.ts': 7,
    'app/api/v1/characters/[id]/handlers/post.ts': 9,
    'app/api/v1/characters/[id]/photos/[linkId]/route.ts': 2,
    'app/api/v1/characters/[id]/photos/route.ts': 4,
    'app/api/v1/characters/[id]/plugin-data/[pluginName]/route.ts': 3,
    'app/api/v1/characters/[id]/plugin-data/route.ts': 2,
    'app/api/v1/characters/[id]/prompts/[promptId]/route.ts': 2,
    'app/api/v1/characters/[id]/prompts/route.ts': 1,
    'app/api/v1/characters/[id]/scenarios/route.ts': 2,
    'app/api/v1/characters/[id]/subprompts/[subpromptId]/route.ts': 3,
    'app/api/v1/characters/[id]/subprompts/route.ts': 2,
    'app/api/v1/characters/[id]/wardrobe-images/route.ts': 2,
    'app/api/v1/characters/handlers/get.ts': 1,
    'app/api/v1/characters/handlers/post.ts': 3,
    'app/api/v1/chat-files/[id]/route.ts': 2,
    'app/api/v1/chats/[id]/actions/avatars.ts': 2,
    'app/api/v1/chats/[id]/actions/bulk.ts': 1,
    'app/api/v1/chats/[id]/actions/danger-classification.ts': 1,
    'app/api/v1/chats/[id]/actions/disguise.ts': 3,
    'app/api/v1/chats/[id]/actions/documents.ts': 5,
    'app/api/v1/chats/[id]/actions/export-markdown.ts': 1,
    'app/api/v1/chats/[id]/actions/memories.ts': 2,
    'app/api/v1/chats/[id]/actions/merge.ts': 1,
    'app/api/v1/chats/[id]/actions/outfit.ts': 5,
    'app/api/v1/chats/[id]/actions/participants.ts': 2,
    'app/api/v1/chats/[id]/actions/photo-albums.ts': 1,
    'app/api/v1/chats/[id]/actions/recall-replay.ts': 1,
    'app/api/v1/chats/[id]/actions/regenerate-avatar.ts': 2,
    'app/api/v1/chats/[id]/actions/render-conversation.ts': 1,
    'app/api/v1/chats/[id]/actions/save-image.ts': 1,
    'app/api/v1/chats/[id]/actions/scenario.ts': 2,
    'app/api/v1/chats/[id]/actions/state.ts': 1,
    'app/api/v1/chats/[id]/actions/story-background.ts': 3,
    'app/api/v1/chats/[id]/actions/title.ts': 1,
    'app/api/v1/chats/[id]/actions/toggle-avatar-generation.ts': 3,
    'app/api/v1/chats/[id]/actions/visit.ts': 1,
    'app/api/v1/chats/[id]/autonomous-room/route.ts': 10,
    'app/api/v1/chats/[id]/files/route.ts': 3,
    'app/api/v1/chats/[id]/handlers/delete.ts': 1,
    'app/api/v1/chats/[id]/handlers/get.ts': 4,
    'app/api/v1/chats/[id]/helpers.ts': 3,
    'app/api/v1/chats/[id]/messages/[messageId]/route.ts': 8,
    'app/api/v1/chats/[id]/qtap-target/route.ts': 1,
    'app/api/v1/chats/route.ts': 5,
    'app/api/v1/files/[id]/actions/delete.ts': 3,
    'app/api/v1/files/[id]/actions/download.ts': 1,
    'app/api/v1/files/[id]/actions/thumbnail.ts': 1,
    'app/api/v1/files/[id]/shared.ts': 4,
    'app/api/v1/files/actions/upload.ts': 1,
    'app/api/v1/files/handlers/get.ts': 1,
    'app/api/v1/files/proxy/[...key]/route.ts': 2,
    'app/api/v1/groups/[id]/actions/state.ts': 1,
    'app/api/v1/groups/actions/scenarios.ts': 1,
    'app/api/v1/groups/route.ts': 1,
    'app/api/v1/help-docs/[id]/route.ts': 1,
    'app/api/v1/help-docs/route.ts': 3,
    'app/api/v1/images/[id]/route.ts': 3,
    'app/api/v1/images/route.ts': 1,
    'app/api/v1/llm-logs/[id]/route.ts': 2,
    'app/api/v1/llm-logs/route.ts': 1,
    'app/api/v1/memories/[id]/route.ts': 2,
    'app/api/v1/memories/route.ts': 6,
    'app/api/v1/messages/[id]/route.ts': 6,
    'app/api/v1/messages/route.ts': 2,
    'app/api/v1/model-classes/route.ts': 1,
    'app/api/v1/models/route.ts': 2,
    'app/api/v1/mount-points/[id]/blobs/route.ts': 1,
    'app/api/v1/mount-points/[id]/files/route.ts': 1,
    'app/api/v1/mount-points/[id]/route.ts': 5,
    'app/api/v1/mount-points/route.ts': 4,
    'app/api/v1/photos/[id]/route.ts': 3,
    'app/api/v1/photos/route.ts': 3,
    'app/api/v1/plugins/[name]/route.ts': 3,
    'app/api/v1/plugins/route.ts': 2,
    'app/api/v1/projects/[id]/actions/background.ts': 1,
    'app/api/v1/projects/[id]/actions/chats.ts': 1,
    'app/api/v1/projects/[id]/actions/files.ts': 1,
    'app/api/v1/projects/[id]/actions/project-crud.ts': 2,
    'app/api/v1/projects/[id]/actions/roster.ts': 1,
    'app/api/v1/projects/route.ts': 2,
    'app/api/v1/providers/route.ts': 1,
    'app/api/v1/roleplay-templates/route.ts': 2,
    'app/api/v1/scenario-builder/route.ts': 3,
    'app/api/v1/scenarios/route.ts': 1,
    'app/api/v1/settings/chat/route.ts': 1,
    'app/api/v1/settings/general-state/route.ts': 3,
    'app/api/v1/settings/text-replacements/[id]/route.ts': 2,
    'app/api/v1/settings/text-replacements/route.ts': 3,
    'app/api/v1/system/autonomous-rooms/route.ts': 2,
    'app/api/v1/system/backup/[id]/route.ts': 1,
    'app/api/v1/system/backup/route.ts': 1,
    'app/api/v1/system/conversation-summaries/route.ts': 1,
    'app/api/v1/system/data-dir/route.ts': 1,
    'app/api/v1/system/directories/handler.ts': 1,
    'app/api/v1/system/dynamic-backgrounds/route.ts': 1,
    'app/api/v1/system/restore/route.ts': 3,
    'app/api/v1/system/unlock/route.ts': 19,
    'app/api/v1/terminals/[id]/route.ts': 5,
    'app/api/v1/terminals/route.ts': 2,
    'app/api/v1/themes/[themeId]/route.ts': 3,
    'app/api/v1/themes/route.ts': 4,
    'app/api/v1/tools/route.ts': 6,
    'app/api/v1/ui/search/route.ts': 1,
    'app/aurora/AuroraView.tsx': 7,
    'app/aurora/[id]/cards/MetadataCard.tsx': 1,
    'app/aurora/[id]/components/ExternalPromptDialog.tsx': 1,
    'app/aurora/[id]/components/RehydrateBundleDialog.tsx': 1,
    'app/aurora/[id]/components/VaultRepairCard.tsx': 1,
    'app/aurora/[id]/hooks/useCharacterAutosave.ts': 3,
    'app/aurora/new/NewCharacterView.tsx': 1,
    'app/aurora/shared/save-generated-physical-description.ts': 1,
    'app/aurora/shared/save-generated-scenarios.ts': 1,
    'app/aurora/shared/save-generated-wardrobe.ts': 1,
    'app/generate-image/GenerateImageView.tsx': 1,
    'app/photos/PhotosView.tsx': 3,
    'app/salon/SalonListView.tsx': 2,
    'app/salon/[id]/SalonView.tsx': 1,
    'app/salon/[id]/components/ChatModals.tsx': 1,
    'app/salon/[id]/components/CourierBubble.tsx': 3,
    'app/salon/[id]/components/SaveImageDialog.tsx': 2,
    'app/salon/[id]/hooks/useChatData.ts': 3,
    'app/salon/[id]/hooks/useConciergeRetry.ts': 2,
    'app/salon/[id]/hooks/useDocumentMode.ts': 1,
    'app/salon/[id]/hooks/useFileAttachments.ts': 4,
    'app/salon/[id]/hooks/useImpersonationVoice.ts': 1,
    'app/salon/[id]/hooks/useMessageActions.ts': 4,
    'app/salon/[id]/hooks/useRegeneration.ts': 1,
    'app/salon/[id]/hooks/useTerminalMode.ts': 1,
    'app/scriptorium/components/DirectoryPicker.tsx': 1,
    'components/agent-stream/useAgentStreamRun.ts': 1,
    'components/brahma-console/BrahmaConsolePanel.tsx': 1,
    'components/brahma-console/WritingOutputCard.tsx': 1,
    'components/brahma-console/hooks/useBrahmaConsoleStreaming.ts': 1,
    'components/brahma-console/hooks/useConsoleAttachments.ts': 2,
    'components/character/character-conversations-tab.tsx': 2,
    'components/characters/RenameReplaceTab.tsx': 2,
    'components/characters/ai-wizard/steps/DescriptionSourceStep.tsx': 2,
    'components/characters/optimizer/hooks/useCharacterOptimizer.ts': 2,
    'components/characters/system-prompts-editor/hooks/useSystemPrompts.ts': 3,
    'components/chat/AddCharacterDialog.tsx': 2,
    'components/chat/BulkCharacterReplaceModal.tsx': 2,
    'components/chat/ChatCostSummary.tsx': 1,
    'components/chat/ChatGalleryImageViewModal.tsx': 2,
    'components/chat/ChatRenameModal.tsx': 2,
    'components/chat/ChatScenarioControl.tsx': 1,
    'components/chat/CreateNPCDialog.tsx': 2,
    'components/chat/ImageModal.tsx': 5,
    'components/chat/InformDialog.tsx': 1,
    'components/chat/InsertAnnouncementDialog.tsx': 2,
    'components/chat/RngDropdown.tsx': 1,
    'components/chat/diagrams/DiagramBlock.tsx': 3,
    'components/chat/diagrams/DiagramLightbox.tsx': 1,
    'components/chat/diagrams/export-png.ts': 2,
    'components/chat/diagrams/render-graphviz.ts': 1,
    'components/chat/lexical/slash-commands/context.ts': 1,
    'components/files/FilePreview/FilePreviewPdf.tsx': 2,
    'components/files/FilePreview/hooks/useFileActions.ts': 3,
    'components/files/FilePreview/hooks/useFilePreview.ts': 1,
    'components/files/useProjectFileUpload.ts': 1,
    'components/help-chat/hooks/useHelpChatStreaming.ts': 1,
    'components/images/DeletedImagePlaceholder.tsx': 1,
    'components/images/PhotoGalleryModal.tsx': 4,
    'components/images/avatar-selector.tsx': 1,
    'components/images/embedded-gallery/EmbeddedPhotoGallery.tsx': 1,
    'components/images/embedded-gallery/hooks/useAvatarRolls.ts': 3,
    'components/images/embedded-gallery/hooks/useGalleryData.ts': 7,
    'components/images/embedded-gallery/hooks/useWardrobeImages.ts': 1,
    'components/images/image-detail/ImageDetailModal.tsx': 1,
    'components/images/image-detail/hooks/useImageActions.ts': 6,
    'components/images/image-gallery.tsx': 3,
    'components/images/image-generation-dialog.tsx': 1,
    'components/images/image-upload-dialog.tsx': 1,
    'components/import/memory-creation-dialog.tsx': 1,
    'components/inventory/hooks/useInventoryItemActions.ts': 1,
    'components/item-browser/DestinationPickerDialog.tsx': 1,
    'components/item-browser/ItemImageViewer.tsx': 1,
    'components/item-browser/item-tier.ts': 1,
    'components/new-chat/AutonomousRoomCard.tsx': 1,
    'components/new-chat/hooks/useNewChat.ts': 1,
    'components/profile/DataDirectorySection.tsx': 2,
    'components/profile/ProfileEditSection.tsx': 2,
    'components/providers/qtap-link-provider.tsx': 1,
    'components/providers/theme/ThemeProvider.tsx': 1,
    'components/scenario-builder/SaveScenarioDialog.tsx': 1,
    'components/scenarios/use-scenario-mutator.ts': 4,
    'components/settings/AestheticEditorField.tsx': 2,
    'components/settings/ai-import/hooks/useAIImport.ts': 4,
    'components/settings/appearance/components/ThemeBrowser.tsx': 1,
    'components/settings/connection-profiles/index.tsx': 1,
    'components/settings/prompts/hooks/usePrompts.ts': 1,
    'components/setup-wizard/steps/ApiKeyEntryStep.tsx': 1,
    'components/setup-wizard/steps/EmbeddingProviderStep.tsx': 1,
    'components/setup-wizard/steps/ImageProviderStep.tsx': 1,
    'components/setup-wizard/steps/ModelSelectionStep.tsx': 1,
    'components/setup-wizard/steps/ProviderSelectionStep.tsx': 2,
    'components/setup-wizard/steps/TestConfirmStep.tsx': 4,
    'components/startup/plugin-initializer.tsx': 1,
    'components/startup/startup-notices.ts': 1,
    'components/state/StateEditorModal.tsx': 5,
    'components/tags/tag-editor.tsx': 2,
    'components/theme-editor/DraftList.tsx': 1,
    'components/theme-editor/assets/FontsSection.tsx': 1,
    'components/theme-editor/assets/use-draft-operations.ts': 1,
    'components/tools/search-replace/hooks/useSearchReplace.ts': 2,
    'components/tools/tool-settings/ProjectToolSettingsModal.tsx': 1,
    'components/wardrobe/AvatarGenerationPane.tsx': 1,
    'components/wardrobe/WardrobeBrowser.tsx': 2,
    'components/wardrobe/WardrobeTransferDialog.tsx': 1,
    'components/wardrobe/hooks/useWardrobeItemActions.ts': 1,
    'components/wardrobe/import-from-image-modal.tsx': 2,
    'components/wardrobe/wardrobe-item-editor/WardrobeItemImageSection.tsx': 4,
    'components/workspace/StandaloneDocumentView.tsx': 1,
    'first-startup/index.ts': 6,
    'hooks/useAutonomousRoomAction.ts': 1,
    'hooks/useCopyToClipboard.ts': 1,
    'hooks/useShare.ts': 1,
    'hooks/useStoryBackground.ts': 1,
    'instrumentation.ts': 43,
    'lib/api/agent-run-stream.ts': 2,
    'lib/api/file-op-failure.ts': 1,
    'lib/api/instance-setting-handlers.ts': 2,
    'lib/api/middleware/context.ts': 1,
    'lib/api/request-body.ts': 1,
    'lib/api/state-handlers.ts': 1,
    'lib/api/store-admin-failure.ts': 2,
    'lib/atlas/pool.ts': 2,
    'lib/background-jobs/child/crash-containment.ts': 1,
    'lib/background-jobs/handlers/autonomous-room-announce.ts': 1,
    'lib/background-jobs/handlers/autonomous-room-schedule-tick.ts': 1,
    'lib/background-jobs/handlers/autonomous-room-turn.ts': 2,
    'lib/background-jobs/handlers/autonomous-run-start.ts': 1,
    'lib/background-jobs/handlers/context-summary.ts': 1,
    'lib/background-jobs/handlers/conversation-render.ts': 1,
    'lib/background-jobs/handlers/embedding-generate.ts': 5,
    'lib/background-jobs/handlers/embedding-refit.ts': 2,
    'lib/background-jobs/handlers/embedding-reindex.ts': 3,
    'lib/background-jobs/handlers/llm-log-cleanup.ts': 1,
    'lib/background-jobs/handlers/memory-extraction.ts': 2,
    'lib/background-jobs/handlers/memory-maintenance.ts': 1,
    'lib/background-jobs/handlers/memory-regenerate-all.ts': 3,
    'lib/background-jobs/handlers/regenerate-conversation-summaries.ts': 1,
    'lib/background-jobs/handlers/scene-state-tracking.ts': 2,
    'lib/background-jobs/maintenance/collapse-stale-chat-assets.ts': 1,
    'lib/background-jobs/maintenance/collapse-stale-chat-caches.ts': 1,
    'lib/background-jobs/maintenance/fold-catchup.ts': 2,
    'lib/background-jobs/maintenance/sweep-orphaned-thumbnails.ts': 1,
    'lib/background-jobs/queue-service.ts': 5,
    'lib/background-jobs/scheduled-autonomous-rooms.ts': 1,
    'lib/background-jobs/scheduled-cleanup.ts': 2,
    'lib/background-jobs/scheduled-danger-scan.ts': 2,
    'lib/background-jobs/scheduled-maintenance.ts': 4,
    'lib/backup/backup-service.ts': 8,
    'lib/backup/insert-policy.ts': 1,
    'lib/backup/restore/archive.ts': 1,
    'lib/backup/restore/delete-service.ts': 4,
    'lib/backup/restore/restore.ts': 24,
    'lib/backup/restore/uuid-remap.ts': 1,
    'lib/backup/temporary-storage.ts': 1,
    'lib/cascade-delete.ts': 10,
    'lib/characters/archive-format.ts': 1,
    'lib/characters/archive-reencrypt.ts': 1,
    'lib/characters/archive-service.ts': 7,
    'lib/characters/outward/cast.ts': 2,
    'lib/characters/vault/health.ts': 1,
    'lib/characters/vault/layout.ts': 1,
    'lib/characters/vault/parsers.ts': 1,
    'lib/characters/vault/readers.ts': 2,
    'lib/chat-files-v2.ts': 2,
    'lib/chat-utils.ts': 1,
    'lib/chat/auto-title.ts': 1,
    'lib/chat/context-summary.ts': 1,
    'lib/chat/context/compression.ts': 2,
    'lib/chat/context/knowledge-injector.ts': 1,
    'lib/chat/context/turn-compression.ts': 2,
    'lib/chat/file-attachment-fallback.ts': 3,
    'lib/chat/opening/cast.ts': 1,
    'lib/chat/opening/green-room/model.ts': 1,
    'lib/chat/opening/narrator-frames.ts': 1,
    'lib/chat/opening/run.ts': 1,
    'lib/chat/salon-avatar-loader.ts': 2,
    'lib/chat/stream-frames.ts': 1,
    'lib/chat/tool-executor.ts': 5,
    'lib/chat/transcript-projection.ts': 2,
    'lib/chat/turn-manager/cycle-order.ts': 1,
    'lib/database/backends/sqlite/backend.ts': 21,
    'lib/database/backends/sqlite/child-client.ts': 1,
    'lib/database/backends/sqlite/client.ts': 7,
    'lib/database/backends/sqlite/cold-open-retry.ts': 1,
    'lib/database/backends/sqlite/instance-lock-core.ts': 7,
    'lib/database/backends/sqlite/instance-lock.ts': 4,
    'lib/database/backends/sqlite/json-columns.ts': 1,
    'lib/database/backends/sqlite/physical-backup.ts': 4,
    'lib/database/backends/sqlite/readonly-query-client.ts': 3,
    'lib/database/backends/sqlite/regexp-function.ts': 1,
    'lib/database/backends/sqlite/sibling-client.ts': 2,
    'lib/database/config.ts': 1,
    'lib/database/document-store-overlay.ts': 4,
    'lib/database/manager.ts': 2,
    'lib/database/repositories/characters.repository.ts': 1,
    'lib/database/repositories/chat-avatar-timeline.repository.ts': 1,
    'lib/database/repositories/chat-disguise-timeline.repository.ts': 1,
    'lib/database/repositories/chat-wardrobe-history.repository.ts': 1,
    'lib/database/repositories/chats-search.ops.ts': 1,
    'lib/database/repositories/chats.repository.ts': 6,
    'lib/database/repositories/doc-mount-blobs.repository.ts': 11,
    'lib/database/repositories/doc-mount-file-links.repository.ts': 1,
    'lib/database/repositories/doc-mount-folders.repository.ts': 2,
    'lib/database/repositories/doc-mount-link-projection.ts': 1,
    'lib/database/repositories/index.ts': 1,
    'lib/database/repositories/ledger-upsert.ts': 1,
    'lib/database/repositories/llm-logs.repository.ts': 1,
    'lib/database/repositories/provider-models.repository.ts': 1,
    'lib/database/repositories/store-backed.repository.ts': 2,
    'lib/database/repositories/terminal-sessions.repository.ts': 2,
    'lib/database/repositories/users.repository.ts': 1,
    'lib/database/repositories/wardrobe.repository.ts': 2,
    'lib/database/schema-translator.ts': 1,
    'lib/disguises/ledger-loader.ts': 1,
    'lib/disguises/pool.ts': 2,
    'lib/doc-edit/markdown-parser.ts': 1,
    'lib/doc-edit/mime-registry.ts': 1,
    'lib/doc-edit/path-resolver.ts': 1,
    'lib/doc-edit/reindex-file.ts': 1,
    'lib/dynamic-backgrounds/compose.ts': 3,
    'lib/embedding/builtin-refit-policy.ts': 1,
    'lib/embedding/embedding-job-scheduler.ts': 1,
    'lib/embedding/embedding-service.ts': 4,
    'lib/embedding/reapply-profile.ts': 7,
    'lib/embedding/search-degradation-log.ts': 2,
    'lib/embedding/vector-store.ts': 1,
    'lib/export/ndjson-writer.ts': 19,
    'lib/export/quilltap-export-service.ts': 1,
    'lib/fetch-helpers.ts': 1,
    'lib/file-storage/backends/local/index.ts': 6,
    'lib/file-storage/backends/local/retry.ts': 1,
    'lib/file-storage/character-vault-bridge.ts': 1,
    'lib/file-storage/commonplace-digest-vault-bridge.ts': 3,
    'lib/file-storage/conversation-summary-vault-bridge.ts': 3,
    'lib/file-storage/manager.ts': 8,
    'lib/file-storage/project-store-bridge.ts': 1,
    'lib/file-storage/reconciliation.ts': 6,
    'lib/file-storage/scanner.ts': 1,
    'lib/file-storage/store-blob.ts': 1,
    'lib/file-storage/watcher.ts': 8,
    'lib/files/atomic-write-core.ts': 1, // moved with the body from atomic-write.ts (instance-core §6 Phase 11)
    'lib/files/get-file-associations.ts': 1,
    'lib/files/llm-image-budget.ts': 1,
    'lib/files/overwrite-utils.ts': 2,
    'lib/files/stray-files.ts': 2,
    'lib/files/thumbnail-utils.ts': 1,
    'lib/files/webp-conversion.ts': 1,
    'lib/help-chat/context-resolver.ts': 1,
    'lib/help-search.ts': 1,
    'lib/help/help-doc-sync.ts': 5,
    'lib/hooks/use-open-document-from-search.ts': 1,
    'lib/hooks/use-owner-store-links.ts': 1,
    'lib/image-gen/aesthetic.ts': 3,
    'lib/image-gen/appearance-resolution.ts': 3,
    'lib/image-gen/avatar-cache.ts': 1,
    'lib/image-gen/huggingface-lookup.ts': 2,
    'lib/images-v2.ts': 1,
    'lib/import/quilltap-import/execute.ts': 18,
    'lib/import/quilltap-import/import-characters.ts': 6,
    'lib/import/quilltap-import/import-configuration.ts': 6,
    'lib/import/quilltap-import/import-disguise-timeline.ts': 2,
    'lib/import/quilltap-import/import-document-stores.ts': 7,
    'lib/import/quilltap-import/import-entities.ts': 4,
    'lib/import/quilltap-import/import-files.ts': 2,
    'lib/import/quilltap-import/import-wardrobe-images.ts': 2,
    'lib/import/quilltap-import/reconcile.ts': 8,
    'lib/import/quilltap-import/validation.ts': 2,
    'lib/inventory/apply-defaults.ts': 3,
    'lib/inventory/equip-effects.ts': 1,
    'lib/inventory/image-description.ts': 1,
    'lib/inventory/pool.ts': 2,
    'lib/inventory/prompt-section.ts': 1,
    'lib/inventory/roster-gate.ts': 1,
    'lib/inventory/title-lint-documents.ts': 2,
    'lib/inventory/title-lint.ts': 2,
    'lib/inventory/vault-readers.ts': 1,
    'lib/llm/cheap-model-resolver.ts': 1,
    'lib/llm/errors.ts': 5,
    'lib/llm/fallback/engine.ts': 3,
    'lib/llm/local-parallel-calls.ts': 1,
    'lib/llm/local-reachability.ts': 1,
    'lib/llm/logged-send.ts': 1,
    'lib/llm/model-catalog.ts': 5,
    'lib/llm/native-web-search.ts': 1,
    'lib/llm/output-ceiling.ts': 1,
    'lib/llm/plugin-factory.ts': 3,
    'lib/llm/pricing-fetcher.ts': 3,
    'lib/llm/tool-reliability.ts': 1,
    'lib/logging/transports/file.ts': 3,
    'lib/memory/admission/admit.ts': 1,
    'lib/memory/admission/apply.ts': 1,
    'lib/memory/admission/consolidation-writes.ts': 1,
    'lib/memory/admission/neighbours.ts': 1,
    'lib/memory/admission/prepare.ts': 2,
    'lib/memory/admission/rate-ledger.ts': 1,
    'lib/memory/admission/staleness-writes.ts': 1,
    'lib/memory/admission/update-memory.ts': 1,
    'lib/memory/anchor-gate-probe.ts': 1,
    'lib/memory/cheap-llm-tasks/canon.ts': 1,
    'lib/memory/cheap-llm-tasks/consolidation-tasks.ts': 1,
    'lib/memory/cheap-llm-tasks/core-execution.ts': 1,
    'lib/memory/commonplace-mirror.ts': 4,
    'lib/memory/consolidation.ts': 3,
    'lib/memory/extraction/catchup.ts': 1,
    'lib/memory/extraction/context.ts': 2,
    'lib/memory/extraction/cursor-bundle.ts': 3,
    'lib/memory/extraction/dry-run.ts': 2,
    'lib/memory/extraction/fold.ts': 2,
    'lib/memory/extraction/passes/episode-fold.ts': 1,
    'lib/memory/extraction/rate-limit.ts': 1,
    'lib/memory/extraction/route.ts': 1,
    'lib/memory/extraction/run.ts': 1,
    'lib/memory/extraction/staleness.ts': 1,
    'lib/memory/index-store/memory-index.ts': 1,
    'lib/memory/maintenance/fold-near-duplicates.ts': 2,
    'lib/memory/maintenance/ledger.ts': 1,
    'lib/memory/maintenance/run.ts': 2,
    'lib/memory/maintenance/scheduler.ts': 3,
    'lib/memory/maintenance/triggers.ts': 1,
    'lib/memory/recall/assemble.ts': 2,
    'lib/memory/recall/conversations.ts': 1,
    'lib/memory/recall/deliver.ts': 2,
    'lib/memory/recall/query.ts': 3,
    'lib/memory/recall/recap.ts': 3,
    'lib/memory/retire.ts': 1,
    'lib/memory/time/calendar-refresh.ts': 1,
    'lib/mount-index/blob-transcode.ts': 1,
    'lib/mount-index/conversion.ts': 9,
    'lib/mount-index/converters/docx-converter.ts': 2,
    'lib/mount-index/converters/markdown-converter.ts': 1,
    'lib/mount-index/converters/pdf-converter.ts': 2,
    'lib/mount-index/database-store.ts': 2,
    'lib/mount-index/embedding-scheduler.ts': 2,
    'lib/mount-index/file-ops.ts': 5,
    'lib/mount-index/folder-ops.ts': 4,
    'lib/mount-index/folder-paths.ts': 1,
    'lib/mount-index/general-state.ts': 1,
    'lib/mount-index/item-images-route.ts': 1,
    'lib/mount-index/item-tiers.ts': 1,
    'lib/mount-index/item-transfer.ts': 3,
    'lib/mount-index/link-groups.ts': 1,
    'lib/mount-index/mount-chunk-cache.ts': 1,
    'lib/mount-index/persistent-target.ts': 1,
    'lib/mount-index/post-write-reindex.ts': 2,
    'lib/mount-index/reach.ts': 1,
    'lib/mount-index/reindex.ts': 2,
    'lib/mount-index/scan-runner.ts': 2,
    'lib/mount-index/scanner.ts': 7,
    'lib/mount-index/scenario-item-route-factory.ts': 6,
    'lib/mount-index/scenarios-common.ts': 1,
    'lib/mount-index/searchable-stores.ts': 1,
    'lib/mount-index/shared-wardrobe.ts': 1,
    'lib/mount-index/store-admin.ts': 10,
    'lib/mount-index/store-file.ts': 4,
    'lib/mount-index/store-write-guard.ts': 1,
    'lib/mount-index/sync/index.ts': 1,
    'lib/mount-index/sync/walk-disk.ts': 2,
    'lib/mount-index/tiered-mount-pool.ts': 1,
    'lib/mount-index/vault-projection.ts': 1,
    'lib/mount-index/watcher.ts': 4,
    'lib/pascal/tool-draft.ts': 1,
    'lib/photos/auto-describe-attachment.ts': 3,
    'lib/photos/character-gallery-service.ts': 1,
    'lib/photos/chat-gallery.ts': 6,
    'lib/photos/photo-link-summary.ts': 1,
    'lib/photos/save-image-to-album.ts': 2,
    'lib/photos/uncensored-images.ts': 1,
    'lib/photos/user-gallery-service.ts': 1,
    'lib/plugins/installer.ts': 5,
    'lib/plugins/provider-registry.ts': 1,
    'lib/plugins/provider-validation.ts': 1,
    'lib/plugins/registry-client.ts': 2,
    'lib/plugins/version-checker.ts': 1,
    'lib/post-office/address.ts': 1,
    'lib/post-office/held-mail.ts': 3,
    'lib/post-office/mailbox.ts': 1,
    'lib/process-lifecycle.ts': 2,
    'lib/progressions/prompt-section.ts': 1,
    'lib/realtime/bus.ts': 1,
    'lib/realtime/upgrade-auth.ts': 1,
    'lib/realtime/ws.ts': 1,
    'lib/research/brief.ts': 2,
    'lib/research/chat-state.ts': 2,
    'lib/research/documents.ts': 1,
    'lib/research/records.ts': 4,
    'lib/research/scope.ts': 1,
    'lib/scriptorium/chat-window.ts': 1,
    'lib/search-replace/global/handler.ts': 1,
    'lib/search-replace/memory-rewrite.ts': 1,
    'lib/search-replace/replace-chat-messages.ts': 1,
    'lib/search-replace/search-replace-service.ts': 3,
    'lib/services/agent-loop/tool-loop-core.ts': 1,
    'lib/services/ai-import.service.ts': 12,
    'lib/services/atlas-lore/atlas-lore.service.ts': 2,
    'lib/services/auto-configure.service.ts': 8,
    'lib/services/brahma-console/inline-profile.ts': 3,
    'lib/services/brahma-console/one-shot.service.ts': 1,
    'lib/services/brahma-console/turn-budget.ts': 1,
    'lib/services/calliope/persona.ts': 3,
    'lib/services/carina/markup-runner.ts': 1,
    'lib/services/character-optimizer.service.ts': 6,
    'lib/services/character-rename.service.ts': 1,
    'lib/services/character-wizard.service.ts': 4,
    'lib/services/chat-message/answer-confirmation.service.ts': 2,
    'lib/services/chat-message/autonomous-room-cron.ts': 1,
    'lib/services/chat-message/autonomous-room.service.ts': 1,
    'lib/services/chat-message/compression-cache.service.ts': 5,
    'lib/services/chat-message/context-builder.service.ts': 1,
    'lib/services/chat-message/courier-transport.service.ts': 1,
    'lib/services/chat-message/danger-orchestrator.service.ts': 1,
    'lib/services/chat-message/message-finalizer.service.ts': 4,
    'lib/services/chat-message/operator-post.service.ts': 3,
    'lib/services/chat-message/orchestrator.service.ts': 1,
    'lib/services/chat-message/pre-compute.service.ts': 1,
    'lib/services/chat-message/primary-stream.service.ts': 4,
    'lib/services/chat-message/recovery.service.ts': 1,
    'lib/services/chat-message/regenerate-swipe-stream.ts': 2,
    'lib/services/chat-message/regenerate-swipe.service.ts': 1,
    'lib/services/chat-message/streaming.service.ts': 6,
    'lib/services/chat-message/tool-execution.service.ts': 1,
    'lib/services/chat-message/turn-orchestrator.service.ts': 2,
    'lib/services/chat-message/turn-outcome.service.ts': 1,
    'lib/services/chat-message/turn-preparation.service.ts': 2,
    'lib/services/chat-message/turn-tools.service.ts': 2,
    'lib/services/console-engine/engine.ts': 4,
    'lib/services/dangerous-content/gatekeeper.service.ts': 2,
    'lib/services/dangerous-content/retry-uncensored.ts': 3,
    'lib/services/external-prompt-generator.service.ts': 2,
    'lib/services/file-content-extractor.ts': 3,
    'lib/services/help-chat/orchestrator.service.ts': 7,
    'lib/services/llm-logging.service.ts': 4,
    'lib/services/markdown-renderer.service.ts': 1,
    'lib/services/scenario-builder/scenario-builder.service.ts': 1,
    'lib/services/system-events.service.ts': 1,
    'lib/services/system-prompt-compiler/character-fanout.ts': 2,
    'lib/services/usage-accounting.service.ts': 1,
    'lib/services/wardrobe-design/wardrobe-design.service.ts': 3,
    'lib/sillytavern/character.ts': 1,
    'lib/spellcheck/useDictionaryFeed.ts': 1,
    'lib/startup/backfill-character-vaults.ts': 2,
    'lib/startup/backfill-group-stores.ts': 1,
    'lib/startup/backfill-project-stores.ts': 1,
    'lib/startup/backfill-upload-blob-text.ts': 3,
    'lib/startup/daily-db-optimize.ts': 7,
    'lib/startup/db-encryption-converter.ts': 3,
    'lib/startup/db-encryption-state.ts': 2,
    'lib/startup/dbkey.ts': 2,
    'lib/startup/enqueue-headshoulders-backfill.ts': 3,
    'lib/startup/ensure-group-scenarios.ts': 2,
    'lib/startup/ensure-project-scenarios.ts': 2,
    'lib/startup/instance-lock-conflict.ts': 2,
    'lib/startup/materialize-cloud-files.ts': 1,
    'lib/startup/migrate-vault-physical-files.ts': 2,
    'lib/startup/move-shared-wardrobe-to-general.ts': 2,
    'lib/startup/pepper-vault.ts': 1,
    'lib/startup/reconcile-chat-message-fts.ts': 1,
    'lib/startup/reconcile-conversation-rendering.ts': 3,
    'lib/startup/reconcile-embedding-dimensions.ts': 2,
    'lib/startup/refresh-vault-wardrobe.ts': 3,
    'lib/startup/rekey-project-roleplay-template-pointers.ts': 2,
    'lib/startup/repair-text-embeddings.ts': 1,
    'lib/startup/seed-initial-data.ts': 12,
    'lib/startup/startup-teardown.ts': 2,
    'lib/startup/sync-conversation-summary-titles.ts': 4,
    'lib/startup/version-guard.ts': 4,
    'lib/startup/watcher-shutdown.ts': 2,
    'lib/state/state-cascade.ts': 2,
    'lib/storyteller/bid-call.ts': 1,
    'lib/storyteller/round.service.ts': 1,
    'lib/subprompts/subprompts.ts': 2,
    'lib/system-tools/ai-import.ts': 1,
    'lib/system-tools/almanack-reports.ts': 4,
    'lib/system-tools/delete-data.ts': 2,
    'lib/system-tools/export.ts': 3,
    'lib/system-tools/import.ts': 7,
    'lib/system-tools/tasks-queue.ts': 4,
    'lib/terminal/pty-manager.ts': 19,
    'lib/terminal/reconcile.ts': 1,
    'lib/terminal/screen.ts': 1,
    'lib/terminal/shell-init.ts': 5,
    'lib/terminal/ws.ts': 1,
    'lib/themes/font-info.ts': 1,
    'lib/themes/registry-trust.ts': 1,
    'lib/tools/handlers/ask-carina-handler.ts': 2,
    'lib/tools/handlers/brahma-lookup-handler.ts': 5,
    'lib/tools/handlers/doc-edit-handler.ts': 1,
    'lib/tools/handlers/doc-edit/blob-handlers.ts': 10,
    'lib/tools/handlers/doc-edit/document-ui-handlers.ts': 3,
    'lib/tools/handlers/doc-edit/file-management-handlers.ts': 6,
    'lib/tools/handlers/doc-edit/markdown-handlers.ts': 2,
    'lib/tools/handlers/doc-edit/photo-handlers.ts': 1,
    'lib/tools/handlers/doc-edit/shared.ts': 3,
    'lib/tools/handlers/doc-edit/text-handlers.ts': 1,
    'lib/tools/handlers/help-navigate-handler.ts': 2,
    'lib/tools/handlers/help-search-handler.ts': 3,
    'lib/tools/handlers/help-settings-handler.ts': 2,
    'lib/tools/handlers/image-generation-handler.ts': 2,
    'lib/tools/handlers/list-mail-handler.ts': 2,
    'lib/tools/handlers/memory-edit-handler.ts': 1,
    'lib/tools/handlers/project-info-handler.ts': 2,
    'lib/tools/handlers/read-conversation-handler.ts': 2,
    'lib/tools/handlers/read-mail-handler.ts': 2,
    'lib/tools/handlers/request-full-context-handler.ts': 2,
    'lib/tools/handlers/research-kit-handler.ts': 1,
    'lib/tools/handlers/rng-handler.ts': 2,
    'lib/tools/handlers/run-sql-handler.ts': 3,
    'lib/tools/handlers/search-scriptorium-handler.ts': 4,
    'lib/tools/handlers/send-mail-handler.ts': 2,
    'lib/tools/handlers/state-handler.ts': 3,
    'lib/tools/handlers/submit-final-response-handler.ts': 2,
    'lib/tools/handlers/terminal-handler.ts': 1,
    'lib/tools/handlers/theme-assist-handler.ts': 1,
    'lib/tools/handlers/upsert-annotation-handler.ts': 2,
    'lib/tools/handlers/wardrobe-archive-handler.ts': 2,
    'lib/tools/handlers/wardrobe-create-handler.ts': 2,
    'lib/tools/handlers/wardrobe-history-handler.ts': 1,
    'lib/tools/handlers/wardrobe-list-handler.ts': 3,
    'lib/tools/handlers/wardrobe-read-handler.ts': 2,
    'lib/tools/handlers/wardrobe-rollback-handler.ts': 1,
    'lib/tools/handlers/wardrobe-take-off-handler.ts': 1,
    'lib/tools/handlers/wardrobe-update-handler.ts': 2,
    'lib/tools/handlers/wardrobe-wear-handler.ts': 1,
    'lib/tools/handlers/web-search-handler.ts': 8,
    'lib/tools/handlers/whisper-handler.ts': 2,
    'lib/tools/operator-form/resolve.ts': 1,
    'lib/tools/plugin-tool-builder.ts': 1,
    'lib/tools/web-capabilities.ts': 1,
    'lib/utils/safe-regex.ts': 1,
    'lib/validation/qtap-schema-validator.ts': 3,
    'lib/wardrobe/avatar-generation.ts': 3,
    'lib/wardrobe/image-analysis.ts': 1,
    'lib/wardrobe/instruction-design/brief.ts': 2,
    'lib/wardrobe/item-images.ts': 5,
    'lib/wardrobe/item-route-steps.ts': 2,
    'lib/wardrobe/outfit-change-effects.ts': 2,
    'lib/wardrobe/pool.ts': 3,
    'lib/wardrobe/routes/analyze-image.ts': 1,
    'lib/wardrobe/routes/preview-avatar.ts': 1,
    'lib/wardrobe/routes/transfer.ts': 1,
    'lib/wardrobe/tool-image-generation.ts': 1,
    'lib/wardrobe/vault-sync.ts': 1,
    'lib/wardrobe/vault-writes.ts': 1,
    'lib/wardrobe/wear-history.ts': 3,
  },
  catches: [
    'error: e instanceof Error ? e.message : String(e)',
    "const msg = err instanceof Error ? err.message : 'Failed to save'",
    "logger.error('x', {}, error instanceof Error ? error : undefined)",
    'const m =\n  result.error instanceof Error\n    ? result.error.message\n    : String(result.error)',
  ],
  passes: ['error: getErrorMessage(e)', "logger.error('x', {}, toError(error))", 'if (e instanceof Error) throw e'],
}

// ─── The scan ────────────────────────────────────────────────────────────────

const FILES = readSourceFiles(SCAN).map((f) => ({ rel: f.rel, code: stripComments(f.text) }))

function scan(block: Block): Map<string, Hit[]> {
  const homes = new Set(block.homes ?? [])
  const found = new Map<string, Hit[]>()
  for (const { rel, code } of FILES) {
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
    for (const rel of ['lib/error-utils.ts', 'instrumentation.ts', 'components/chat/ToolMessage.tsx']) {
      expect(rels.has(rel)).toBe(true)
    }
  })

  for (const block of [...BLOCKS, ERROR_MESSAGE]) {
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
