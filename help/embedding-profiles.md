---
url: /settings?section=embedding-profiles
---

# Embedding Profiles

> **[Open this page in Quilltap](/settings?section=embedding-profiles)**

An embedding profile tells Quilltap which service turns text into embeddings. An embedding is a list of numbers that represents the meaning of a piece of text, so that two passages about the same thing get similar numbers even when they use different words. Quilltap uses embeddings for semantic search: finding the memories, document passages and help pages that match what is being discussed, not just the ones that share keywords. A search for "cat" can find a memory about a "feline", for example.

The Commonplace Book (a character's long-term memory) needs a default embedding profile to work. You do not have to set one up: on first run Quilltap creates a profile named **Built-in TF-IDF** and makes it the default. It is free, needs no API key and works offline. It matches by shared words rather than by meaning, so a real embedding model finds memories more precisely. You can switch to one at any time, in the setup wizard or on this page.

**The setup wizard and Built-in.** The wizard's step called **The Memory Engine** offers **Built-in (TF-IDF)** next to each provider you set up. Choosing it, or skipping the step, changes nothing and keeps the profile you already have. The wizard only creates a new embedding profile, and makes it the default, when you pick a cloud or Ollama provider and a model.

## Where to find embedding profiles

Embedding profiles live in **Settings** under the **Connections** group, on the **Providers** card. There are two views, chosen with the buttons at the top of the card.

- **By provider** (the default) shows one card per provider. Open the card for the provider that does your embedding (OpenAI, Ollama, llama.cpp, NanoGPT, OpenRouter, or Built-in (TF-IDF)). Its profiles are listed under **Profiles**, and embedding profiles carry an **Embedding** badge. Click a row to open that profile.
- **By kind** shows four lists: **API Keys**, **Connection Profiles**, **Image Profiles** and **Embedding Profiles**. The Embedding Profiles list shows each profile with a badge for its provider (the provider's icon and name), its model, dimensions, API key or base URL, and how many items are embedded. It also has the buttons for editing, deleting and re-embedding.

Quilltap remembers your choice of view in this browser. A link to this page opens **By kind** with the Embedding Profiles list already open.

## Which provider should I choose?

| Provider | Needs | Cost | Notes |
|---|---|---|---|
| **Built-in (TF-IDF)** | Nothing | Free | Works offline. Matches shared words rather than meaning, so it is weaker than the others. A good starting point. |
| **OpenAI** | An OpenAI API key | Pay per use | Good quality. `text-embedding-3-small` is the usual choice. |
| **Ollama** | Ollama running on your computer or network | Free | Private and offline. Quality and speed depend on your hardware. |
| **llama.cpp** | A `llama-server` started with `--embeddings` | Free | Private and offline. For people who already run llama.cpp. It needs its own server, separate from the one you chat with. |
| **NanoGPT** | A NanoGPT API key | Pay per use | One key also covers chat and images. Offers OpenAI, BGE, Qwen, Gemini and other embedding models. |
| **OpenRouter** | An OpenRouter API key | Pay per use | One key also covers chat. Offers OpenAI and Cohere embedding models. |

Embedding prices are separate from chat prices and are usually very small. The provider's own price list has the current rates.

### Providers from plugins

A plugin can add a provider that does embeddings. When you install one, its provider is listed too, in the **Provider** list of the embedding profile form next to the providers above, and you set up a profile for it the same way. The plugin's own documentation says what it needs, such as an API key or a server address. See [Plugins](plugins.md) for installing one.

The models Quilltap lists out of the box:

- **OpenAI**: Text Embedding 3 Small (1536 dimensions, the cheaper choice), Text Embedding 3 Large (3072 dimensions, more accurate) and Ada 002 (an older model; 3 Small is the better choice).
- **Ollama**: Nomic Embed Text (768), MixedBread Embed Large (1024), All MiniLM (384, small and fast), Snowflake Arctic Embed (1024) and others. You can type any model name you have installed.
- **llama.cpp**: none. The server serves the one model it was started with, and **Fetch Installed Models** reads its name.
- **NanoGPT** and **OpenRouter**: OpenAI's embedding models plus several others. NanoGPT's models can be fetched live from NanoGPT.

A "dimension" here is just the length of the list of numbers. Bigger is not always better: it means more storage and slower searches.

## Create an embedding profile

1. If the provider needs a key, add one first. On the provider's card choose **+ Add**, then **API key**. See [API Keys](api-keys-settings.md).
2. On the provider's card, choose **+ Add**, then **Embedding profile**. The form opens with the provider already chosen, and with its key if the provider holds exactly one. The entry is greyed out for a provider that offers no embeddings. In the **By kind** view, use the button on the Embedding Profiles list (**Create First Profile** when the list is empty). The form opens on the first provider in the list; pick the one you want.
3. Fill in the form:
   - **Name** (required): any name that is not already used by another embedding profile. While you type a name another embedding profile has, a note under the field says so and **Create Profile** stays greyed out. See "Profile names must be unique" below.
   - **Provider** (required). Changing it clears the key and model fields. If the new provider needs a key and you have exactly one stored for it, that key is chosen for you.
   - **API Key**: for providers that take one. It is marked required when the provider needs a key. If none are stored for that provider, a note under the field says so; add a key for that provider first. For llama.cpp the key is optional: leave it on "None — the endpoint needs no key" unless you started the server with `--api-key`.
   - **Base URL**: for Ollama and llama.cpp. Choosing the provider fills in its usual address, `http://localhost:11434` for Ollama and `http://localhost:9931` for llama.cpp, and switching between the two changes it to match. Change it if your server runs elsewhere; an address you typed yourself is kept when you switch.
   - **Model** (required; not shown for Built-in): choose from the list, or type a model name when there is no list. A line under the field gives the chosen model's name, length and description when Quilltap knows them. For Ollama and llama.cpp, click **Fetch Installed Models** to add what the server has to the list. For Ollama, that covers only models that can compute embeddings, so your chat models are left out. Ollama reports a model installed without a tag as `name:latest`; that is the same model as `name`, so the list shows it once. (An old version of Ollama that does not report what each model can do lists them all.)
   - **Test** (under **Model**): embeds one short line of text with the chosen provider, key and model, and shows whether it worked and, if so, the length of the vector that came back. It is greyed out until you choose a model, and a key if the provider needs one. Testing a paid provider costs a very small amount.
   - **Dimensions (optional)**: the length of the vectors. Choosing a known model fills this in. Leave it empty to use the model's own length.
   - **Set as default embedding profile**: tick it to make this the profile Quilltap uses.
4. Click **Create Profile**.

If you close the form with the **×** button or the Escape key after changing something, Quilltap asks whether to discard your changes first. A click outside the form does not close it while it holds changes. **Cancel** always closes it without saving.

If you ticked the default box, Quilltap starts embedding your content with the new profile straight away. See "One embedding standard per instance" below.

## Profile names must be unique

Two embedding profiles cannot have the same name. The check ignores capital letters and extra spaces at the ends, so "Local Index" and "local index " count as the same name. If you try to save a name another embedding profile already has, the form shows a message like "An embedding profile named "local index" already exists" and nothing is saved. Choose a different name and save again. The rule applies within each kind, so an embedding profile may share a name with a connection or image profile.

If an import or restore brings in an embedding profile whose name is already used here, Quilltap adds a number, for example "Local Index (2)".

When you upgrade to Quilltap 4.17, any embedding profiles that already share a name are renamed the same way. The oldest one keeps its name, and each later one gets a number. Nothing else about the profiles changes, and the default profile stays the default.

## Set up Ollama for embeddings

1. Install Ollama from ollama.com and start it.
2. Download an embedding model, for example `ollama pull nomic-embed-text`.
3. Create an Ollama embedding profile as described above. Keep the **Base URL** the form fills in if Ollama runs on the same computer, then click **Fetch Installed Models** and choose your model.

If Quilltap runs in Docker, `localhost` inside the container is the container itself, not your computer. See [Connection Profiles](connection-profiles.md) for how to reach Ollama from Docker.

## Set up llama.cpp for embeddings

llama.cpp's server, `llama-server`, can compute embeddings, but only when it is started for that purpose. A server started with `--embeddings` does embeddings and nothing else, so it cannot also be your chat server. Run two servers on two ports: one for chat and one for embeddings.

1. Get an embedding model in GGUF format, for example a GGUF build of `nomic-embed-text`.
2. Start a server for it on its own port:

   ```bash
   llama-server -m nomic-embed-text.gguf --embeddings --port 9932 --ubatch-size 2048
   ```

3. Create a llama.cpp embedding profile as described above. Set **Base URL** to that server, here `http://localhost:9932`, click **Fetch Installed Models** and choose the model.

Why `--ubatch-size`: an embedding server refuses any text longer than this many tokens, and the default is only 512 (a token is a word or part of a word). When a passage is longer, Quilltap shortens it to fit and embeds the opening part, so the rest of the passage is not searchable by meaning. Raising `--ubatch-size` toward the model's own context size (2048 for `nomic-embed-text`) lets longer passages be embedded whole.

If the server was started with `--api-key`, store the key on the llama.cpp card first (**+ Add**, then **API key**) and select it in the profile before you click **Fetch Installed Models**.

## Edit an embedding profile

1. Click the profile's row on its provider card, or click **Edit** on its card in the **By kind** list.
2. Change the fields and click **Update Profile**.

A field you empty and save is cleared, not left as it was. If a value is rejected, the error message names the field.

## The default profile

Only one profile can be the default. The default is the one Quilltap uses for every memory, document and help-page search, and there is one embedding standard per Quilltap instance: whatever the default profile produces.

To change the default, open the profile you want and tick **Set as default embedding profile**. Because vectors from different models cannot be compared with each other, Quilltap re-embeds everything.

## One embedding standard per instance

Quilltap keeps all stored embeddings matched to the default profile automatically:

- **Changing the default re-embeds everything.** This happens when you make a different profile the default, or change the default profile's provider, model or dimensions. Quilltap queues the work and shows a notice. Help pages go first, then memories and conversations. The **Emb** badge in the page toolbar shows the queue draining.
- **A full re-embed replaces the embedding tasks from before it.** Tasks that are waiting, held or paused on the **Tasks Queue** card are removed, and new ones are queued. This includes an earlier **Re-embed All Memories** task that had not finished. Two kinds of task stay: a full re-embed you asked for after this one, and a **Vocabulary Refit** of the same profile.
- **Only the default profile's work counts.** If you change the default again while a re-embed for the earlier profile is still waiting, that task ends without changing anything when its turn comes, and the new default's re-embed goes ahead.
- **Every startup checks the stored embeddings.** Any embedding that does not match the default profile is queued for re-embedding. Embeddings that already match are left alone, so a healthy instance pays nothing.
- **Document text with no embedding is tried again automatically.** This happens at every startup and once a day. See "Automatic retries for document text" below.
- **Memory is not lost mid-change.** While a re-embed is running, old and new vectors cannot be compared. Quilltap still checks each new memory against the old ones by their words, so a character does not pick up duplicate memories in the meantime.
- **One unreadable part does not stop the rest.** If Quilltap cannot read the help pages, one conversation or one document store during a re-embed, it goes on with everything else and writes a warning in its log that names what it left out. Click **Re-embed Everything** again once the problem is solved. If your memories cannot be read, the re-embed fails and is tried again.
- **Help pages index themselves.** At startup Quilltap re-indexes any help page that is new or has changed since the last upgrade. This never touches your memories or document stores, and you do not need **Re-embed Everything** for it.

### Automatic retries for document text

Quilltap splits the files in your document stores into pieces and makes an embedding for each. A piece can end up without one, for example because the provider was down or Quilltap was closed at the wrong moment. Search by meaning cannot find that piece. At every startup, and once a day while it is running, Quilltap looks for these pieces and queues embedding tasks for them. If your provider charges for embeddings, it charges for these too. The first startup after an upgrade may queue many of them.

Quilltap does not retry:

- text that is empty, or that the provider refused as too long
- files marked `embed: false` (see [Document Stores](mount-points.md))
- stores that are frozen or being converted

If the provider has accepted nothing since those pieces failed, Quilltap does not send everything again. Each time, it tries only 25 of the pieces that failed before, with up to three attempts each. Once the provider accepts anything for that profile, a memory for example, the next startup or daily check tries all the rest again. A piece that the provider refuses for a reason Quilltap does not recognize as final can therefore be sent again at every startup and every day. To retry a whole store without waiting, click **Scan** on the store's card.

To see the tasks, open the **Tasks Queue** card in Settings. You can pause or delete a task there, or click **Stop Queue** to stop all background work. A deleted task can come back at the next check, because its text still has no embedding. A paused one stays paused. See [Managing Tasks](system-tasks-queue.md).

### What re-embedding costs

Re-embedding with a paid provider makes one call per piece of text, so a large collection costs real money the first time. Check the **Emb** badge for progress.

## Buttons on the default profile

These appear on the default profile's card in the **By kind** list.

- **Re-embed Everything** (or **Refit Vocabulary** for Built-in). Runs the full re-embed. One click starts it.
- **Re-embed Mismatched**. Re-embeds only the items whose stored vector length differs from the profile's target length. Use it when you switched models and a few old vectors are left over. It does not cancel running jobs and makes no calls for items that already match. It also embeds memories, conversations and help pages that have no embedding, but not document text (see "Automatic retries for document text" above). It appears for non-Built-in profiles that have a known length. Click once, then click again to confirm (**Confirm: re-embed misfits at …d**).
- **Re-apply (Matryoshka)**. Appears only when the profile has a truncation length set. See the next section.

## Shorten vectors (Matryoshka truncation)

Some models, Qwen3-Embedding for example, are trained so that the first N numbers of a long vector are themselves a good shorter vector. Keeping only those N numbers saves storage and speeds up searches with very little loss in quality. This is called Matryoshka truncation.

The profile form does not have a field for it. It is stored as `truncateToDimensions` on the profile and is set through the Quilltap API (`PUT /api/v1/embedding-profiles/{id}`). The profile card shows **Truncate to** once it is set. `normalizeL2` is the matching setting that keeps vectors at unit length. It is on by default, and you should leave it on.

Only use this with models designed for it. Cutting a vector from an ordinary model, such as OpenAI's smaller models, destroys information and ruins search quality. If you do not know whether your model supports it, leave truncation unset.

Narrowing the truncation length on the default profile queues a local re-apply automatically. Widening it needs a full re-embed, because vectors cannot grow. The **Re-apply (Matryoshka)** button below is for running the slice again by hand.

### Re-apply (Matryoshka)

**Re-apply (Matryoshka)** cuts the vectors already stored down to the profile's truncation length. It makes no calls to the provider and costs nothing.

1. Click **Re-apply (Matryoshka)**.
2. Click **Confirm: slice to …d**.

Before it changes anything, Quilltap copies each affected database to a backup file next to the original, named like `quilltap.bak-pre-truncation-<date>.db`. It then shortens every stored vector that is longer than the target, normalizes it again, and compacts the database. On a few thousand items this takes seconds. Vectors that are already shorter than the target are skipped, because they would need a real re-embed. If you make another profile the default while this runs, or save a change to the default profile's provider, model, dimensions, or truncation length, it stops where it is. The vectors it has not reached are left for the re-embedding or re-apply that Quilltap queues when you save. An import that overwrites the default profile and changes one of these settings also stops it, but queues neither. After such an import, click **Re-embed Everything**.

## The Built-in (TF-IDF) profile

The Built-in profile needs no key, no network and no model. It builds a vocabulary from your own memories and the help pages, then matches passages by the words they share. Its quality is lower than a neural model, and Quilltap adjusts for that:

- It ignores each memory's date-and-place line when comparing, because those words would drown out the memory itself.
- It uses its own, lower similarity cut-offs when deciding whether a new memory repeats an existing one, so a restatement reinforces the original instead of creating a near-duplicate. The memory consolidation setting **Cluster threshold (Built-in)** is covered in [Memory Maintenance](memory-maintenance.md).
- It refits its vocabulary only when needed: when at least 25 memories (or a tenth of the collection, whichever is larger) have arrived since the last fit, after a large import, or when you click **Refit Vocabulary**. Restoring a backup with **Import as New Data** does not count as a large import: a vocabulary you already have is kept, and restored memories count as new only if they were written after the last fit. Click **Refit Vocabulary** afterward to include their words.
- If your memories or the help pages cannot be read during a refit, the refit fails and is tried again. The vocabulary you had stays in use until one succeeds.

A new Built-in profile shows "Vocabulary not yet fitted. Add some memories to get started." until the first fit. When you make such a profile the default and you already have memories, Quilltap fits the vocabulary first and then re-embeds everything. You do not need to click anything. If you have no memories yet, there is nothing to learn from, so nothing is queued, even if a notice says that re-embedding has begun. Quilltap fits the vocabulary after the first memories arrive, at the latest during the daily maintenance or at the next start. Its card shows the vocabulary size and the time of the last fit.

## Delete an embedding profile

1. Switch the Providers card to **By kind** and find the profile in the Embedding Profiles list.
2. Click **Delete**. A small box asks "Delete this profile?". Click **Delete profile**.

Deleting is only done from the **By kind** list. Make another profile the default before you delete the current default, so memory search keeps working.

## If something goes wrong

**The profile card says "No API Key".** The profile has no key, or its key was deleted. Open the profile and choose a key. If you have a key for that provider, Quilltap links it automatically when you add it. See [API Keys](api-keys-settings.md). While the profile has no key, its embedding tasks wait in the Tasks Queue as **Waiting for an API key** instead of failing, and they start once the key is saved. A key that is switched off counts as no key here; the tasks start when you switch it on.

**Ollama connection failed, or Fetch Installed Models shows an error.** Check that Ollama is running, that **Base URL** matches it (the default is `http://localhost:11434`), and that the model is installed (`ollama pull <model>`). A firewall can also block the connection. Under Docker, see [Connection Profiles](connection-profiles.md).

**A llama.cpp embedding profile fails with "This server does not support embeddings".** The profile points at a server that was not started with `--embeddings`, usually your chat server. Start a second `llama-server` with `--embeddings` on another port and put that address in **Base URL**.

**llama.cpp search finds the start of long passages but not the rest.** The server's `--ubatch-size` is smaller than your passages, so Quilltap shortened them. Restart the server with a larger `--ubatch-size`, then use **Re-embed Everything** on the profile.

**An OpenAI key does not work.** Use **Test** on the key row. An invalid result usually means a typo, a revoked key, or an account with no credit. Embeddings are billed separately from chat, so confirm that your OpenAI account has credit.

**The Provider field shows an error and a Retry button.** Quilltap could not load the list of installed providers, so the form has nothing to offer in the **Provider** list. This can happen while Quilltap is still starting up or if the server stopped answering for a moment. Click **Retry**. If the error comes back, reload the page, and check that Quilltap is still running.

**Saving says a profile with that name already exists.** Another embedding profile already has that name, ignoring capital letters and extra spaces. Choose a different name.

**Saving says "API key provider does not match profile provider".** The profile names a key that was stored for a different provider. A profile can only use a key stored for its own provider. Open the profile, choose a key for its provider under **API Key**, and save again.

**Saving says "Provider NAME is not available".** No installed plugin offers embeddings under that provider name. This happens when the plugin that supplied the provider was removed or failed to load. Reinstall or turn on the plugin (see [Plugins](plugins.md)), or choose another provider in the profile.

**Memory search returns poor results.** The usual causes are the Built-in profile (weak matching), a small model, or a re-embed that has not finished. Check the **Emb** badge for pending work. Switching to a stronger model makes the biggest difference.

**An embedding task fails with a timeout error.** The provider accepted the request but did not answer in time, so Quilltap stopped waiting. Quilltap waits two minutes for each embedding request, whichever provider does it. Listing a provider's embedding models stops after 15 seconds. The task is retried on its own while it has attempts left (see [Managing Tasks](system-tasks-queue.md)). If it keeps failing, check that the provider, or your local server, is running and answering.

**The embedded count stays at zero.** Check that a default profile exists and that its key is valid. The Embedding Profiles list shows `Embedded: x/y`, with counts of pending and failed items. A failed item is one that cannot be embedded, such as a text that is too long, or one that Quilltap stopped trying because your provider did not answer. Quilltap tries the second kind again by itself for document stores, a few at a time until the provider answers (see "Automatic retries for document text" above). To try a document store again at once, click **Scan** (or **Re-chunk**) on it after the provider is working. For memories, conversations and help pages, click **Re-embed Mismatched**. For Built-in, the vocabulary needs memories to learn from.

**A few memories stay pending although the queue is empty.** A memory that you or a character changed at the moment it was being re-embedded stays in the pending count until the next **Re-embed Everything**. Its search entry is normally made when the change is saved, so you do not need to do anything.

**The counts include items that no longer exist.** They should not. When you edit a document, Quilltap splits it into new passages and drops the old ones, and the old passages' entries are cleared at the next start-up, when a re-embedding begins, and shortly after a document store changes. Entries for deleted memories, deleted conversations, conversation chunks that were split again, and help pages are cleared at start-up and by the daily maintenance run. Deleting an embedding profile also removes its entries. If the counts look too high, restart Quilltap, or stop it and run `quilltap maintenance run --write`.

**A search says a vector is the wrong length, for example "query is 1024-d, stored is 4096-d".** The stored embeddings do not match the default profile's current length. This is usually temporary after a change. Restart Quilltap and the startup check queues the repair. For a truncation change, click **Re-apply (Matryoshka)**. For a different model, click **Re-embed Mismatched** or **Re-embed Everything**.

**Memory features seem to do nothing.** Make sure there is a default embedding profile with a valid key or running server, and that the **Emb** badge is not still working through a long queue.

**My cost went up after changing profiles.** Changing the default re-embeds the whole collection. That is one call per memory, document passage and help page. Switch back to a free option (Built-in or Ollama) if cost matters.

## In-Chat Settings Access

Characters with help tools enabled can read your configured embedding profiles with the `help_settings` tool and `category: "embeddings"`. The result lists each profile's name, provider, model and dimensions, and never includes API keys.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=embedding-profiles")`

## Related Pages

- [API Keys](api-keys-settings.md) — store the key a cloud embedding provider needs
- [Connection Profiles](connection-profiles.md) — the chat models, and how to reach Ollama from Docker
- [Chat Settings — The Staff Behind the Scenes](chat-settings-ai-services.md) — the Cheap LLM and other background-task settings
- [Memory Maintenance](memory-maintenance.md) — consolidation settings, including the Built-in threshold
- [Provider Recommendations](provider-recommendations.md) — which provider to pick for each job
- [Plugins](plugins.md) — install a plugin that adds an embedding provider
