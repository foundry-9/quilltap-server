/**
 * The Almanack's markdown renderer.
 *
 * The renderer is a pure function of the report data, which is what makes a
 * whole-document snapshot worth having: it catches a section silently
 * disappearing, a heading drifting, or a table losing a column — the class of
 * regression that produced the old report's mislabelled Pascal section and went
 * unnoticed for months.
 *
 * The targeted assertions below the snapshot pin the things that are load-
 * bearing rather than cosmetic: the caveats. A figure without its caveat is
 * worse than no figure, so those are asserted by name.
 */

import { renderAlmanackMarkdown } from '@/lib/tools/almanack/render'
import { ALMANACK_PHASES, ALMANACK_TITLE } from '@/lib/tools/almanack/phases'
import { defaultFeatureConfig } from '@/lib/tools/almanack/phase3-ledgers'
import { emptyWireRecords } from '@/lib/tools/almanack/phase6-wire-records'
import type { AlmanackReportData } from '@/lib/tools/almanack/types'
import { makeAlmanackFixture } from '@/__tests__/helpers/almanack/fixture'

// The date stamps below go through `toLocaleString()`, which formats in the
// ambient timezone. The pin that makes this snapshot machine-independent lives
// in jest.config.ts (`process.env.TZ = 'UTC'`) — pinning it from inside this
// file is too late, because ICU has already cached the worker's default zone.

describe('renderAlmanackMarkdown', () => {
  it('says what could not be read of the preferences, and gives no default for it (S1.P15)', () => {
    const report = makeAlmanackFixture()
    report.featureConfig = defaultFeatureConfig()
    report.themeInfo = { ...report.themeInfo, activeThemeId: null, colorMode: null }
    report.wireRecords = { ...report.wireRecords, loggingEnabled: null, retentionDays: null }
    const md = renderAlmanackMarkdown(report)
    expect(md).toContain('The saved preferences could not be read')
    expect(md).not.toContain('**On Duty**')
    expect(md).toContain('- **Active Theme**: could not be read')
    expect(md).toContain('- **Colour Mode**: could not be read')
    expect(md).not.toContain('Logging is currently')
  })

  it('renders the whole volume', () => {
    expect(renderAlmanackMarkdown(makeAlmanackFixture())).toMatchSnapshot()
  })

  it('lists the paths that are a file and a folder at once, and says when it could not look', () => {
    const withPaths = (sharedPaths: NonNullable<AlmanackReportData['scriptorium']['mountPoints']['sharedPaths']> | null) => {
      const data = makeAlmanackFixture()
      data.scriptorium.mountPoints.sharedPaths = sharedPaths
      return renderAlmanackMarkdown(data)
    }
    expect(withPaths([])).not.toContain('a file and a folder at once')
    expect(withPaths(null)).toContain('**Paths that are a file and a folder at once**: could not be checked')
    expect(withPaths([{ store: 'Harbor | Notes', path: 'Lore.md', filesBelow: 2 }])).toContain('| Harbor \\| Notes | Lore.md | 2 |')
    const many = Array.from({ length: 53 }, (_, n) => ({ store: 'Harbor', path: `f${n}`, filesBelow: 0 }))
    expect(withPaths(many)).toContain('…and 3 more')
  })

  it('titles the document with the feature name', () => {
    const md = renderAlmanackMarkdown(makeAlmanackFixture())
    expect(md.startsWith(`# ${ALMANACK_TITLE}`)).toBe(true)
  })

  it('emits a top-level section for every phase that produces one', () => {
    const md = renderAlmanackMarkdown(makeAlmanackFixture())
    for (const heading of [
      '## The Premises',
      '## The Machinery',
      '## The Ledgers',
      '## The Scriptorium',
      '## Matters Wanting Attention',
      '## Dramatis Personae',
      '## The Wire Records',
    ]) {
      expect(md).toContain(heading)
    }
    // Six rendered sections plus "Binding the volume", which produces the file
    // rather than a section of its own.
    expect(ALMANACK_PHASES).toHaveLength(7)
  })

  it('does not call every failed embedding permanent: the last attempt of a timeout fails one too (L072)', () => {
    const line = renderAlmanackMarkdown(makeAlmanackFixture()).split('\n').find(l => l.startsWith('- **Failed rows**'))
    expect(line).toContain('cannot be embedded, or every attempt failed')
    expect(line).not.toContain('permanent')
  })

  it('says that the stale-chat window could not be read, and prints no default for it', () => {
    const fixture = makeAlmanackFixture()
    const md = renderAlmanackMarkdown({
      ...fixture,
      instanceSettings: { ...fixture.instanceSettings, staleChatDays: null, chatsEligibleForNextSweep: null },
    })
    expect(md).toContain('- **Stale-chat retention**: could not be read')
    expect(md).toContain('- **Chats eligible for the next sweep**: could not be counted')
  })

  it('says so for each setting that could not be read, and prints nothing in its place (S1.P14)', () => {
    const fixture = makeAlmanackFixture()
    const md = renderAlmanackMarkdown({
      ...fixture,
      instanceSettings: { ...fixture.instanceSettings, unreadSettings: ['history', 'characterGeneration', 'lastMaintenanceSweepAt'] },
    })
    for (const label of ['Running history', 'Calls made at once', 'Last maintenance sweep']) {
      expect(md).toContain(`- **${label}**: could not be read\n`)
    }
    expect(md).not.toContain('- **Memory recall**: could not be read')
  })

  it('says plainly when the content-problems check found nothing', () => {
    const md = renderAlmanackMarkdown(
      makeAlmanackFixture({ contentProblems: { checked: true, problems: [], failedChecks: [] } }),
    )
    expect(md).toContain('*Nothing found. Every state.json parses')
    expect(md).not.toContain('Some checks could not finish')
  })

  it('says when the content-problems check could not run', () => {
    const md = renderAlmanackMarkdown(
      makeAlmanackFixture({ contentProblems: { checked: false, problems: [], failedChecks: [] } }),
    )
    expect(md).toContain('*Not checked: the document stores could not be reached.*')
  })

  it('names the store, the file and the remedy for each content problem', () => {
    const md = renderAlmanackMarkdown(makeAlmanackFixture())
    expect(md).toContain('| The Clockwork Club | state.json | state.json is not valid JSON')
    expect(md).toContain('| Marigold Pennywhistle Vault | Wardrobe/notes on hats.md | Has no valid types list')
    expect(md).toContain('Some checks could not finish, so problems may be missing from this list: Wardrobe in store mount-9.')
  })

  it('never separates two bullet lists with only a blank line', () => {
    // Markdown reads `- a`, blank, `- b` as one "loose" list and wraps every
    // item in a paragraph; the viewer then drew each bullet on a line of its
    // own. A list that follows a list needs a lead-in line between them.
    const lines = renderAlmanackMarkdown(makeAlmanackFixture()).split('\n')
    const offenders: string[] = []
    for (let i = 2; i < lines.length; i++) {
      if (lines[i].startsWith('- ') && lines[i - 1] === '' && lines[i - 2].startsWith('- ')) {
        offenders.push(`${lines[i - 2]} ⏎ ⏎ ${lines[i]}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('reports the Concierge mode and turn order of the chats by their UI names', () => {
    const md = renderAlmanackMarkdown(makeAlmanackFixture())
    expect(md).toContain('- **Unmoderated**: 62')
    expect(md).toContain('- **Storyteller**: 25')
  })

  it('lists a plugin that failed to load, with the reason, and only then', () => {
    const base = makeAlmanackFixture()
    const md = renderAlmanackMarkdown(base)
    expect(md).toContain('- **Failed to load**: 1')
    expect(md).toContain('#### Plugins That Failed to Load')
    expect(md).toContain('| qtap-plugin-anthropic | Failed to load plugin module: the mainspring \\| is wound too tight |')

    const sound = renderAlmanackMarkdown(makeAlmanackFixture({ plugins: { ...base.plugins, failedToLoad: [] } }))
    expect(sound).toContain('- **Failed to load**: 0')
    expect(sound).not.toContain('Plugins That Failed to Load')
  })

  describe('when the LLM logs database could not be read', () => {
    const unreadable = (lifetime = makeAlmanackFixture().wireRecords.connectionProfileLifetime) =>
      renderAlmanackMarkdown(
        makeAlmanackFixture({ wireRecords: { ...emptyWireRecords(), connectionProfileLifetime: lifetime } }),
      )

    it('says so, and prints neither a zero nor the pre-4.9 note as fact', () => {
      const section = unreadable().split('## The Wire Records')[1]
      expect(section).toContain('The LLM-logs database could not be read')
      for (const claim of ['predates', '**Log entries**', '**Lines in the Log**', 'No logged', 'No cache data', 'No per-profile']) {
        expect(section).not.toContain(claim)
      }
    })

    it('keeps the lifetime counters, which the main database holds', () => {
      expect(unreadable()).toContain('### Connection Profiles — Lifetime Counters')
      expect(unreadable([])).not.toContain('Lifetime Counters')
    })
  })

  describe('when single queries of the LLM logs database failed', () => {
    const wire = makeAlmanackFixture().wireRecords
    const section = (overrides: Partial<typeof wire>) =>
      renderAlmanackMarkdown(makeAlmanackFixture({ wireRecords: { ...wire, ...overrides } })).split('## The Wire Records')[1]
    const under = (md: string, heading: string) => md.split(`### ${heading}\n`)[1].split('\n### ')[0]
    const NOTE = 'Some of these figures could not be read'

    it('says so for the figures and tables that failed, and keeps the entry count', () => {
      const md = section({
        logEntries: null,
        tokenUsage: null,
        byType: null,
        connectionProfileWindow: null,
        imageProfileWindow: null,
        cacheByProvider: null,
        cacheByProfile: null,
      })
      expect(md).toContain(NOTE)
      expect(md).toContain('- **Log entries**: 48,000')
      for (const figure of ['Prompt tokens', 'Completion tokens', 'Total tokens', 'Lines in the Log']) {
        expect(md).toContain(`- **${figure}**: could not be read`)
      }
      for (const heading of [
        'Requests by Type',
        'Connection Profiles — Within the Retention Window',
        'Image Profiles — Within the Retention Window',
        'Prompt Cache by Provider',
        'Prompt Cache by Profile',
      ]) {
        expect(under(md, heading)).toContain('*These figures could not be read*')
      }
      for (const claim of ['No logged', 'No cache data', 'No per-profile', 'A Concierge reroute']) {
        expect(md).not.toContain(claim)
      }
    })

    it('does not say the database predates the profile columns when only the check failed', () => {
      const md = section({ exactProfileAttribution: null, cacheByProfile: null })
      expect(md).toContain('**Attribution is approximate.** The check for the per-row profile columns failed')
      expect(md).not.toContain('predates')
    })

    it('keeps a table whose medians alone could not be read', () => {
      const md = section({ connectionMediansRead: false })
      expect(md).toContain(NOTE)
      const table = under(md, 'Connection Profiles — Within the Retention Window')
      expect(table).toContain('Opus (household)')
      expect(table).toContain('*The medians could not be read*')
      expect(under(md, 'Image Profiles — Within the Retention Window')).not.toContain('medians')
    })

    it('reads an empty database as empty', () => {
      const md = section({
        totalEntries: 0,
        logEntries: 0,
        tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        byType: [],
        connectionProfileWindow: [],
        imageProfileWindow: [],
        cacheByProvider: [],
        cacheByProfile: [],
      })
      expect(md).not.toContain('could not be read')
      expect(md).toContain('- **Total tokens**: 0')
      for (const note of ['No logged requests', 'No logged image generations', 'No cache data recorded', 'No per-profile cache data recorded']) {
        expect(md).toContain(`*${note}*`)
      }
    })
  })

  it('counts taboo phrases without printing them', () => {
    const md = renderAlmanackMarkdown(makeAlmanackFixture())
    expect(md).toContain('**Taboo phrases**: 6')
  })

  it('flags document chunks whose width differs from the active embedding profile', () => {
    const base = makeAlmanackFixture()
    expect(renderAlmanackMarkdown(base)).not.toContain('some document chunks are not')
    const mismatched = renderAlmanackMarkdown(
      makeAlmanackFixture({
        scriptorium: {
          ...base.scriptorium,
          content: {
            ...base.scriptorium.content,
            chunkDimensions: [{ dimensions: 768, vectors: 10 }],
          },
        },
      }),
    )
    expect(mismatched).toContain('some document chunks are not 1536 wide')
  })

  describe('caveats', () => {
    it('states the LLM-logging retention that bounds the wire records', () => {
      const md = renderAlmanackMarkdown(makeAlmanackFixture())
      expect(md).toContain('These figures are drawn from the LLM logs')
      expect(md).toContain('retention window of **30 days**')
      expect(md).toContain('Settings → Chat → LLM Logging')
    })

    it('says "forever" rather than "0 days" when retention is unlimited', () => {
      const md = renderAlmanackMarkdown(
        makeAlmanackFixture({
          wireRecords: {
            ...makeAlmanackFixture().wireRecords,
            retentionDays: 0,
          },
        }),
      )
      expect(md).toContain('retention window of **forever**')
    })

    it('warns that profile attribution is approximate on a pre-4.9 database', () => {
      const exact = renderAlmanackMarkdown(makeAlmanackFixture())
      expect(exact).not.toContain('Attribution is approximate')

      const approximate = renderAlmanackMarkdown(
        makeAlmanackFixture({
          wireRecords: {
            ...makeAlmanackFixture().wireRecords,
            exactProfileAttribution: false,
          },
        }),
      )
      expect(approximate).toContain('**Attribution is approximate.**')
      expect(approximate).toContain('grouped by provider and model')
    })

    it('gives every latency average its measured denominator', () => {
      const md = renderAlmanackMarkdown(makeAlmanackFixture())
      // 23,000 of 24,000 CHAT_MESSAGE requests carried a usable durationMs.
      expect(md).toContain('| 23000/24000 |')
      expect(md).toContain('requests carrying a usable `durationMs`')
    })

    it('warns that Concierge reroutes double-count image generations', () => {
      const md = renderAlmanackMarkdown(makeAlmanackFixture())
      expect(md).toContain('A Concierge reroute logs a second row under the fallback profile')
    })

    it('footnotes the top-ten ranking rules and the shared-bytes caveat', () => {
      const md = renderAlmanackMarkdown(makeAlmanackFixture())
      expect(md).toContain('Ranked by chats, ties broken by memories')
      expect(md).toContain('Participants marked `removed` still count')
      expect(md).toContain('bytes shared between two characters appear in both rows')
    })

    it('flips the removed-participant footnote when the flag is off', () => {
      const base = makeAlmanackFixture()
      const md = renderAlmanackMarkdown(
        makeAlmanackFixture({
          personae: { ...base.personae, countsRemovedParticipants: false },
        }),
      )
      expect(md).toContain('Participants marked `removed` are not counted')
    })

    it('says photographs are counted, never named', () => {
      const md = renderAlmanackMarkdown(makeAlmanackFixture())
      expect(md).toContain('Counts and bytes only — never titles, captions or filenames.')
    })
  })

  describe('problem states', () => {
    it('calls out character vaults missing their keystone', () => {
      const md = renderAlmanackMarkdown(makeAlmanackFixture())
      expect(md).toContain('Missing the keystone**: 1')
      expect(md).toContain('CharacterVaultUnavailableError')
    })

    it('flags a group with no official store', () => {
      const md = renderAlmanackMarkdown(makeAlmanackFixture())
      expect(md).toContain('⚠ missing')
      expect(md).toContain('A group without an official store never had one provisioned')
    })

    it('flags an embedding dimension mismatch', () => {
      const base = makeAlmanackFixture()
      const clean = renderAlmanackMarkdown(base)
      expect(clean).not.toContain('Dimension mismatch')

      const mismatched = renderAlmanackMarkdown(
        makeAlmanackFixture({
          embeddingPipeline: { ...base.embeddingPipeline, dimensionMismatch: true },
        }),
      )
      expect(mismatched).toContain('⚠ Dimension mismatch')
    })

    it('flags theme icon overrides that name nothing', () => {
      const md = renderAlmanackMarkdown(makeAlmanackFixture())
      expect(md).toContain('Overrides naming an unknown icon**: 1')
      expect(md).toContain('take effect on nothing')
    })

    it('reports an unreachable Scriptorium as unreachable rather than as zeroes', () => {
      const base = makeAlmanackFixture()
      const md = renderAlmanackMarkdown(
        makeAlmanackFixture({
          scriptorium: { ...base.scriptorium, available: false },
        }),
      )
      expect(md).toContain('The mount-index database could not be opened')
      expect(md).not.toContain('### Document Stores')
    })
  })

  describe('the server', () => {
    it('says who can reach the server and which setting chose the address', () => {
      const md = renderAlmanackMarkdown(makeAlmanackFixture())
      expect(md).toContain(
        '- **Listening On**: 0.0.0.0:3000 (reachable from the network; set by QUILLTAP_HOST)',
      )
      expect(md).toContain('- **Background Job Process**: running, 2 job(s) in flight')
      expect(md).toContain('- **Open Browser Connections**: 3')
      expect(md).toContain('- **SQLite Library**: 3.50.4')
    })

    it('says how long the server was held at the longest, and what was at work', () => {
      const line = (heldLoop: AlmanackReportData['server']['heldLoop']) =>
        renderAlmanackMarkdown(makeAlmanackFixture({ server: { ...makeAlmanackFixture().server, heldLoop } }))
          .split('\n')
          .find((l) => l.startsWith('- **Longest Pause of the Server**'))
      const at = '2026-07-28T10:15:00.000Z'
      const held = (heldMs: number, operations: string[], cpuMs = heldMs) => ({ heldMs, cpuMs, operations, at })
      const longestWait = null
      expect(line({ measured: true, longest: held(640, ['GET /api/v1/a', 'import']), longestWait }))
        .toMatch(/: 640 ms on .+ \(at work then: GET \/api\/v1\/a, import\)$/)
      expect(line({ measured: true, longest: held(640, []), longestWait }))
        .toContain('(at work then: nothing that has a name)')
      expect(line({ measured: true, longest: null, longestWait })).toContain(': never held for a tenth of a second')
      expect(line({ measured: false, longest: null, longestWait })).toContain(': not measured')

      // A wait is not an ordinary pause (L315), and is told only when it was the longer of the two.
      const wait = held(40_000, ['import'], 12)
      const told = /40\.00 s on .+ waiting and not working: for a disk, or because the computer was asleep or Quilltap was paused \(open then: import\)$/
      const both = line({ measured: true, longest: held(640, ['sums']), longestWait: wait })
      expect(both).toMatch(/: 640 ms on .+ \(at work then: sums\)\. It also stood still for /)
      expect(both).toMatch(told)
      const alone = line({ measured: true, longest: null, longestWait: wait })
      expect(alone).toMatch(/: never held by work for a tenth of a second\. It stood still for /)
      expect(alone).toMatch(told)
      expect(line({ measured: true, longest: held(640, ['sums']), longestWait: held(300, [], 1) })).not.toContain('stood still')
    })

    it('says a loopback address is this machine only, and brackets an IPv6 address', () => {
      const base = makeAlmanackFixture()
      const md = renderAlmanackMarkdown(
        makeAlmanackFixture({
          server: {
            ...base.server,
            bindAddress: '::1',
            bindSource: 'default',
            loopbackOnly: true,
            jobChild: { running: true, crashed: false, inFlight: 0 },
          },
        }),
      )
      expect(md).toContain('- **Listening On**: [::1]:3000 (this machine only; the default)')
      expect(md).toContain('- **Background Job Process**: running, idle')
    })

    it('says a job child that gave up needs a restart', () => {
      const base = makeAlmanackFixture()
      const md = renderAlmanackMarkdown(
        makeAlmanackFixture({
          server: {
            ...base.server,
            port: null,
            sqliteVersion: null,
            jobChild: { running: false, crashed: true, inFlight: 0 },
          },
        }),
      )
      expect(md).toContain(
        '- **Background Job Process**: stopped after repeated crashes (restart Quilltap to start it again)',
      )
      expect(md).toContain('0.0.0.0 (port unknown: PORT is not a port number)')
      expect(md).toContain('- **SQLite Library**: unknown')
    })
  })

  describe('plugins', () => {
    it('lists a refused plugin with its reason, and the contract this build loads', () => {
      const md = renderAlmanackMarkdown(makeAlmanackFixture())
      expect(md).toContain('- **Refused at the last scan**: 1')
      expect(md).toContain('- **Plugin contract**: 1 (@quilltap/plugin-sdk 1.2.3)')
      expect(md).toContain('#### Refused Plugins')
      // The reason's pipe is escaped, so it cannot add a column to the table.
      expect(md).toContain(
        '| qtap-plugin-antique | Built for an older plugin contract \\| its author must publish a new build |',
      )
    })

    it('leaves the refused table out when nothing was refused', () => {
      const base = makeAlmanackFixture()
      const md = renderAlmanackMarkdown(
        makeAlmanackFixture({ plugins: { ...base.plugins, refused: [] } }),
      )
      expect(md).toContain('- **Refused at the last scan**: 0')
      expect(md).not.toContain('#### Refused Plugins')
    })
  })

  describe('running histories and scene closes', () => {
    it('reports what was filed and what waits for review', () => {
      const md = renderAlmanackMarkdown(makeAlmanackFixture())
      expect(md).toContain('### Running Histories & Scene Closes')
      expect(md).toContain('- **Running histories**: 3 (2 project, 1 group; daily sweep on for 2)')
      expect(md).toContain(
        '- **History entries filed**: 41 (38 by the daily sweep, 3 by a scene close; 5 waiting for review, 2 discarded)',
      )
      expect(md).toContain('- **Standing-fact proposals**: 4 (1 waiting for review)')
      expect(md).toContain('- **Scene closes**: 9 filed, 2 dismissed (in 6 chats)')
      expect(md).toContain('- **Memories written by a scene close**: 23')
    })

    it('prints a bare zero for an instance that keeps no history', () => {
      const base = makeAlmanackFixture()
      const md = renderAlmanackMarkdown(
        makeAlmanackFixture({
          historyRecords: {
            ...base.historyRecords,
            histories: { total: 0, byOwnerKind: [], sweepEnabled: 0, lastSweptAt: null },
          },
        }),
      )
      expect(md).toContain('- **Running histories**: 0\n')
      expect(md).toContain('- **Last history sweep**: N/A')
    })
  })

  describe('the newer instance settings', () => {
    it('prints the history, parallel-call, search and Log settings', () => {
      const md = renderAlmanackMarkdown(makeAlmanackFixture())
      expect(md).toContain(
        '- **Running history**: drafting model pinned, standing facts capped at 1200 words, 7 entries in Recent History',
      )
      expect(md).toContain('- **Calls made at once**: 3 in a chat, 6 by the character generators')
      expect(md).toContain('- **Web search provider**: `BRAVE`')
      expect(md).toContain('- **Log retention**: 90 days')
    })

    it('words the unset and zero values as what they mean', () => {
      const base = makeAlmanackFixture()
      const md = renderAlmanackMarkdown(
        makeAlmanackFixture({
          instanceSettings: {
            ...base.instanceSettings,
            history: { profilePinned: false, standingFactsCapWords: 1000, recentEntries: 0 },
            webSearchProvider: null,
            characterLogRetentionDays: 0,
          },
        }),
      )
      expect(md).toContain(
        "- **Running history**: drafting model each chat's own, standing facts capped at 1000 words, Recent History off",
      )
      expect(md).toContain('- **Web search provider**: automatic (the first one ready)')
      expect(md).toContain('- **Log retention**: every line kept')
    })
  })

  it('escapes pipes so a stray one cannot shear a table in half', () => {
    const base = makeAlmanackFixture()
    const md = renderAlmanackMarkdown(
      makeAlmanackFixture({
        personae: {
          ...base.personae,
          topCharacters: [
            { name: 'Bertie | Wooster', chats: 1, memories: 0, storageBytes: 0 },
          ],
        },
      }),
    )
    expect(md).toContain('Bertie \\| Wooster')
  })
})
