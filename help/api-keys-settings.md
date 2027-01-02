---
url: /settings?section=api-keys
---

# API Keys

> **[Open this page in Quilltap](/settings?section=api-keys)**

An API key is a secret code that proves to an AI provider (OpenAI, Anthropic, Google and so on) that a request comes from your account. Quilltap does not run an AI model itself. It sends your text to a provider, and the provider needs your key to accept the request and bill your account. This page covers adding, testing, replacing, deleting, exporting and importing keys.

Treat a key like a password. Quilltap stores every key encrypted and shows only the last four characters afterward. A key is sent only to the provider it belongs to, when Quilltap makes a request on your behalf.

## Do I need a key?

You need one for every cloud provider you use. You do not need one for Ollama, which runs on your own computer, or for the Built-in embeddings. llama.cpp and OpenAI-Compatible servers may or may not need one: add a key only if your server asks for one (a `llama-server` started with `--api-key`, for example).

Your provider bills you directly for what the key is used for. Quilltap does not add any charge.

## Where keys are

Keys live in **Settings**, in the **Connections** group, on the **Providers** card. The card has two views, chosen with the buttons at its top.

- **By provider** (the default) shows one card per provider. Open a provider's card and its keys are listed first, under **Keys**, followed by every profile that uses the provider. The card header says how many keys and profiles it holds.
- **By kind** shows four lists: **API Keys**, **Connection Profiles**, **Image Profiles** and **Embedding Profiles**. The API Keys list has **+ Add API Key**, **Import** and **Export** buttons.

Quilltap remembers the view you chose, in this browser. The link at the top of this page opens **By kind** with the API Keys list open.

Each key row shows its **label**, its provider with the last four characters of the key (for example `OPENAI • ••••abcd`; a key shorter than 12 characters shows only dots), and **Last used** once it has been used. A **Test** button and a delete button sit on the row. A key that is switched off says **Switched off** and has a **Switch on** button in place of **Test**.

## Get a key from a provider

You get a key from the provider's own website, usually under an "API keys" page of your account. Most providers show the key only once, so copy it straight away. Providers usually require a payment method or prepaid credit before a key will work.

- **OpenAI**: platform.openai.com, API keys.
- **Anthropic**: console.anthropic.com, API keys.
- **Google (Gemini)**: aistudio.google.com, **Get API Key**.
- **Other providers** (Grok, DeepSeek, Z.AI, NanoGPT, OpenRouter): follow the provider's own documentation.

A chat-app subscription (ChatGPT Plus, Claude Pro and the like) is not an API account. API access is billed separately.

## Add a key

From a provider that already has a card:

1. Open the provider's card in the **By provider** view.
2. Click **+ Add**, then choose **API key**.
3. The form opens with the provider already chosen. Type a **Label**, paste the **API Key**, and click **Create API Key**.

For a provider with no card yet, use the **Add a provider** card at the end of the list. **Add an API key** opens the same form with a provider picker. **Open the Setup Wizard** walks you through key, models and profiles together. See [AI Stack Setup Wizard](setup-wizard.md). In the **By kind** view, **+ Add API Key** does the same as **Add an API key**.

The form's fields:

- **Label** (required): a name you will recognize, for example "Personal OpenAI". It helps when you keep more than one key per provider.
- **Provider** (required): the list includes only providers that can hold a key. Ollama is not listed because it never needs one.
- **API Key** (required): paste the key. It is encrypted when saved.

If you press Escape after changing something in the form, Quilltap asks whether to discard your changes first. A click outside the form does not close it while it holds changes. **Cancel** always closes it without saving. The windows for exporting and importing keys guard a passphrase you have typed in the same way.

After the key is saved, Quilltap looks for profiles of that provider that have no working key and links them to the new one. It shows a message for each profile it connects. Connection profiles that use the Courier are left alone, because they never send a key.

If an embedding profile was waiting for a key, for example after you restored a backup on another computer, its search-data tasks were held in the Tasks Queue as **Waiting for an API key**. Saving the key starts them. See [Backup & Restore](system-backup-restore.md).

## Test a key

1. Click **Test** on the key's row.
2. The result appears under the row: **Key is valid**, an error message such as "Key is invalid", or **Connection failed** if Quilltap could not reach the provider at all.

A test makes one small request to the provider. For a Google (Gemini) key it lists the models the key can use, so it does not run a paid generation and does not depend on any one model being available. For a web search provider, the test goes to the same address that web searches use.

Test a new key right after adding it. An invalid result usually means a typo, an incomplete copy, a revoked key, or, for a provider whose test runs a small request, an account without credit (a Google test only lists models, so it needs no credit). **Connection failed** points to your network or a provider outage.

## A key that is switched off

A stored key can be switched off without being deleted. Quilltap itself has no button for this; it is done through Quilltap's programming interface. While a key is off, Quilltap sends it to no one. Anything that needs the key stops with a message that gives its label, for example: *The API key "Work account" is switched off. Switch it on under API Keys, or choose another key for this profile.* A chat reply or a background task whose profile has a [fallback](connection-profiles.md) goes on to it, and search-data (embedding) tasks wait in the Tasks Queue as **Waiting for an API key**.

To use the key again, click **Switch on** in its row. Waiting search-data tasks then start. To test a key that is off, switch it on first.

## Replace a key

You cannot edit a key. To swap in a new one from the provider:

1. Add the new key.
2. Open each profile that used the old key (click its row on the provider's card) and choose the new key. Profiles that already lost their key are linked to a new key of the same provider automatically.
3. Test the profile.
4. Delete the old key.

## Delete a key

1. Click the delete button on the key's row.
2. A small box asks "Delete this API key?". Click **Delete key**.

Deleting a key does not delete the profiles that used it. Those profiles show a **No API Key** badge, and a notice at the top of Settings says that a profile is missing its key or provider. Choose another key for each profile, or add a new key, to fix it.

Deleting a key here does not cancel it with the provider. If the key was exposed, revoke it on the provider's website too.

## Use more than one key per provider

You can store several keys for the same provider, for example for separate accounts, for a spare during key rotation, or to keep one project's usage separate. Each profile uses exactly one key, which you choose in the profile. If a provider has only one key, the profile form picks it for you.

## Back up and restore keys

Export and import work on the whole set of keys, so they are on the **API Keys** list in the **By kind** view.

### Export

1. Switch the Providers card to **By kind**.
2. Click **Export** on the API Keys list.
3. Enter a passphrase of at least 8 characters, enter it again, and click **Export Keys**.
4. Save the downloaded file.

The file is encrypted with your passphrase. If you forget the passphrase, the file cannot be opened, and Quilltap cannot recover it. Keep the file somewhere safe.

### Import

1. Click **Import** on the API Keys list and choose an export file (a `.json` file).
2. Enter its passphrase and click **Verify**.
3. Review the keys that were found. A warning appears if the file's signature could not be verified, for example if it came from another Quilltap instance or was edited. You can still import it.
4. If any keys in the file already exist (same provider and label), Quilltap asks how to handle duplicates: **Skip duplicates**, **Replace existing**, or **Import as new** (creates new keys with modified labels). This question does not appear when there are no duplicates. A key that was saved under an older name of the same provider counts as a duplicate too.
5. Click the button at the bottom, which reads **Import** followed by the number of keys, for example **Import 3 Keys**.

If the file itself has two different keys with the same provider and label, the second does not overwrite the first. It replaces another saved key of that name if there is one and you chose **Replace existing**. Otherwise it is saved under a new label, such as "Work (imported)". With **Skip duplicates**, both are skipped if a key of that name is already saved. The same key listed twice is saved once.

If Quilltap cannot read the keys you already have, the import stops with an error and saves nothing. Try again in a moment.

Imported keys are linked to profiles that were missing a key, as when you add a key by hand.

## Supported providers

The key form offers these providers:

- **OpenAI**
- **Anthropic**
- **Google Gemini**
- **Grok (xAI)**
- **DeepSeek**
- **Z.AI (GLM)**
- **NanoGPT**: one key for many chat, image and embedding models.
- **OpenRouter**: one key for hundreds of models from many companies.
- **OpenAI-Compatible**: any service that speaks OpenAI's protocol (Together, Fireworks, Groq, a hosted vLLM, a company gateway). The key is optional.

Search plugins also take a key. Two are bundled, and one key for either is enough for the web search tool:

- **Serper Web Search**: Google results through [serper.dev](https://serper.dev/).
- **Brave Web Search**: results from Brave's own index through the [Brave Search API](https://brave.com/search/api/). Brave asks for a payment card when you subscribe and gives a monthly credit that covers a modest number of searches; check Brave's pricing page for the current terms.

If you save an active key for both, choose which one the web search tool uses on the **Web Search Provider** card, in **Settings** under **Games & Tools**. A project and a single chat can each choose their own. If the chosen provider fails, Quilltap tries the other. See [Web Search Provider](web-search-provider.md).

Providers come from plugins, so the list can grow. See [Plugins](plugins.md).

## If something goes wrong

**Test says the key is invalid.** Copy the whole key again and watch for stray spaces. Check that the key is for the provider you chose, that it has not been revoked or expired, and that the provider account has credit.

**Test says Connection failed.** Quilltap could not reach the provider. Check your internet connection, any proxy or firewall, and the provider's status page.

**Test runs for a while and then says the key is invalid.** The provider accepted the request but never answered, so Quilltap stopped waiting and reported the key as invalid. Quilltap waits 15 seconds for most providers (OpenAI, Anthropic, Google, Grok, OpenRouter, DeepSeek, NanoGPT, Z.AI, OpenAI-compatible and Ollama) and 10 seconds for llama.cpp, and it does not try again. A web search key (Serper or Brave) is tested with one small search, and Quilltap stops waiting for it after 15 seconds. Check the provider's status page and test the key again later.

**A message says that an API key is switched off.** Find the key on the **Providers** card and click **Switch on**, or choose another key in the profile. See "A key that is switched off" above.

**A message says "API key not found".** The profile names a key that has been deleted. Open the profile and choose another key.

**A profile says "No API Key".** Its key was deleted or never set. Open the profile and choose a key.

**I can't find my provider in the list.** Providers come from plugins. If a provider is missing, its plugin may be disabled. Look on the **Plugins** card in the **Data & Maintenance** group.

**My key stopped working after I rotated it.** Add the new key and choose it in the profile, as described under "Replace a key".

**I see only four characters of my key.** That is intentional. The full key is never shown again after it is saved. If you lose it, create a new one on the provider's website.

**The key form does not list Ollama.** Ollama on your own computer needs no key. Create the profile directly. See [Connection Profiles](connection-profiles.md).

## Keep keys safe

- Do not paste a key into a chat or into any file you share.
- Give each key a clear label, and delete keys you no longer use.
- Rotate keys now and then, and revoke old ones on the provider's website.
- Store exported key files as carefully as passwords.

## In-Chat Settings Access

Characters with help tools enabled can read your configured profiles with the `help_settings` tool, using the categories `"connections"`, `"embeddings"` or `"images"`. The results show which profiles exist and which providers and models they use. API keys are never disclosed, not even in part.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=api-keys")`

## Related Pages

- [Connection Profiles](connection-profiles.md) — use a key to set up a chat model
- [Embedding Profiles](embedding-profiles.md) — cloud embeddings also need a key
- [Image Generation Profiles](image-generation-profiles.md) — image providers use keys too
- [Provider Recommendations](provider-recommendations.md) — which providers to use for what
- [AI Stack Setup Wizard](setup-wizard.md) — guided setup of keys, models and profiles
- [Plugins](plugins.md) — providers are added by plugins
