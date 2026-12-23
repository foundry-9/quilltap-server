# The end-to-end harness

Browser specs that run against a built Quilltap server, once with the React app and once with the Angular app. They are the 5.0 port's evidence that a ported surface behaves as the React one does (spec 2, [§5.9](../../docs/developer/features/v5-0-angular.md)): a spec counts for Angular only once it passes on React, so every spec runs on both.

- `support/harness.ts` is the one import for a spec: `test`, `expect` and the declarations.
- `support/instance.ts` starts an instance; `support/egress.ts` (with `egress-guard.mjs`) keeps what it sends on this machine; `support/provider-stand-in.ts` is the model provider it talks to; `support/axe.ts` is the accessibility audit.
- `foundation/` holds row A8's specs (first run, unlock, tabs, spacing, the block on outside connections) and audits. A lane puts its own in `web/e2e/<lane>/` (`web/e2e/L7/…`).
- The Playwright configuration is `playwright.config.ts` at the repository root.

## Running it

The harness starts the **built** server, so build first. It tells you which command is missing if you forget.

```bash
npm run build
```

```bash
npm run build:web
```

`npm run build` makes the server and the React pages (a few minutes). The Angular project needs only the server and the Angular app, so when you are working on Angular alone, `npm run build:server && npm run build:web` (seconds) is enough for it. Rebuild after changing application code; a change to a spec needs no rebuild.

The browser is Playwright's own Chromium. Install it once per machine:

```bash
npx playwright install chromium
```

Then run a project, a file or one test:

```bash
npx playwright test --project=angular
```

```bash
npx playwright test --project=react web/e2e/foundation/tabs.spec.ts
```

```bash
npx playwright test --project=angular -g "closing the last tab"
```

| Project | Files | UI |
|---|---|---|
| `react` | every `*.spec.ts` | `QUILLTAP_UI=react` |
| `angular` | the same files | `QUILLTAP_UI=angular` |
| `a11y-react` | every `*.a11y.ts` | React |
| `a11y-angular` | the same files | Angular |

`npm run test:e2e` runs all four. Add `--headed` to watch, `--trace on` to record a trace, `--debug` to step. A failure leaves a screenshot, the page's console (`browser-console.txt`) and the server's output (`server-output.txt`) under `test-results/e2e/`; CI adds a trace and uploads the folder as the `e2e-react` or `e2e-angular` artifact (`npx playwright show-trace <trace.zip>` opens one).

If the machine has a Chromium but not the build this Playwright version wants, name it: `QUILLTAP_E2E_CHROMIUM=/path/to/chrome`.

## What a spec gets

```ts
import { expect, test } from '../support/harness';

test('the rail opens the Characters tab', async ({ page }) => {
  await page.goto('/workspace');
  await page.getByRole('complementary', { name: 'Main navigation' }).getByRole('link', { name: 'Characters' }).click();
  await expect(page.getByRole('tab', { name: 'Characters · Aurora', exact: true })).toBeVisible();
});
```

- **`page`**: Playwright's page. A relative address goes to the instance.
- **`instance`**: the Quilltap instance under test. `instance.api(path, { method, body, expect })` calls its API from Node (to arrange data, or to check what a screen saved); `instance.lock()` and `instance.unlock()`; `instance.passphrase`; `instance.baseUrl`; `instance.dataDir`; `instance.outside` ([below](#nothing-leaves-the-machine)).
- **`provider`**: the provider stand-in (below).
- **`ui`**: `'react'` or `'angular'`, for the rare step that must know.

**Every spec file gets its own instance**: a new data folder in the system's temporary folder, the built server on a free port, its own stand-in. It is deleted when the file is done. Nothing ever touches a real instance, and the server sees none of your shell's environment.

- By default the instance is **`ready`**: first run was done through the API, with a made-up passphrase, an operator called "Ottoline Marsh", and a default connection profile pointing at the stand-in. The tests of one file share it and run in the order written, so a test may rely on what an earlier one in its file left, but it is kinder to the next reader to leave things as found.
- `test.use({ startAs: 'new' })` gives an instance where nothing is set up. Each test then gets a fresh one, since the first test to use it ends its being new.

Each project runs one file at a time (one worker). Starting an instance takes about five seconds, so prefer several tests in one file to several files with one test each.

## Finding things

A spec selects by **role and accessible name** (`getByRole`, `getByLabel`, `getByText`), and where that cannot say it, by a **hook in the theme catalogue** (`lib/themes/hooks/`, listed in [THEME_HOOKS.md](../../docs/developer/THEME_HOOKS.md)): `page.locator('.qt-tab-close')`. Nothing else: no element names (`qt-modal`, `button`), no ids, no utility classes, no test ids, no XPath. `npm run lint` checks every selector (`web/scripts/check-e2e-selectors.ts`).

If something cannot be found that way in one UI, **that is a finding to report**, not a reason to add markup: React takes no new hook (decision D16), and Angular takes only what the catalogue names.

## Waiting

No fixed sleeps, ever. Wait on what the page shows:

```ts
await expect(page.getByRole('status')).toHaveText('Saved');
await expect.poll(() => provider.chatRequests.length).toBe(1);
```

Read a list in one call (`locator.allTextContents()`, `locator.evaluateAll(…)`), not item by item in a loop: an item that leaves while you are reading stalls the read. When the thing you wait for is not on screen (a debounced save), poll what it changes (`expect.poll`) and say so in a comment.

A spec that passes only sometimes is a bug in the spec or the app; there are no retries to hide it.

## Nothing leaves the machine

No request leaves the machine during a run, here or in CI.

- **The page:** the harness refuses any request to another origin, and notes it in `browser-console.txt`.
- **The server and its job child:** `support/egress-guard.mjs` is loaded into every Node process of the instance ahead of its own code (`NODE_OPTIONS=--import`). It refuses, and records, every connection, UDP message and name lookup that is not loopback, whichever client made it: `fetch`, `http` and `https` with any agent, `http2`, `ws`, a raw socket, a worker thread. The code under test sees what it would see on a machine with no network (`ENETUNREACH`, `ENOTFOUND`). The harness will not use a server that did not load it.
- **A program that is not Node** (`curl` in a chat's terminal) is given a proxy that refuses and records. This part is only as good as the program's respect for `HTTP_PROXY` and its relatives: one that ignores them is not stopped, so do not start one in a spec.

**A test whose server tried fails**, with the hosts and the program that asked, whatever else it found:

```
The server tried to leave the machine, and was refused:
  - api.x.ai:443 (connect, from main.mjs)
```

`main.mjs` is the server and `child-entry.mjs` the job child. The server works in the background, so an attempt can come from something an earlier test of the file set up. One made after a file's last test fails the next file's first test, or the run, and the message names the file it belongs to. In a test that is expected to fail (`notPortedYet`), the attempt is reported by the next check instead.

To set up a provider that stays here:

| The spec needs | Use |
|---|---|
| Chat | the `ready` instance's own profile, or "OpenAI-Compatible" with `provider.baseUrl` as its base URL |
| Pictures | an "OpenAI" image profile with a made-up key (`OPENAI_BASE_URL` sends it to the stand-in) |
| Embeddings | the built-in provider (`BUILTIN`), which sends nothing; or an "OpenAI" embedding profile with a made-up key, which the stand-in answers |
| Moderation | an "OpenAI" connection profile with a made-up key, which is where the Concierge finds its key: the stand-in answers that nothing is flagged |

The other hosted providers (Anthropic, Google, xAI and the rest) have addresses of their own. Storing a key or a profile for one is fine; testing it, listing its models or making an embedding profile of it the default is not.

A test of the block itself says which host it expects, by its exact name, before the server tries: `instance.outside.expectAttempt('api.x.ai')`. The attempt is still refused, the test fails if there is none, and the host stays expected until the instance stops. Nothing else may use it. `foundation/outside.spec.ts` is that test.

## The provider stand-in

The server's model provider is a small OpenAI-compatible server inside the harness.

- It lists two models, `stand-in-chat` and `stand-in-chat-small` (`STAND_IN_MODELS`), at `GET <provider.baseUrl>/models`.
- It answers `POST <provider.baseUrl>/chat/completions`, streamed (server-sent events, a few words at a time) or whole, as the request asks.
- By default the reply is `The stand-in heard: <the last user message>`. Set your own, as text or as a function of the request:

```ts
test('a turn shows the reply', async ({ page, provider }) => {
  provider.reply = 'Good evening from the stand-in.';
  // … send a message in the page …
  await expect(page.getByText('Good evening from the stand-in.')).toBeVisible();
  expect(provider.chatRequests).toHaveLength(1);
  expect(provider.chatRequests[0].stream).toBe(true);
});
```

- A function's answer may also call tools: `{ toolCalls: [{ name: 'rng', arguments: { type: 6 } }] }`. The server runs them and asks again, with each result as a `tool` message.
- `provider.requests` is every request it got; `provider.chatRequests` is the bodies of the chat ones, so a spec can check what the server sent (the model, the messages, the tools).
- It is reset before each test (requests forgotten, default reply back).
- It paints pictures too, at `POST <provider.baseUrl>/images/generations`: the server is started with `OPENAI_BASE_URL` set to the stand-in, so an image profile of the "OpenAI" provider (with any made-up key) gets its pictures there. By default each picture is a plain 64-pixel square. `provider.painting` is a function of the request that answers the PNGs (`plainPicture([r, g, b])`) or `{ status, message, code }` for a refusal; one that waits keeps the attempt running. `provider.imageRequests` is what was asked for. `web/e2e/l30/studio.ts` shows the key and the profile being made.
- It answers `POST <provider.baseUrl>/embeddings` (a vector made of each text's words, 1536 long unless the request says otherwise) and `POST <provider.baseUrl>/moderations` (nothing flagged), for the "OpenAI" provider. Both are in `provider.requests`.
- A `ready` instance already has a connection profile for it (`OpenAI-Compatible - stand-in-chat`, the default). To add one through a screen, the provider is "OpenAI-Compatible" (`STAND_IN_PROVIDER_NAME`), the base URL is `provider.baseUrl`, and it needs no key.

The server makes other model calls of its own (titles, memory, and so on). They go to the same stand-in and get the same kind of reply; filter `provider.chatRequests` if a spec counts turns.

## A surface one UI does not have yet

A spec for a surface must pass on React first. Until the lane's port lands, it cannot pass on Angular, and it says so in one line:

```ts
import { expect, notPortedYet, test } from '../support/harness';

notPortedYet('L7', 'the character list');

test('the list shows every character', async ({ page }) => { … });
```

The tests still run on Angular and **must fail** there. When the surface arrives they pass, Playwright reports "Expected to fail, but passed", and the run is red until the line is deleted. So a declaration cannot outlive its reason. Inside a `test.describe` it covers that block; at the top of a file, the file.

Two relatives, both rare:

- `notPortedYetStep(ui, 'L7', 'what', step)` runs one step on React only, for a flow whose Angular form is shorter until a lane ports the rest (first run's provider step was one until L25 ported the wizard). Use it only for a step the flow cannot finish without, so the spec breaks on Angular when the longer form arrives.
- `recordedDifference('where it is recorded')` skips the tests on React, for something Angular does and React, by a written decision, does not. Such a spec is no evidence of parity.

To list them all:

```bash
grep -rn "notPortedYet\|recordedDifference(" web/e2e
```

A lane's pull request deletes the `notPortedYet` lines for its surface. If the two UIs behave differently and no decision says they should, do not paper over it in the spec: report it.

## Accessibility audits

A file named `*.a11y.ts` belongs to the `a11y-*` projects. It walks to each state a spec of the surface visits and audits the page with axe-core, with the WCAG 2.2 AA tags:

```ts
import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';

const KNOWN: readonly KnownFinding[] = [];

test('the character list passes axe', async ({ page, ui }) => {
  await page.goto('/workspace?open=aurora');
  await expect(page.getByRole('heading', { name: 'Characters' })).toBeVisible();
  await audit(page, ui, 'the character list at rest', KNOWN);
});
```

`audit` waits for animations to finish, then fails (printing axe's own account of each failure, such as the contrast ratio and colours) on any violation the file's `KNOWN` table does not list, **and** on a row of the table it no longer finds (so a fix is red until its row is deleted). A row names the state (its label, or a pattern for a finding that shows in several states), the UI (`'react'`, `'angular'` or `'both'`), the axe rule, a pattern for the element, and the reason it is still there. Audit each state that looks different: at rest, each menu and dialog open, an error showing, a narrow window. A new finding is fixed, or reported; it goes in `KNOWN` only with a reason and an owner.

The audits of `foundation/` cover start-up, the workspace shell and (Angular only) the development gallery.

## In CI

The `End to end` job of `.github/workflows/ci.yml` runs on every pull request that is not docs-only: two runners, one per UI, each building what its UI needs, installing Chromium, then running that UI's specs and audits with one worker. Its result is a row of the CI Summary, so a pull request cannot go green without it.
