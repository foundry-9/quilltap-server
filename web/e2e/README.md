# The end-to-end harness

Browser specs that run against a built Quilltap server. They came with the 5.0 port (spec 2, [§5.9](../../docs/developer/features/v5-0-angular.md)), where each passed on the React app first.

- `support/harness.ts` is the one import for a spec: `test` and `expect`.
- `support/instance.ts` starts an instance; `support/egress.ts` (with `egress-guard.mjs`) keeps what it sends on this machine; `support/provider-stand-in.ts` is the model provider it talks to; `support/axe.ts` is the accessibility audit.
- `foundation/` holds row A8's specs (first run, unlock, tabs, spacing, the block on outside connections) and audits. A lane puts its own in `web/e2e/<lane>/` (`web/e2e/L7/…`).
- The Playwright configuration is `playwright.config.ts` at the repository root.

## Running it

The harness starts the **built** server, so build first. It tells you which command is missing if you forget.

```bash
npm run build
```

`npm run build` makes the plugins, the server and the Angular app; `npm run build:server && npm run build:web` is enough when no plugin changed. Rebuild after changing application code; a change to a spec needs no rebuild.

The browser is Playwright's own Chromium. Install it once per machine:

```bash
npx playwright install chromium
```

Then run a project, a file or one test:

```bash
npx playwright test --project=angular
```

```bash
npx playwright test --project=angular web/e2e/foundation/tabs.spec.ts
```

```bash
npx playwright test --project=angular -g "closing the last tab"
```

| Project | Files |
|---|---|
| `angular` | every `*.spec.ts` |
| `a11y-angular` | every `*.a11y.ts` |

`npm run test:e2e` runs both. Add `--headed` to watch, `--trace on` to record a trace, `--debug` to step. A failure leaves a screenshot, the page's console (`browser-console.txt`) and the server's output (`server-output.txt`) under `test-results/e2e/`; CI adds a trace and uploads the folder as an `e2e-<shard>` artifact (`npx playwright show-trace <trace.zip>` opens one).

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

**Every spec file gets its own instance**: a new data folder in the system's temporary folder, the built server on a free port, its own stand-in. It is deleted when the file is done. Nothing ever touches a real instance, and the server sees none of your shell's environment.

- By default the instance is **`ready`**: first run was done through the API, with a made-up passphrase, an operator called "Ottoline Marsh", and a default connection profile pointing at the stand-in. The tests of one file share it and run in the order written, so a test may rely on what an earlier one in its file left, but it is kinder to the next reader to leave things as found.
- `test.use({ startAs: 'new' })` gives an instance where nothing is set up. Each test then gets a fresh one, since the first test to use it ends its being new.

Each project runs one file at a time (one worker). Starting an instance takes about five seconds, so prefer several tests in one file to several files with one test each.

## Finding things

A spec selects by **role and accessible name** (`getByRole`, `getByLabel`, `getByText`), and where that cannot say it, by a **hook in the theme catalogue** (`lib/themes/hooks/`, listed in [THEME_HOOKS.md](../../docs/developer/THEME_HOOKS.md)): `page.locator('.qt-tab-close')`. Nothing else: no element names (`qt-modal`, `button`), no ids, no utility classes, no test ids, no XPath. `npm run lint` checks every selector (`web/scripts/check-e2e-selectors.ts`).

If something cannot be found that way, **that is a finding to report**, not a reason to add a hook the catalogue does not name.

## Waiting

No fixed sleeps, ever. Wait on what the page shows:

```ts
await expect(page.getByRole('status')).toHaveText('Saved');
await expect.poll(() => provider.chatRequests.length).toBe(1);
```

Read a list in one call (`locator.allTextContents()`, `locator.evaluateAll(…)`), not item by item in a loop: an item that leaves while you are reading stalls the read. When the thing you wait for is not on screen (a debounced save), poll what it changes (`expect.poll`) and say so in a comment.

To hold back a chat's reads while a line is on its way, use `holdOnceSent` (`l3/support.ts`), which starts at the send. A hold set up straight after `openChat` can catch the read that ends the opening turn; the line then waits in the composer for ever.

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

`main.mjs` is the server and `child-entry.mjs` the job child. The server works in the background, so an attempt can come from something an earlier test of the file set up. One made after a file's last test fails the next file's first test, or the run, and the message names the file it belongs to. In a test that is expected to fail, the attempt is reported by the next check instead.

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

## Accessibility audits

A file named `*.a11y.ts` belongs to the `a11y-angular` project. It walks to each state a spec of the surface visits and audits the page with axe-core, with the WCAG 2.2 AA tags:

```ts
import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';

const KNOWN: readonly KnownFinding[] = [];

test('the character list passes axe', async ({ page }) => {
  await page.goto('/workspace?open=aurora');
  await expect(page.getByRole('heading', { name: 'Characters' })).toBeVisible();
  await audit(page, 'the character list at rest', KNOWN);
});
```

`audit` waits for animations to finish, then fails (printing axe's own account of each failure, such as the contrast ratio and colours) on any violation the file's `KNOWN` table does not list, **and** on a row of the table it no longer finds (so a fix is red until its row is deleted). A row names the state (its label, or a pattern for a finding that shows in several states), the axe rule, a pattern for the element, and the reason it is still there. Audit each state that looks different: at rest, each menu and dialog open, an error showing, a narrow window. A new finding is fixed, or reported; it goes in `KNOWN` only with a reason and an owner.

The audits of `foundation/` cover start-up, the workspace shell and the development gallery.

## In CI

The `End to end` job of `.github/workflows/ci.yml` runs on every pull request that is not docs-only: five runners, each building the server and the Angular app, installing Chromium, then running a fifth of the specs and audits with one worker. Its result is a row of the CI Summary, so a pull request cannot go green without it.
