/**
 * The shared-helper gates (refactor-4-17-shared-utilities.md §7; the rules are
 * "Shared helpers (`lib/utils/`)" in docs/developer/rules/platform.md).
 *
 * Each helper the tree used to write again in every file has one door. Every
 * block below holds one family to its door:
 *
 *  - **strict** blocks allow no copy outside the door's own files (`homes`)
 *    and the `allowed` files, each with its reason. One that no longer matches
 *    fails too: delete the entry, so it cannot be reused.
 *  - **tolerant** blocks hold a per-file `baseline` of the copies that are
 *    left, which must equal the tree exactly (gates spec, settled 9): a new or
 *    grown count fails (use the door), and a lower or gone count fails until
 *    the baseline is lowered in the same commit, so it only shrinks.
 *
 * Each block is a fence (`defineFence`), so the scan, the comparison and the
 * planted cases are the shared ones. Scanned: `lib`, `server`, `web/src` and
 * `first-startup`, tests left out, comments stripped. `lib/char-insert/`, `lib/slash-commands/`,
 * `lib/smart-typography/` and `lib/punctuation-lint/` may not import `@/lib/*`
 * (eslint.config.mjs), so they cannot use a door and are not scanned (§3).
 */

import { defineFence, hitAt, type Fence, type FenceFile, type Hit } from '../../../helpers/fence'
import { readSourceFiles, stripComments } from '../../../helpers/source-tree'

const RULES = 'docs/developer/rules/platform.md, "Shared helpers (`lib/utils/`)"'

const SCAN = {
  roots: ['lib', 'server', 'web/src', 'first-startup'],
  exclude: ['lib/char-insert/', 'lib/slash-commands/', 'lib/smart-typography/', 'lib/punctuation-lint/'],
}

/** A fence without what all the blocks share: the roots, what is left out, and the files to be seen. */
interface Block extends Pick<Fence, 'name' | 'door' | 'find' | 'allowed' | 'baseline' | 'catches' | 'passes'> {
  /** The door's own files, where they match. */
  homes?: readonly string[]
  /** Roots scanned for this block beyond the shared ones (`SCAN`). */
  extraRoots?: readonly string[]
}

function lineOf(code: string, index: number): number {
  return code.slice(0, index).split('\n').length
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

function findTruncations(file: FenceFile): Hit[] {
  const { code } = file
  const hits: Hit[] = []
  for (const m of code.matchAll(new RegExp(TRUNCATE_INLINE.source, 'g'))) {
    hits.push(hitAt(file, m.index ?? 0, m[0].length))
  }
  for (const m of code.matchAll(TRUNCATE_NAMED)) {
    const at = m.index ?? 0
    if (HEAD_CUT.test(definitionBody(code, at))) {
      hits.push(hitAt(file, at, m[0].length))
    }
  }
  return hits.sort((a, b) => a.line - b.line)
}

/** §1 row 2c: a module-level `*TTL*` constant the file checks itself (not one it hands to `createCache` as `ttlMs`). */
const TTL_CONSTANT = /^(?:export\s+)?const\s+((?:\w*_)?TTL(?:_\w*)?)\s*[:=]/gm

function findOwnTtls(file: FenceFile): Hit[] {
  const { code } = file
  const hits: Hit[] = []
  for (const m of code.matchAll(TTL_CONSTANT)) {
    const name = m[1]
    const declaredAt = (m.index ?? 0) + m[0].indexOf(name)
    const ownUse = [...code.matchAll(new RegExp(`\\b${name}\\b`, 'g'))].some(({ index = 0 }) => {
      if (index === declaredAt) return false
      const lineStart = code.lastIndexOf('\n', index) + 1
      return !/\bttlMs\s*:/.test(code.slice(lineStart, index))
    })
    if (ownUse) hits.push(hitAt(file, m.index ?? 0, m[0].length))
  }
  return hits
}

/** A name given a `JSON.stringify(…)` body in the file (`const content = JSON.stringify(data)`). */
const JSON_BODY_NAME =
  /\b(?:(?:const|let|var)\s+)?([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*(?:Buffer\.from\(\s*)?(?:`\$\{\s*)?JSON\.stringify\(/g

/**
 * Read the top-level arguments of a call whose opening `(` is at `openParen`,
 * counting nested `()`, `[]`, and `{}` while skipping string and template
 * literals. Returns `null` if the call is unclosed.
 */
function readCallArgs(code: string, openParen: number): { args: string[]; end: number } | null {
  const args: string[] = []
  let depth = 1
  let argStart = openParen + 1
  let i = openParen + 1
  // Stack of template-literal brace depths when inside `${...}`.
  const templateBraceDepths: number[] = []

  const skipQuoted = (quote: string): void => {
    i++
    while (i < code.length) {
      const ch = code[i]
      if (ch === '\\') {
        i += 2
        continue
      }
      if (ch === quote) {
        i++
        return
      }
      i++
    }
  }

  const scanTemplateBody = (): void => {
    while (i < code.length) {
      const ch = code[i]
      if (ch === '\\') {
        i += 2
        continue
      }
      if (ch === '`') {
        i++
        return
      }
      if (ch === '$' && code[i + 1] === '{') {
        templateBraceDepths.push(depth)
        depth++
        i += 2
        return
      }
      i++
    }
  }

  while (i < code.length) {
    const ch = code[i]
    if (ch === "'" || ch === '"') {
      skipQuoted(ch)
      continue
    }
    if (ch === '`') {
      i++
      scanTemplateBody()
      continue
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      depth++
      i++
      continue
    }
    if (ch === '}' && templateBraceDepths.length > 0 && depth - 1 === templateBraceDepths[templateBraceDepths.length - 1]) {
      templateBraceDepths.pop()
      depth--
      i++
      scanTemplateBody()
      continue
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      depth--
      if (depth === 0) {
        args.push(code.slice(argStart, i))
        return { args, end: i + 1 }
      }
      i++
      continue
    }
    if (ch === ',' && depth === 1) {
      args.push(code.slice(argStart, i))
      argStart = i + 1
    }
    i++
  }
  return null
}

const INLINE_JSON_ARG = /^(?:Buffer\.from\(\s*)?(?:`\$\{\s*)?JSON\.stringify\b/
const IDENT_ARG = /^([A-Za-z_$][\w$]*)$/

/**
 * §1 row 5, widened by refactor-4-17-instance-core.md §6 Phase 11 (#562),
 * shared with `json-store` (S15.P11), and extended to nested target calls and
 * `Buffer.from(JSON.stringify(…))` (#1456): matches a call to `calleePattern`
 * whose data argument is an inline `JSON.stringify(…)` or a name the same file
 * gave a `JSON.stringify(…)` body. A write of any other name (a buffer, a body
 * read from elsewhere) is not counted: it is not known to be a state file.
 */
function findStateFileWrites(calleePattern: string): (file: FenceFile) => Hit[] {
  const callee = new RegExp(String.raw`\b${calleePattern}\s*\(`, 'g')
  return (file: FenceFile): Hit[] => {
    const { code } = file
    const hits: Hit[] = []
    const jsonBodies = new Set([...code.matchAll(JSON_BODY_NAME)].map((m) => m[1]))
    for (const m of code.matchAll(callee)) {
      const start = m.index ?? 0
      const openParen = start + m[0].length - 1
      const parsed = readCallArgs(code, openParen)
      if (!parsed) {
        // A call the scanner could not close (a quote inside a regex literal
        // opens a "string" it never ends) is reported, never passed over.
        hits.push(hitAt(file, start, m[0].length))
        continue
      }
      if (parsed.args.length < 2) continue
      const dataArg = parsed.args[1].trim()
      const nameMatch = IDENT_ARG.exec(dataArg)
      if (INLINE_JSON_ARG.test(dataArg) || (nameMatch && jsonBodies.has(nameMatch[1]))) {
        hits.push(hitAt(file, start, parsed.end - start))
      }
    }
    return hits.sort((a, b) => a.line - b.line)
  }
}

// ─── The blocks ──────────────────────────────────────────────────────────────

const BLOCKS: Block[] = [
  {
    name: 'title-sort',
    door: 'compareTitles (lib/utils/title-sort.ts) for a list of names or titles a person wrote',
    // §1 row 1, widened (§9, Phase 2) to any `…name…`, `…title…` or `…label…`
    // field and a lower-cased or trimmed one, so `groupName`, `mountPointName`
    // and the New Chat picker's `name.toLowerCase()` are seen.
    find: [/\.\w*(?:name|title|label)\w*\??(?:\.(?:toLowerCase|toLocaleLowerCase|trim)\(\))*\??\.localeCompare\(/i],
    // §5.1's exemption table, by category.
    allowed: {
      // model — text a model reads; the order is part of the prompt.
      'lib/chat/context/standing-instructions.ts': 'model: the order is part of a prompt (§5.1)',
      'lib/memory/recall/inner-circle.ts': 'model: the order is part of a prompt (§5.1)',
      'lib/research/documents.ts': 'model: the order is part of a prompt (§5.1)',
      'lib/research/outline.ts': 'model: the order is part of a prompt (§5.1)',
      'lib/research/records.ts': 'model: the order is part of a prompt (§5.1)',
      'lib/scriptorium/annotation-merger.ts': 'model: read through read-conversation-handler.ts (§9, Phase 2)',
      'lib/services/aurora-notifications/core-whisper.ts': 'model: the order is part of a prompt (§5.1)',
      'lib/services/host-notifications/writer.ts': 'model: the order is part of a prompt (§5.1)',
      'lib/services/prospero-notifications/writer.ts': 'model: the order is part of a prompt (§5.1)',
      'lib/tools/almanack/phase2-machinery.ts': 'model: the order is part of a prompt (§5.1)',
      'lib/tools/almanack/phase5-personae.ts': 'model: the order is part of a prompt (§5.1)',
      'lib/tools/handlers/self-inventory/builders.ts': 'model: the order is part of a prompt (§5.1)',
      // canonical — order for hashing or stable output.
      'lib/themes/schemas.ts': 'canonical: a stable order for output (§5.1)',
      'lib/tools/canonicalize.ts': 'canonical: a stable order for output (§5.1)',
      // path — file and folder names sort as on disk.
      'server/routes/v1/system/directories/handler.ts': 'path: file names sort as on disk (§5.1)',
      'lib/folder-browser/view.ts': 'path: file names sort as on disk (§5.1)',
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
    find: [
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
    find: [
      /^(?:export\s+)?(?:const|let|var)\s[^\n]*\bMap<[^>\n]*,\s*Promise</m,
      /^[ \t]+(?:private|protected|public|readonly|static)\b[^\n]*\bMap<[^>\n]*,\s*Promise</m,
      /\bprocessSingleton\b[^\n]*\bMap<[^>\n]*,\s*Promise</,
    ],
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
    find: [/\.keys\(\)\.next\(\)\.value/],
    homes: ['lib/utils/cache.ts'],
    catches: ['const oldest = map.keys().next().value'],
    passes: ['const first = list[0]', 'for (const k of cache.keys()) cache.delete(k)'],
  },
  {
    name: 'cache-ttl',
    door: 'createCache(name, { ttlMs }) (lib/utils/cache.ts) for a value kept for a while',
    // §1 row 2c, second half: a `*TTL*` constant with the file's own expiry
    // check. A constant handed to createCache as `ttlMs` is the door's.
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
    find: findStateFileWrites('writeFile(?:Sync)?'),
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
      // #1456: nested calls in target, and Buffer.from(JSON.stringify(...)).
      "await fs.writeFile(path.join(getThemesDir(), 'x.json'), JSON.stringify(v))",
      "const body = JSON.stringify(v); await fs.writeFile(path.join(getThemesDir(), 'x.json'), body)",
      'await fs.writeFile(target, Buffer.from(JSON.stringify(v)))',
      // A quote inside a regex literal in the target: the call is still seen.
      `await fs.writeFile(name.replace(/"/g, ''), JSON.stringify(v))`,
    ],
    passes: [
      'await writeFileAtomic(registryPath, JSON.stringify(registry, null, 2))',
      'const body = JSON.stringify(state)\nwriteFileAtomicSync(target, body, { mode: 0o600 })',
      'fs.writeFileSync(outPath, buffer)',
      'const meta = JSON.stringify(m)\nfs.writeFileSync(outPath, bytes)',
      'await fs.writeFile(path.join(dir, name(a, b)), bytes)',
    ],
  },
  {
    name: 'atomic-write-temp',
    door: 'writeFileAtomic(target, data, { tempSuffix? }) (lib/files/atomic-write.ts), never a hand-rolled temp-then-rename',
    // §7: a `.tmp` / `.qtwrite` / DISK_TEMP_SUFFIX temporary name. The body
    // lives in the logger-free core (instance-core §6 Phase 11);
    // atomic-write.ts only binds the server's logger to it.
    find: [/['"`][^'"`\n]*\.(?:tmp|qtwrite)\b[^'"`\n]*['"`]/, /\bDISK_TEMP_SUFFIX\b/],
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
    find: [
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
      'lib/database/repositories/memories.repository.ts': 1,
      'lib/embedding/float32-conversion.ts': 1,
      'lib/import/quilltap-import/message-id-remap.ts': 1,
      'lib/memory/settings-legacy.ts': 1,
      'lib/plugins/installer.ts': 1,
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
    find: [/\b(?:stripCodeFences|repairTruncatedJson|escapeControlCharsInStrings)\b/, /['"`]jsonrepair['"`]/],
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
    find: [/\.replace\(\/\[\^a-z0-9\]\+\/g/],
    catches: ["const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-')"],
    passes: ["const id = slugify(name, { maxLength: 60 })", "const k = s.replace(/[^a-z0-9-]/g, '')"],
  },
  {
    name: 'name-fold',
    door: 'foldName(name) (lib/utils/fold-name.ts) to compare names as identity',
    // §1 row 7b (any locale argument too), and a private `foldName` beside the door (§9, Phase 9).
    find: [/\.toLocaleLowerCase\(/, /\b(?:function\s+foldName\b|(?:const|let|var)\s+foldName\s*=)/],
    homes: ['lib/utils/fold-name.ts'],
    // Search matching is not identity and keeps its own folds (§5.7).
    allowed: {
      'server/routes/v1/chats/route.ts': 'search: the chat-title filter (§5.7)',
      'lib/mentions/mention-typeahead.ts': 'search: mention typeahead (§5.7)',
      'lib/pascal/custom-tool.types.ts': 'search: matching, not identity (§5.7)',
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
    find: [/while\s*\(\s*Date\.now\(\)\s*</, /\bfunction\s+sleepSync\b/],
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
    find: [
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
    find: [/(?<![.\w$])require\s*(?:\(|\.(?:main|resolve|cache)\b)/, /\bcreateRequire\s*\(/],
    homes: ['lib/utils/node-require.ts'],
    // The migrations run in the server's process, from its bundle.
    extraRoots: ['migrations'],
    allowed: {
      'lib/cli-core/plugins/templates/index.ts': "the source of a new plugin's test, inside a template string; it runs in the plugin's project",
    },
    catches: ["const { x } = require('./child-client')", 'if (require.main === module) {', "createRequire(import.meta.url)('../x.js')"],
    passes: ["const v = nodeRequire('better-sqlite3/package.json')", 'nativeRequire(modulePath)', "const r = await import('./x')"],
  },
  {
    name: 'staged-swap',
    door: 'createStagedSwap(name, root) (lib/files/staged-swap.ts) to replace an installed folder',
    find: [/['"`\/]\.(?:staging|previous|locks)\b/],
    homes: ['lib/files/staged-swap.ts'],
    catches: [
      "const STAGING = '.staging'",
      'const old = `${root}/.previous/${dir}`',
      "const lock = path.join(root, '.locks', `${id}.lock`)",
    ],
    passes: ["createStagedSwap('plugins', root)", 'const next = { ...previous, a: 1 }'],
  },
  {
    name: 'theme-folder-removal',
    door: 'the theme install, uninstall and placing functions (lib/themes/theme-files.ts)',
    find: [/\brm(?:Sync)?\(\s*installPath\b/],
    catches: ['await fs.rm(installPath, { recursive: true, force: true })', 'fs.rmSync(installPath, { recursive: true })'],
    passes: ['await uninstallThemeFromDir(themesDir, themeId)', 'await fs.rm(tempDir, { recursive: true, force: true })'],
  },
  // Two JSON writers stay outside `defineJsonStore` and are not seen by the
  // finder: the key file (`lib/startup/dbkey-file.ts`) passes a parameter, and
  // the archive sidecars (`lib/characters/archive-bundles.ts`) pass the result
  // of `serializeArchiveSidecar`. Both stay outside the store on purpose:
  // migrations need the blocking form, and each is written whole from known facts.
  {
    name: 'json-store',
    door: 'defineJsonStore(name, options) (lib/files/json-store.ts) for a JSON state file',
    find: findStateFileWrites('writeFileAtomic(?:Sync)?(?:Core)?'),
    homes: ['lib/files/json-store.ts'],
    allowed: {
      'lib/startup/daily-db-optimize.ts': {
        reason: 'one start-up writer that must not wait; a lost or damaged note costs one more optimize',
        matches: 1,
      },
      'lib/mount-index/sync/manifest.ts': {
        reason: 'written whole from a finished sync run, and read by its own strict reader',
        matches: 1,
      },
    },
    catches: [
      'await writeFileAtomic(registryPath, JSON.stringify(registry, null, 2))',
      'const body = JSON.stringify(state)\nwriteFileAtomicSync(target, body)',
      'await writeFileAtomicCore(target, JSON.stringify(data))',
      "await writeFileAtomic(path.join(getThemesDir(), 'x.json'), JSON.stringify(v))",
      "const body = JSON.stringify(v); await writeFileAtomic(path.join(getThemesDir(), 'x.json'), body)",
      'await writeFileAtomic(target, Buffer.from(JSON.stringify(v)))',
      `await writeFileAtomic(name.replace(/"/g, ''), JSON.stringify(v))`,
    ],
    passes: [
      'const store = defineJsonStore("plugins.installed", { path, schema, initial, whenInvalid })',
      'await writeFileAtomic(target, bytes)',
      'await writeFileAtomic(path.join(dir, name(a, b)), bytes)',
    ],
  },
]

// ─── The fences ──────────────────────────────────────────────────────────────

const HOME = "the door's own file"

for (const { homes = [], extraRoots = [], door, allowed, ...block } of BLOCKS) {
  defineFence({
    ...block,
    door: `${door} (see ${RULES})`,
    roots: [...SCAN.roots, ...extraRoots],
    exclude: SCAN.exclude,
    sees: ['lib/error-utils.ts', 'server/main.ts', 'web/src/app/app.ts', 'first-startup/index.ts'],
    allowed: { ...Object.fromEntries(homes.map((home) => [home, HOME])), ...allowed },
  })
}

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

const FILES = readSourceFiles(SCAN).map((f) => ({ rel: f.rel, code: stripComments(f.text) }))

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
