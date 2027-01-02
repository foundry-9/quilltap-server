---
url: /settings?section=connection-profiles
---

# Connection Profiles

> **[Open this page in Quilltap](/settings?section=connection-profiles)**

A connection profile tells Quilltap how to reach one AI model. It names the provider (the company or program that runs the model, such as Anthropic, OpenAI or Ollama), the API key to use (a secret password that identifies your account with that provider), the model, and any settings for how the model should behave. Every character in a chat talks through a connection profile, so you need at least one before you can chat.

You can make as many profiles as you like. Common patterns are a fast, cheap profile for everyday use and background work, a stronger and more expensive profile for important scenes, and separate profiles for different accounts.

## Where to find connection profiles

Open **Settings** and go to the **Connections** group. Profiles live on the **Providers** card. The card has two views, chosen with the buttons at its top.

**By provider** is the default. It shows one card per provider (Anthropic, OpenAI, Ollama and so on). Each card lists that provider's API keys first, then every profile that uses the provider: connection, image and embedding profiles together. Connection profiles carry a **Connection** badge. Click a profile's row to open it. A provider appears here if it has a key or if any profile uses it, so a provider that needs no key, such as Ollama running on your own computer, is listed too.

Profiles that use the Courier (see "The Courier transport" below) are not filed under any provider. They sit on their own card called **The Courier**, after all the provider cards. Its **+ Add** menu offers only a connection profile, with the Courier already chosen as the transport.

**By kind** lists every connection profile in one column, whatever its provider. This view has the **+ Add Profile** button, drag-to-reorder, **Reset Sort Order**, and the **Delete** button for each profile. The link at the top of this page opens **By kind** with **Connection Profiles** expanded. Quilltap remembers the view you used last, in this browser.

## What a profile card shows

In the **By kind** list, each profile is a card with:

- The profile's name, and its provider and model underneath.
- Badges: **Default**, **Default Cheap**, **Cheap**, **Uncensored**, **No Tools**, the model class with its tier (for example "Extended (Tier C)"), and the capability if one is set (**Light**, **Workhorse** or **Flagship**).
- A warning badge if the provider needs an API key and the profile has none.
- The API key's label and the base URL, if any.
- The profile's temperature, max tokens and top P. A value you have not set shows "provider default".
- Tags, if you added any.
- A usage summary (next section).
- **Edit** and **Auto-Configure** buttons, and a delete control that asks "Delete this profile?" before it deletes anything.

Drag the grip on the left of a card to reorder profiles. The order you set is the order of this list.

## Usage: the Chat and Automatic lines

Each profile counts the calls made through it in two groups. A card shows a line for each group that has any calls:

- **Chat** counts calls made to answer a conversation: a character's reply in the Salon (Quilltap's chat screen) including any tool calls it makes before it speaks, answers in the Brahma console or help chat, and replies to an `@Name` question.
- **Automatic** counts calls Quilltap makes on its own: saving memories, titling and summarizing chats, the Concierge's classifier, picture prompts for the Lantern, and the character wizards.

Each line shows the number of calls, including calls that failed, and the number of tokens they used. A token is a small piece of text, roughly three-quarters of a word, and providers bill by the token. Hover over a line to see input tokens, output tokens, and cache reads and writes where the provider supports caching.

Every provider call is counted, whether or not LLM logging is on.

## Profile names must be unique

Two profiles cannot have the same name. The check ignores capital letters and extra spaces, so "Claude Fast" and "  claude fast  " count as the same name. If you try to save a duplicate, the form shows "Another connection profile already bears this name. Names must be unique."

Unique names matter because lists in the Salon, such as the one where you choose a character's profile, show profiles by name with the model beside it. Two profiles that share a provider and a model but differ in settings can only be told apart by their names.

If you leave the name blank when creating a profile, Quilltap fills in the provider and model once you choose a model, and adds a number if that name is taken. If an import or restore brings in a name that already exists, Quilltap adds a number, for example "Claude Fast (2)".

## Create a connection profile

You need an API key first, unless your provider needs none (Ollama on your own computer, for example).

1. Open **Settings**, go to the **Connections** group and open the **Providers** card.
2. If the provider has a card, open it and choose **+ Add**, then **API key**. If not, use **Add an API key** on the **Add a provider** card at the end of the list. See [API Keys](api-keys-settings.md) for details.
3. Click **Test** on the new key to check it works.
4. On the provider's card, choose **+ Add**, then **Connection profile**. The form opens with that provider already chosen. If the provider has exactly one key, that key is chosen too. (In the **By kind** view, **+ Add Profile** opens the same form with OpenAI chosen; pick your provider from **Provider**.)
5. Fill in the form (the next sections describe each field).
6. Click **Create Profile**.

If you are new, fill in only the name, provider, key and model, click **Test Message**, then **Create Profile**. Every other setting has a sensible default. Chatting through a profile on a hosted provider is billed by that provider, by the token, so a larger model costs more per reply.

If you would rather be walked through the key, model and profile in one guided sequence, use the Setup Wizard. See [Setup Wizard](setup-wizard.md).

An **+ Add** entry is greyed out when the provider cannot do that kind of work: **Connection profile** on a search-only provider, **Image profile** on a provider that makes no images, or **API key** on one that takes no key. A card for a provider whose plugin is no longer installed offers only **API key**.

## The profile form: basics

The form is titled **Create Connection Profile** (or **Edit Connection Profile** for an existing one).

- **Transport** chooses **API (provider-backed)**, where Quilltap calls the model directly, or **The Courier (manual / clipboard)**. See "The Courier transport" below.
- **Name** is required and must be unique.
- **Provider** is the service to use. The list shows the providers installed in your copy of Quilltap that can chat.
- **API Key** lists the keys stored for the chosen provider. It is marked required for providers that need one. If you have exactly one key stored for such a provider, the form chooses it for you when it opens, and when you pick a provider before any key has been chosen. If you change **Provider** after a key has been chosen, the field goes blank and you choose the new provider's key yourself; the form remembers your earlier choice and shows it again if you switch back. If you have no key for the provider, a note under the field says so. For a provider where a key is optional (OpenAI Compatible), the first choice reads "None — the endpoint needs no key", and no key is chosen for you. The field does not appear for providers that take no key at all, such as Ollama.
- **Base URL** appears only for providers that need an address: Ollama, llama.cpp and OpenAI Compatible. Choosing one of them fills in a typical local address. If you switch between them, the filled-in address changes to the new provider's; an address you typed yourself is kept.
- **Model** is required, and a new profile starts with it empty: **Create Profile** stays greyed out until you give one. After you click **Fetch Models** it becomes a searchable list. Before that, type the model name yourself.

Under **Provider** the form also shows a "Non-image attachments" line that lists the other kinds of file the provider can be sent, such as PDF documents and text files, or "None". Whether the profile sends images is the separate image checkbox.

While you type a name another connection profile has, a note under **Name** says so and **Create Profile** stays greyed out. If you close the form with the **×** button or the Escape key after changing something, Quilltap asks whether to discard your changes first. A click outside the form does not close it while it holds changes. **Cancel** always closes it without saving.

Changing the **Provider** also changes which keys and base URL apply. The API key and base URL belong to the provider they were chosen under. If you move the dropdown to a different provider, the old key and base URL are set aside and not sent or saved. If you move back, your earlier choices are still there. Saving a profile removes any key or base URL left over from the wrong provider.

## Test the connection and fetch models

The **Connection Testing** panel has four buttons. Use them in this order.

1. **Connect** checks that the provider accepts your key and address. A green message means it worked. A red message shows the error from the provider.
2. **Fetch Models** asks the provider for its list of models and turns the **Model** box into a searchable list. It is greyed out until **Connect** has succeeded, for providers that need a key, and until a base URL is filled in, for providers that need one.
3. **Test Message** sends a short real message to the model and shows the reply. It needs a successful **Connect** and a chosen model. If a reply comes back, the whole path works.
4. **Auto-Configure** fills in the figures a profile needs. It needs a chosen model. The next section describes it.

None of these buttons saves the profile. Click **Create Profile** (or **Update Profile** when editing) when you are done. Fetching models and test messages call the provider, so they can cost a very small amount on a paid provider.

## Auto-Configure

**Auto-Configure** looks up facts about the model and fills in the profile: context window, maximum output, temperature, Top P, model class, capability, the uncensored flag, and, where it can find out, whether the model accepts tools and images through this particular provider. You can also run it from a profile's card in the **By kind** list.

It checks sources in order of reliability and uses the first one that knows:

1. **Your own history** (tool calling only). Quilltap reads the last fifty requests that sent tools to this model through this provider address, and counts how many came back as proper tool calls and how many came back broken. With at least five informative calls, if three or more failed and they are a third or more of the total, the route is judged unfit for native tools. If nine in ten or more worked, it is judged fit. Anything less clear is left to the next sources.
2. **The provider's own model catalog**, for providers that publish one (OpenRouter, NanoGPT, Google, Ollama and llama.cpp), read with this profile's key and address. The same model can behave differently depending on who serves it, so the provider's word on its own service counts most.
3. **The provider plugin's built-in model table**, where the plugin has one.
4. **OpenRouter's public catalog**, for the model's published limits. Its word on tools is used only for OpenRouter profiles.
5. **A web search plus your default model's own knowledge**, for anything still unknown, mainly temperature and Top P, which no catalog publishes. Without a search provider configured, the model answers from general knowledge.

When it finishes, the form lists each figure with where it came from, such as "NanoGPT's model catalog" or "estimated from web search and model knowledge", so you can tell a looked-up fact from a guess.

Some catalogs list a maximum output that is nearly the whole context window, which would leave no room for your prompt. When the listed figure is above 90% of the window, Auto-Configure sets **Max Tokens** to half the window and shows the listed figure beside it. You can change it afterward.

Three settings change only on good evidence:

- **Supports image attachments (vision input)** is ticked only when a catalog says the model accepts images. Otherwise your choice stands.
- **Capability** is set only when your default model gives an opinion on how strong the model is. No catalog publishes this, so Quilltap shows your default model what the model costs next to the same maker's other models (from OpenRouter's public catalog, when the model is listed there) and asks it to judge. It is a judgment, not a looked-up fact, so check it. When no model answers, or the model cannot tell, your choice stands.
- **Tool format** moves to **Simple JSON** only when a catalog says this route has no native tool calling, or your logs show its native tool calls failing, and only if it was set to **Auto** or **Native**. A format you chose yourself is left alone.

When you run Auto-Configure from a profile's card, the result is saved at once, so it leaves more of your own choices alone:

- **Uncensored-compatible** is never changed. To change it, edit the profile.
- **Temperature** and **Top P** are each changed only if the profile has no value for that setting, or still has the value the form starts a new profile with, which is 1 for both. A value you changed from 1 is kept. Quilltap cannot tell a 1 you chose on purpose from one you never touched, so it replaces that too.
- A new temperature or Top P is saved only if your default model, or another model that stood in for it, suggested one. If no model answers, both settings stay as they are.

The message that appears names the settings of yours that were left as they were. A value that an earlier run filled in counts as yours, unless it is exactly 1. To get a new suggestion, edit the profile and click **Auto-Configure** there, or click **Use provider default** under the slider, save, and run it from the card again.

In the editor, Auto-Configure fills in all of these on the form. Check them before you save.

The log check needs logs to read. A brand-new profile has none, and logs older than your retention setting are gone. If Auto-Configure needs a default connection profile to estimate missing figures and you have none, it finishes anyway if the catalogs supplied both limits, using ordinary defaults for temperature and Top P in the editor. From a profile's card, those defaults are not saved.

## Model parameters

The **Model Parameters (Optional)** section has up to three controls. A profile does not have to set any of them. If you leave one unset, the provider uses its own default, and the form shows "provider default".

- **Temperature** (0 to 2) controls how random the replies are. Low values give steadier, more predictable text. High values give more varied, creative text.
- **Max Tokens** is the longest reply the model may produce. Leave it empty for the provider's own limit. The form shows the model's reported limit when it knows it.
- **Top P** (0 to 1) is another way to control randomness, called nucleus sampling. Most people change either Temperature or Top P, not both.

To go back to the default for a slider, click **Use provider default** under it. To unset **Max Tokens**, empty the box.

Some providers no longer accept Temperature or Top P (Anthropic's current models refuse both). For those, the sliders are hidden, a note says the provider chooses its own, and only **Max Tokens** remains. Any values an older profile carried were removed.

Other numeric provider options behave the same way: an empty box means the model's own default applies, and the default is shown in grey inside the box.

Quilltap never sends a Max Tokens higher than the model allows. It learns each model's real ceiling from the provider and checks it again from time to time: every two minutes for an Ollama or llama.cpp server, every hour for other providers, and whenever plugins are reloaded. So if you restart a local server with a larger context window (for example llama-server's `-c`), replies use the larger window within a couple of minutes, without restarting Quilltap. Your figure stays as you wrote it, but the request is capped. When the provider reports the model's context window, the request is also capped to the room left after your prompt, so a Max Tokens close to the whole window still works.

Max Tokens and Top P are sent on every kind of reply, including the first reply to a message and regenerated ones. If a profile has a Max Tokens far above what you want to spend, lower it.

## The profile checkboxes

- **Set as default connection profile** marks this profile **Default**. To change the default, tick this box on another profile. It is the last checkbox in the form, below the provider's own options.
- **Mark as cheap LLM (for cost-effective tasks)** marks the profile **Cheap**. Quilltap prefers cheap profiles for background work. The **Default Cheap** badge appears on the one Quilltap picks for that. See [Chat Settings: AI Services](chat-settings-ai-services.md) for how background work chooses a profile.
- **Uncensored-compatible (suitable for dangerous/sensitive content routing)** tells the Concierge that this profile may be used when content would be refused elsewhere. The card shows an **Uncensored** badge. See [The Concierge](the-concierge.md).
- **Allow tool use** is described in its own section below.
- **Announce the speaker in multi-character scenes ([Name] prefill)** is described in its own section below.
- **Supports image attachments (vision input)** is described in its own section below.
- **Allow web search tool** lets a character use Quilltap's web search tool when this profile is in use. If the provider has its own built-in web search, a second box, **Use provider native web search**, appears. Native search is used in chats, in the Brahma Console, by the Scenario Builder for a real place, and by the wardrobe's **Import from instructions** when **Consult the wider web** is ticked. It needs no search plugin.

**Model Class** and **Max Context (tokens)** sit below the checkboxes, with **Capability** under them.

- **Model Class** groups models by size and shows a tier. It measures how much text a model can read and write at once. It does not measure how capable the model is; that is **Capability**, below. Auto-Configure sets the class for you: it picks the smallest class that holds both the model's context window and its maximum output. A line under the field says whether the class was "Measured from the limits by Auto-Configure" or "Chosen by hand". The classes are:

  | Class | Tier | Context up to | Output up to |
  |---|---|---|---|
  | Compact | A | 32,000 | 4,000 |
  | Standard | B | 128,000 | 16,000 |
  | Extended | C | 200,000 | 128,000 |
  | Expansive | D | 400,000 | 128,000 |
  | Deep | E | 1,000,000 | 128,000 |

  Expansive was added in version 5.0. When you upgrade, Quilltap checks each profile's class against the profile's own context and output limits. A class that matches those limits was measured by Auto-Configure, so it is measured again with the new table: a model with a window between 200,000 and 400,000 tokens moves from Deep to Expansive. A class that does not match the limits was chosen by hand and is left alone. A profile with no context or output limit saved keeps its class; run **Auto-Configure** on it, or choose the class yourself, to change it.
- **Capability** says how strong the model is. The default is "(Not stated)". Quilltap uses it when it picks a stand-in from your other profiles (see "Fallback" below). The choices are:

  | Capability | What it means |
  |---|---|
  | Light | A small, fast, inexpensive model: a maker's mini, nano, lite, flash or haiku line, or a small local model. |
  | Workhorse | A capable general-purpose model: a maker's middle line, or a large local model. |
  | Flagship | A maker's strongest current line, built for the hardest reasoning and writing. |

  Size and strength are separate. Nearly every current model has a large context window, so a small, cheap model and a maker's strongest one can share a model class. Set **Capability** on any profile you allow a stand-in for, and on the profiles that might stand in. Auto-Configure suggests one, and you can change it.
- **Max Context (tokens)** overrides the model's context window, which is the amount of text (the conversation, memories and instructions together) the model can read at once. Leave it blank to use the provider's figure, or for Ollama and llama.cpp the figure your server gives. On a saved profile, a line under the field gives the window Quilltap is using now and where the figure came from.

Quilltap never sends a request that is larger than this window. It fits a request in these steps:

1. Each fixed part gets a share of the room available for input: at most 40% for the character and its instructions, 25% for tool descriptions, 10% for memories and 5% for store knowledge. On a model with a window of about 32,000 tokens or more, the limits on the character, memories and knowledge change nothing. On a smaller model, a long character description is cut to its share. The tool list is shortened on any model where the full list needs more than its share, which in practice means windows under about 75,000 tokens for a plain chat and under about 150,000 for a chat in a project with a document store (see [Tools](tools.md)).
2. The conversation gets what is left, newest lines first.
3. If the request is still too large, Quilltap builds it again with no tools.
4. If it is too large even then, the turn is not sent. The chat shows an error that gives the size of the request, the size of the window, and whether the character or your message is the larger part.

When you see that error, raise **Max Context** if the model can hold more, choose a model with a larger window, or shorten the character or the message.

The same limit applies outside a Salon turn:

- **While a character uses tools.** A tool's result can be large, such as a long document. If it would push the next request over the window, Quilltap shortens the result and tells the model it was shortened. If the request still does not fit, the tool work stops with the same error.
- **In the Brahma Console, Calliope and the help chat.** When a long conversation no longer fits, the oldest turns are left out of what the model reads. Your saved conversation keeps every turn. If the model seems to have forgotten the start of a long conversation, this is why. Start a new conversation or raise Max Context.
- **In background work** such as memory extraction and titles. A prompt that does not fit is skipped. When the profile has no Max Context, Quilltap uses the window the provider reports for the model. A system message from Prospero (the tools and projects side of Quilltap) appears in the chat, once per model, saying that background work was skipped and giving the sizes. To get the work running again, raise Max Context or choose a larger model for background tasks.

For an Ollama or llama.cpp profile with Max Context blank, Quilltap asks your server for the window; see the provider options for each, below. For any other provider, when Max Context is blank, Quilltap looks the window up in this order and uses the first figure it finds: the provider plugin's figure for that exact model, then Quilltap's own table of older models, then the plugin's figure for the provider as a whole, then Quilltap's figure for the provider, and finally 8,192 tokens. The model name must match an entry exactly, apart from capital letters, a `:latest` tag on an Ollama model (`mistral:latest` is the same model as `mistral`), and a vendor prefix such as `openai/`. A longer or dated name, such as `gpt-4o-2024-08-06`, is not taken to be the shorter entry, so it gets the provider's figure. If the window Quilltap uses is wrong for your model, fill in Max Context.

## Edit or delete a profile

To edit, click the profile's row on its provider card, or **Edit** in the **By kind** list. Change what you need and click **Update Profile**. A change affects future messages, not earlier ones.

To delete, switch the **Providers** card to **By kind**, open **Connection Profiles**, and use the delete control on the profile's card. It asks "Delete this profile?" before it deletes; click **Delete profile** to go ahead. Chats and characters that used the profile will need another profile assigned. The provider's row view does not have a delete button.

## Choose a profile in a chat

In the Salon, the profile belongs to each character, not to the chat as a whole. You pick a profile when you add a character to a chat, create an NPC (a non-player character you make on the spot), or change a character's profile mid-chat from that character's participant card. A character's own page in Aurora also has a default profile. A change applies to that character's future replies only.

In those pickers, profiles you use most for chat are listed first, most calls at the top. Profiles never used for chat follow in the order you set in Settings. The Settings list itself is never reshuffled this way.

## Tags

Tags are labels such as "production", "fast" or "expensive" that help you remember what a profile is for. To add one, open a profile for editing and use the tag editor at the bottom of the form. Tags show on the profile's card. The tag editor appears only when editing an existing profile, so create the profile first.

## Custom base URLs and local servers

For a local or self-hosted server, choose **Ollama**, **llama.cpp** or **OpenAI Compatible** and enter its address in **Base URL**. Examples: `http://localhost:11434` for Ollama on your own computer, and `http://localhost:9931` for llama.cpp's `llama-server`. Click **Connect** to check it.

If you run Quilltap in Docker and Ollama (or another service) on your host computer, you do not need to change the address. Inside Docker, Quilltap swaps `localhost` and `127.0.0.1` in a provider's Base URL for `host.docker.internal`, so `http://localhost:11434` reaches Ollama on your host. On Linux, the container must be started with `--add-host=host.docker.internal:host-gateway` (the Quilltap start scripts do this). If you run Quilltap in a virtual machine you manage yourself, set the `QUILLTAP_HOST_IP` environment variable to the host's address and Quilltap will use it for the same swap.

## Allow tool use

A tool is something a model can call to do work for you, such as searching, reading a document or generating an image. The **Allow tool use** checkbox is a master switch for a profile. When it is off, no tools are sent to the model with this profile, whatever the chat or project tool settings say.

Turn it off when:

- A model handles tool calls badly. Some small or local models invent tool calls or produce garbled output.
- You want to cut cost. Tool descriptions use tokens on every request.
- You want plain conversation.

A profile with the box off shows a **No Tools** badge. The Brahma Console (the character-less model chat) and Calliope (the theme editor's assistant) do not run on such a profile and leave it out of their model pickers. The tool settings dialog in a chat using it explains that tools are switched off at the profile level. Tick the box again and the chat and project settings apply again at once.

New profiles start ticked or unticked depending on what the provider says it supports. For OpenAI Compatible, which could point at anything, new profiles start unticked. You know what your server is, so tick it if your server supports native tool calling (vLLM and LM Studio both do). Ollama and llama.cpp profiles start ticked.

## Tool format

When tool use is allowed, **Tool format** decides how tool calls travel between Quilltap and the model.

- **Auto (recommended)** uses the provider's native tool calling for models that support it and Simple JSON for the rest. To decide, Quilltap checks the provider's own list of its models (for Ollama, what each installed model says it can do), then the provider plugin's model table, then its own tables. A model none of them knows is tried with native tool calling.
- **Native function calling** forces the provider's own tool protocol. If the model cannot do it, Quilltap falls back to Simple JSON.
- **Simple JSON (<tool_call>…)** has the model write the call inside a `<tool_call>` block. Quilltap then stops the model at the closing tag so it cannot go on to invent a result. This is meant for smaller and local models without native tool calling.
- **Text-block ([[TOOL ...]]) — legacy** is an older format kept for compatibility. You rarely need it.

If you are unsure, leave it on **Auto**.

If the provider rejects a reply request because the model does not support tools, Quilltap sends the request again at once with Simple JSON, so the character keeps its tools. The status line in the chat reads "Retrying with text tools for" the character's name. This happens on **Auto** and on **Native function calling**. Quilltap then remembers, for one hour, that this model on this provider and server refuses native tool calling, and later replies in that hour start with Simple JSON. After the hour, or after Quilltap restarts, it tries native tool calling again. To skip the retry for good, set **Tool format** to **Simple JSON**.

## Keep tool results in full for (turns)

Below **Tool format** is **Keep tool results in full for (turns)**, set to **3** by default. A tool result, such as a search or a document reading, can be long. After this many of the model's replies (in a help chat, the Brahma Console and Calliope, a step in which the model only used a tool and wrote nothing is not counted), Quilltap shrinks an old result to a one-line note (the tool name, what was asked, and a reminder that the model can ask again). This happens only in what is sent to the model. The full result stays in the transcript and in the Salon.

Shrinking keeps long conversations cheaper. But it has a cost with providers that offer prompt caching (a discount for text that repeats exactly from the last request). Each shrink changes earlier history, so the cache is rebuilt from that point at a premium.

- **0** keeps every result in full. This is kindest to a cached model.
- **A larger number** such as 10 or 20 shrinks less often and keeps most of the cache's savings.
- **3** suits models without a cache.

In a room with several characters, the count passes faster than your own turns, because it counts the model's replies. Each character uses their own profile's figure. If a turn falls back to another profile, it keeps the history the first profile built.

## Announce the speaker in multi-character scenes

When several characters share a chat, each reply must come from one character only, or the model may write for everyone. Quilltap has two ways to enforce that, and the **Announce the speaker in multi-character scenes ([Name] prefill)** checkbox chooses the method for a profile.

- **Unticked (the default):** Quilltap adds a sentence to the system prompt (the standing instructions sent with every request) telling the model to respond only as that character. Current models follow this well, small ones included.
- **Ticked:** Quilltap starts the reply for the model with the character's name in square brackets, for example `[Marie]`, and the model continues from there. This is firmer, and can help an older or weaker model that keeps writing other characters' lines. Quilltap removes the tag from what you see.

If a turn falls back to another profile, that profile's own setting applies.

New profiles start unticked. Before Quilltap 4.16, profiles started ticked for most models, and the setup wizard and the profile form ticked the box on their own. So when you upgrade to 4.16, Quilltap unticks every profile that was ticked. If you want the firmer anchor on a profile, tick the box again; your choice is kept from then on. Some models do not handle a ticked box:

- **Claude**, whether reached directly through Anthropic or through OpenRouter, NanoGPT or an OpenAI-compatible proxy. Recent Claude models reject a pre-started reply and return an error on every reply. The form warns you if you tick it for such a model.
- **Models that reason before they answer.** DeepSeek's V4 models, for example, reject a pre-started reply. A local model on Ollama or llama.cpp opens its reasoning at the very start of its turn, so a pre-started reply leaves no room for thinking, and no thinking appears. The form warns you here too, including for a Z.AI profile with **Thinking Mode** set to **Enabled**, or left at **(model default)** on a GLM-4.5 or GLM-4.6 model. A newer GLM model left at **(model default)** may also think, but the form cannot tell, so it shows no warning; set **Thinking Mode** to **Disabled** if you tick the box for one.
- **Some open models served through a gateway** answer a pre-started reply with garbage, such as `<｜begin▁of▁sentence｜>` followed by unrelated text.

A backup or `.qtap` bundle from before the checkbox existed comes in unticked.

As a safety net, Quilltap cuts off a reply that drifts into another character's turn at the first foreign name tag.

## Supports image attachments

The **Supports image attachments (vision input)** checkbox tells Quilltap this profile's model can read images. Models differ even within one provider, so you set it per profile.

Tick it for vision models such as recent GPT, Claude, Gemini and Grok models, for an OpenRouter profile pointed at a vision-capable model, and for a local vision model on llama.cpp. Leave it unticked for text-only models or if you are unsure.

When it is unticked, images you attach are sent to your **Image Description Profile** (set in Chat Settings), which writes a text description that the conversation uses instead. When it is ticked, images go to the model itself. Several places check this box, including the Salon's attachment handling, the wardrobe image analyzer, and the **Describe from image** step in Aurora's character wizard.

### Most images per request

When the box is ticked, **Most images per request** appears, set to **4** by default (the limit is 1 to 50). Some models refuse a request that has too many pictures, and the whole turn fails. A turn can collect more pictures than you might expect: your attachments, anything you sent while the character was away, and each portrait or backdrop the Lantern has painted since the character last spoke.

When there are more than the limit, Quilltap sends the highest priority ones and describes the rest in words. Priority is: what you attached this turn, then what you sent while the character was away, then Lantern images, newest first within each group. A Lantern image is described for free, from the prompt that made it. A picture that cannot be described cheaply, such as a portrait from a character's vault (the document store Quilltap keeps for that character) with no prompt on file, is left out with the note "[image omitted: over the request budget]".

There is also a total size limit per request, about 3 MB of images (4 MB once encoded), because some gateways reject a large request outright. The same priority order decides which pictures travel. If a turn falls back to another profile, that profile's limits apply.

Raise the number for a model that handles many images and lower it for a model that handles only one.

### Pictures are shrunk for the trip

Images sent to a model are made smaller first. Quilltap scales the copy it sends so its longest side is about 1,024 pixels and compresses it to roughly 500 KB or less. Models shrink images on arrival anyway, so little visible detail is lost, and it avoids "request too large" failures from providers such as NanoGPT. Your stored originals, exports and backups are never changed.

### When the model can see but the connector cannot send

Two things must both be true for a picture to reach a model: the model can see, and Quilltap's connector for that provider can send images. Quilltap checks both and uses whichever answer is more cautious.

- Model sees and connector sends: the image goes to the model. This covers OpenAI, Anthropic, Google, Grok, OpenRouter, Z.AI and NanoGPT.
- Model sees but connector cannot send: Quilltap uses the description fallback, as if the box were unticked. This covers DeepSeek, OpenAI Compatible and Ollama.
- Model cannot see: description fallback.

A profile whose connector cannot send images is also not offered as an **Image Description Profile**.

## Fallback: naming an understudy

Providers fail sometimes: a key is rejected, a rate limit applies, a service is down. Each profile can name a fallback so a reply still arrives. In the form, the **Fallback** section sits below **Capability**.

- **Understudy** is any of your other API profiles. Courier profiles are not offered. The default is "(None — the call simply fails)".
- **Draft a stand-in from the company when both named players are indisposed** lets Quilltap make one more attempt with another of your profiles, preferring a different provider. It is off by default, because it spends money at a provider you did not choose for that call. Quilltap picks the stand-in by these rules:

  1. A profile marked **Cheap** never stands in for a profile that is not marked Cheap.
  2. When both profiles have a **Capability**, the stand-in must be at least as capable. A Light model does not stand in for a Flagship, however large its context window is.
  3. When either profile has no Capability, Quilltap compares **Model Class** instead: the stand-in's class must be the same or larger. A profile with no class qualifies only for another profile with no class.
  4. Among the profiles that qualify, Quilltap takes one from a different provider first, then the most capable, then the first in your own order.

  Set **Capability** on your profiles so this choice is well informed.

If the understudy has no API key, the form shows a warning, and the understudy is skipped until a key is added.

## How fallback works

When a call fails for an availability reason, Quilltap tries, in order:

1. The profile itself.
2. Its understudy.
3. One drafted stand-in, if allowed.

That is at most three attempts. If all fail, the Salon says who was asked and how each declined.

Chains do not continue: the understudy's own understudy is not used, so two profiles can name each other with no loop. A fallback applies to one call only. Your next message tries the profile you chose again.

Where an understudy replied, the message's label in the transcript shows a short list under the avatar of every profile asked, in order. Failed ones are struck through, and the one that answered is at the bottom. Hover a line for the profile, how it was chosen and what happened. A reply with no list had no trouble.

Some details:

- An understudy that cannot see is skipped for a turn that carries an image.
- Tools are re-formatted for the understudy's provider, so tool-using chats can fail over between providers.
- An understudy that would need a different tool arrangement than the one built into this turn's prompt (native versus prompt-taught) is skipped, and the list marks it.
- If the Concierge flagged the content or already rerouted it to an uncensored profile, an automatically drafted stand-in must be marked **Uncensored-compatible**. An understudy you name yourself is always honored.
- Background work (titles, memory extraction, summaries) uses the same chain when it runs through a connection profile. Background failures are quiet; only chats show errors. See [Chat Settings: AI Services](chat-settings-ai-services.md) for the **Allow a Similar-Tier Stand-In** option that covers background jobs which do not use a profile.

### What triggers a fallback

A fallback fires for problems another provider could fix: an API key that is missing, deleted, switched off or rejected, a rate limit, an account that has reached its spending limit or run out of credit, a network failure, a model that no longer exists, a server error, an empty reply, a moderation refusal (except in a **Locked** chat, where a refusal stands; see [The Concierge](the-concierge.md)), and a provider that goes silent. For that last case, Quilltap waits up to four minutes for the first word of a streamed reply and up to two minutes between words after that. Past that, it gives up on the profile and moves on. There is no limit on the total length of an answer, and a thinking model's reasoning counts as words.

Sometimes a provider starts a reply and then sends part of it garbled, for example a tool call it reports as "malformed." Quilltap treats that as a one-off glitch: the chat shows "The reply arrived garbled — retrying..." and asks the same profile once more. Only if that try also fails, or brings no words and no tool call that can run, does it move on to the understudy. Without an understudy, the error is shown after the second try.

It does not fire for a prompt that is too long for the model (it has its own recovery, and another provider would refuse the same prompt) or for a model that does not support tools (Quilltap retries the same profile without tools instead).

For DeepSeek, NanoGPT, Z.AI (GLM), OpenAI-Compatible and other providers built on the same OpenAI-style connection, Quilltap reads the kind of failure from the error the provider sends back, not only from its wording. A rejected key or a key without access (HTTP 401 or 403), a model the provider does not have (404), a rate limit (429) and a connection that fails or times out all fire a fallback.

## The Courier transport

A profile with **Transport** set to **The Courier (manual / clipboard)** makes no API calls. Quilltap prepares each request as Markdown for you to copy to an outside chat program (a desktop app or web page) and paste the reply back. You need no API key. The form shows:

- **Which LLM will you carry to? (informational)**, a free-text note that appears on the placeholder message so you remember where to paste. Quilltap does not call or check it.
- **Mark as cheap LLM** and, at the end of the form, **Set as default connection profile** checkboxes.
- **Delta mode after first turn**. After the character's first paste-back in a chat, only what is new since the last reply is rendered. The outside LLM remembers the rest. A full-context version stays available on the message if the outside conversation loses track.

Courier profiles have no tools, web search or image uploads. They cannot be used as an understudy. Memories, character details, scene state and wardrobe are still included in the prompt. See [The Courier](the-courier.md) for the full workflow.

## The providers at a glance

Click **Fetch Models** on any profile to see the models your account can use right now. Providers retire and add models often, so the list is the safest guide.

- **Anthropic** (Claude): needs an API key. Accepts images, PDFs and plain text files directly.
- **OpenAI** (GPT and the o-series): needs a key. Accepts images only. The model list includes every GPT from version 4 onward and every o-series model, so new generations appear without a Quilltap update.
- **Google Gemini**: needs a key. Accepts images only. **Fetch Models** lists the models that can chat. It has no extra options, only the shared fields above.
- **Grok (xAI)**: needs a key. Accepts images only.
- **DeepSeek**: needs a key. Does not accept attachments at all, so images are described in words.
- **Z.AI (GLM)**: needs a key. Accepts images on its vision models.
- **NanoGPT** and **OpenRouter**: gateways that reach many models from different companies with one key.
- **Ollama**: runs models on your own computer. No key.
- **llama.cpp**: runs models on your own computer through `llama-server`. A key is optional. Accepts images when the model is loaded with a vision projector.
- **OpenAI Compatible**: any server that follows the OpenAI format, such as vLLM, LM Studio, Together, Fireworks or Groq. A key is optional.

Under **Provider**, the form's "Non-image attachments" line tells you how the chosen provider handles documents. Where a provider does not take a file directly, Quilltap puts the text of a text file into the message.

## Provider options: Anthropic

Anthropic's current models take no Temperature or Top P, so only **Max Tokens** is yours to set. Anthropic profiles show these extra options:

- **Enable Prompt Caching** lets Anthropic discount the unchanging parts of the prompt when they repeat on later calls. It is off by default. It is worth turning on for long chats where the system prompt and tools repeat each turn.
- **Cache Strategy** (shown when caching is on) is **System message only** or **System + tools + conversation (recommended)**. The second also caches earlier conversation, so savings grow each turn. Quilltap leaves the newest message out, because it carries details that change every turn. The same settings apply to the Brahma Console, `@Brahma` and the Scenario Builder.
- **Cache Duration** (shown when caching is on) is **5 minutes (1.25x write cost)** by default or **1 hour (2x write cost)**. The clock runs between calls. If you often take more than five minutes to write a reply, choose the hour so the cache is not cold on every turn.
- **Enable Extended Thinking** lets the model reason before answering. The reasoning is shown in the chat for display only. It is not sent back to the model on later turns. The one exception is inside a single reply that uses tools: Anthropic needs the reply's own thinking handed back with the tool results so the model can finish, and Quilltap sends it back unchanged for that reply only (see [Thinking display](thinking-display.md)).
- **Thinking Budget (tokens)** (shown when thinking is on) caps the tokens spent thinking. The minimum is 1024 and the default 4096. Quilltap raises Max Tokens above the budget if needed. Only models that accept a fixed budget use it. Newer Claude models decide for themselves how long to think, and Quilltap asks them for a summary of the reasoning to display.

## Provider options: OpenAI and Grok

OpenAI profiles have these options:

- **Verbosity** (GPT-5 and newer) sets how brief or detailed answers are: **Low**, **Medium** or **High**. **(model default)** omits the setting. Older models ignore it.
- **Reasoning Effort** (o-series and GPT-5 and later) sets how much hidden thinking happens before the reply: **Minimal**, **Low**, **Medium** or **High**. Other models ignore it. Background tasks always use Low, so a profile set to High does not spend its whole budget on chores.
- **Show Reasoning Summary** asks for a summary of the model's thinking to show in chat, for display only. OpenAI does not always return one, so nothing may appear.

OpenAI caches repeated prompt text on its own, with no switch to set. Quilltap places the cache markers itself, after the standing instructions and after each earlier line of the conversation, but never on your newest message while it still carries changing details.

Grok profiles have **Show Reasoning Summary** for reasoning Grok models.

## Provider options: DeepSeek and Z.AI

**DeepSeek:**

- **Thinking Mode** is **(model default)**, **Enabled** or **Disabled**. DeepSeek's V4 models reason by default, so **(model default)** means thinking is on. While it is on, DeepSeek ignores temperature, top P and the repetition penalties, so Quilltap leaves them out of the request.
- **Reasoning Effort** is **High** or **Max**, and only matters when thinking is on. Lower OpenAI-style values count as High.

**Z.AI (GLM models):**

- **Thinking Mode**: GLM models reason by default, and the reasoning appears in the Salon's thinking section (display only, never sent back). Choose **Disabled** for plain replies with no thinking section. **(model default)** follows Z.AI, which currently means enabled.
- **Reasoning Effort** (glm-5.2 and newer) is **(model default)**, **Minimal**, **High** or **Max**, and sets how hard the model thinks while thinking is on. Z.AI's own scale is coarse, so low and medium count as High and xhigh counts as Max. Unless you disable thinking or pick a level, Quilltap sends High for these models, to avoid runaway thinking costs. Effort is not a hard cap: thinking tokens still count against Max Tokens.
- **glm-5.3-flash always thinks.** Z.AI refuses requests that turn its thinking off, so for this model Quilltap ignores **Disabled** and sends **Minimal** as Low. A profile set either way still works, but the replies include thinking, and the thinking tokens count against Max Tokens.

## Provider options: NanoGPT and OpenRouter

Both are gateways: one account and key that reach many models from different companies.

**NanoGPT:**

- **Fetch Models** loads the gateway's current model list. Models whose ID ends in `:thinking` reason without being asked, and their reasoning shows in the thinking section.
- **Reasoning Effort** asks routed models to reason, from **Minimal** to **Max**. **None** asks the model to answer directly. **(model default)** leaves it to the model. Not every model shows its reasoning, and reasoning tokens bill as output, so a high effort on a wordy model costs more.
- **Enable Prompt Caching** matters for Claude models routed through NanoGPT. Others cache by themselves. Cached requests are billed pay-as-you-go even if a subscription would otherwise cover the model.
- **Cache Duration** (shown when caching is on): 5 minutes (1.25x write cost, default) or 1 hour (2x).
- **Sampling** holds six optional settings: **Repetition Penalty**, **Frequency Penalty**, **Presence Penalty**, **Top K**, **Min P** and **Seed**. Leave a box empty to use the model's own value. They mostly matter for open-weight models; many commercial models ignore them. A Repetition Penalty a little above 1 (1.05 to 1.15) helps a model that keeps repeating itself. A Seed asks for repeatable output but does not guarantee it.
- **Web Search** applies when **Use provider native web search** is ticked. NanoGPT then searches the web before the model answers and charges for each search on top of the tokens. **Search Engine** chooses who does the searching: **(NanoGPT default)**, **Native** (the model's own search, which fails on a model that has none), Linkup, Tavily, Brave, Exa, Kagi or Perplexity. **Search Depth** is **Standard** or **Deep**. Deep costs more (about ten times as much on Linkup) and only Linkup, Tavily and Brave offer it.

**OpenRouter:**

- **Enable Zero Data Retention (ZDR)** routes only through providers that promise not to store or log prompts. Worth ticking for sensitive writing.
- **Use Custom Model ID** turns **Model** into a free-text box for a model that is not in the fetched list.
- **Fallback Models (max 2)** names up to two models OpenRouter tries if the main one fails. It is available after **Fetch Models** has loaded the list.
- **Enable Prompt Caching** and **Cache Duration** work as for NanoGPT, for Claude models. Quilltap marks cache points after the standing instructions, after the conversation so far and after each tool result, never on your newest message.
- OpenRouter serves one model from several companies, and a cache at one is no use at another. Quilltap sends a per-character ticket so each character keeps going to the same one. If you set a provider order on the profile, OpenRouter follows your order and ignores the ticket.

## Provider options: Ollama

Ollama runs models on your own computer: no API costs, and your text stays on your machine. Set **Base URL** to your server, typically `http://localhost:11434`. Ollama profiles show these options:

- **Enable Thinking** lets reasoning models (Qwen3, DeepSeek-R1 and similar) think before answering. The thinking appears in the thinking section. It is off by default, so the model answers directly, which is best when you need clean output such as JSON. Reasoning that a model leaks into its reply as `<think>` tags is moved to the thinking section either way.
- **Thinking Effort** (shown when thinking is on) is **Model default**, **Low**, **Medium**, **High** or **Maximum**. On a local machine this is the biggest lever on how long a turn takes. It needs a recent Ollama and a model that understands effort levels.
- **Announce the speaker in multi-character scenes**: untick it on any Ollama profile whose thinking you want to read in a group chat. Otherwise the pre-started reply closes the thinking door and none appears.
- **Keep Model Loaded** is **Server default**, **Unload immediately**, **5 minutes**, **30 minutes**, **1 hour** or **Keep loaded**. By default Ollama unloads a model after five minutes idle, and reloading a large one can take about half a minute. **Server default** sends no instruction, so your `OLLAMA_KEEP_ALIVE` setting applies.
- **Request Timeout (seconds)** is how long Quilltap waits for the first word before giving up. The default is 300 (five minutes). Loading a large model and reading a long prompt both happen before the first word. If turns fail with "operation was aborted" at exactly five minutes, raise this. Once the reply starts, it can run as long as it needs.
- **Sampling** fields: **Top K**, **Min P**, **Repeat Penalty**, **Presence Penalty**, **Frequency Penalty** and **Seed**. Fill in only what the model's publisher recommends (Qwen3, for example, asks for a Top K of 20 and a Min P of 0). A blank field is not sent.

Also on an Ollama profile:

- **Max Context (tokens)** is sent to the server as the context window to load, and Quilltap plans every request around the same figure. If you leave it blank, Quilltap asks the server which window the model uses and plans around that. It takes the `num_ctx` in the model's Modelfile if there is one, and otherwise the server's own default window (for example from `OLLAMA_CONTEXT_LENGTH`). To find the default, Quilltap loads the model once with no settings of its own, which can take a minute on the first request. It does this even if the model is already loaded, because a model another program loaded may be using that program's window rather than the default. Quilltap checks again every two minutes. If you restart the server with a different default, Quilltap reads the new one the next time it finds the model unloaded, so you do not need to restart Quilltap. The figure is never less than 8,192 tokens and never more than the model's maximum. If the server cannot be asked, Quilltap plans around 8,192 but does not refuse a request for being larger than that, because the server may hold more. It does not ask for a model's full window unless you say so, because a large window needs a lot of memory. The line under **Max Context** on a saved profile shows the figure in use. Choose a figure your computer's memory can handle. Changing it makes the server reload the model on the next call, a pause of about half a minute. Quilltap uses the same figure to decide how much conversation to include, so an unrecognized model tag is no longer limited to 8,192 tokens.
- Everything added to a turn beyond the conversation itself (memories, store knowledge, character details, mail, items carried) is counted against the context window before the conversation is added. A character with a lot to carry will remember slightly fewer lines of the chat rather than overflow the model's limit. A request that cannot fit at all is not sent; see **Max Context (tokens)** under "The profile checkboxes" above.
- Some chat templates (Qwen, and several Llama- and Gemma-based ones) accept only one system message. Quilltap merges its system blocks into one for Ollama, llama.cpp and OpenAI Compatible endpoints, in order and complete.

## Provider options: llama.cpp

llama.cpp is a free program that runs AI models on your own computer. Its server is called `llama-server`. Like Ollama, it has no API costs and your text stays on your machine. Use this provider if you already start `llama-server` yourself, for example with `llama-server -m model.gguf`.

Set **Base URL** to your server. A `llama-server` started without `--port` listens at `http://localhost:9931`; older versions and the Docker images use port 8080. You can enter the address with or without `/v1` on the end. Click **Connect** to check it. If the server is still loading its model, the check says so, and you can try again in a moment.

The **API Key** is optional. Leave it on "None — the endpoint needs no key" unless you started the server with `--api-key`. If you did, store the key first with **+ Add**, then **API key** on the llama.cpp card, then select it in the profile.

Click **Fetch Models** to list what the server offers. A server started with one model lists that model. A server started with no model (llama.cpp calls this router mode) lists every model it can load, and loads the one a profile names when the profile is first used. For such a server, **Manage Models** downloads, loads, unloads and deletes models; see "Download and manage models on a llama.cpp server" below.

llama.cpp profiles show these options:

- **Enable Thinking** lets reasoning models (Qwen3, DeepSeek-R1, gpt-oss and similar) think before answering. The thinking appears in the thinking section. It is off by default, so the model answers directly. That is quicker, and it is safer for short background work, because thinking is spent out of the same token limit as the answer.
- **Reasoning Effort** (shown when thinking is on) is **Model default**, **Minimal**, **Low**, **Medium**, **High**, **Extra high** or **Maximum**. Only models whose chat template understands effort levels act on it. Other models ignore it.
- **Thinking Budget (tokens)** (shown when thinking is on) is the most tokens the model may spend thinking before the server makes it answer. It works on any thinking model. Leave it blank for no limit.
- **Announce the speaker in multi-character scenes**: untick it on any llama.cpp profile whose thinking you want to read in a group chat. Otherwise the pre-started reply closes the thinking door and none appears.
- **Request Timeout (seconds)** is how long Quilltap waits for the server to take up a request. The default is 300 (five minutes). The wait covers a request queued behind another one and, in router mode, loading the model. Reading a long prompt does not count against it, and a reply that has started can run as long as it needs.
- **Sampling** fields: **Top K**, **Min P**, **Repeat Penalty**, **Presence Penalty**, **Frequency Penalty** and **Seed**. Fill in only what the model's publisher recommends. A blank field is not sent, and the server's own setting applies.
- **Advanced Sampling** fields: **DRY Multiplier**, **XTC Probability**, **XTC Threshold**, **Typical P**, **Top N Sigma** and **Mirostat**. These are llama.cpp's extra ways of choosing words. **DRY Multiplier** is the one most often useful in long roleplay: it discourages a model from repeating whole phrases. Try 0.8 if a character gets stuck in a loop.

Also on a llama.cpp profile:

- **Max Context (tokens)** must not be larger than the context size the server was started with (`--ctx-size`, or `-c`). Unlike Ollama, llama.cpp fixes this when the server starts, and Quilltap cannot change it. **Auto-Configure** reads the real figure from the server and fills it in. If Max Context is too large, a long chat fails with a message that the prompt exceeds the context size. Lower Max Context, or restart `llama-server` with a larger `--ctx-size`. If you leave Max Context blank, Quilltap asks the server for its context size and plans every request around that. While you keep chatting, it checks again about every two minutes, so you do not need to restart Quilltap after restarting the server with a different `--ctx-size`. The same is true if you restart it with a different model: a server that runs one model answers with that model whatever name the profile gives, so Quilltap plans around the new model's context size. Until the server gives a figure, Quilltap plans around 8,192 tokens, so a long conversation may be shortened, but it does not refuse a request for being larger than that. This happens when the server cannot be reached, when a server in router mode has not loaded the model yet, or when it no longer lists the model. The line under **Max Context** on a saved profile shows the figure in use.
- To send images, load the model with its vision projector (`--mmproj`, or a `-hf` model that includes one) and tick **Supports image attachments (vision input)**. **Auto-Configure** ticks it for you when the server reports a projector.
- The server keeps the part of a prompt it has already read, so a follow-up turn starts faster than the first one. Quilltap does not count that reused part toward token budgets.
- Local models cost nothing per message, so Quilltap shows their cost as zero.
- llama.cpp can also compute embeddings, from a second server started with `--embeddings`. See [Embedding Profiles](embedding-profiles.md).

## Download and manage models on a llama.cpp server

If you start `llama-server` with no model (no `-m`), it runs in what llama.cpp calls router mode. In that mode the server keeps its own collection of models, loads one into memory when a profile asks for it, and can download new ones. Quilltap can manage that collection for you.

1. Start the server with no model, for example `llama-server --port 9931`.
2. Open or create a llama.cpp connection profile and set **Base URL** to the server.
3. Click **Manage Models**. A window opens that lists the models the server has.

To download a model, type its Hugging Face name under **Send for a model** and click **Fetch It**. Hugging Face is a website where model makers publish models. The name has the form `user/model`, for example `ggml-org/gemma-3-4b-it-GGUF`. Add `:` and a size label to choose a particular size, as in `ggml-org/gemma-3-4b-it-GGUF:Q4_K_M`. The server does the downloading, so it continues if you close the window. Models are large, often several gigabytes, and a download can take a long time. A progress bar shows how far it has got.

Each model shows what it is doing:

- **Arriving**: downloading. **Pause** stops the download and keeps what has arrived.
- **Paused**: a download that was stopped. **Resume** continues it.
- **On the shelf**: downloaded but not in memory. **Load** puts it in memory now.
- **Warming up**: being loaded into memory.
- **In memory**: ready to answer. **Unload** frees the memory it uses.

**Use in Profile** puts a model's name into the profile's **Model** field. **Delete** removes a model's files from the server after you confirm with **Remove model**. To use it again you must download it again.

You do not have to load a model by hand. By default the server loads a model the first time a profile uses it, and that first reply waits while the model loads. The line at the bottom of the window says how many models the server keeps in memory at once (four by default, set with `--models-max` when you start the server).

If the window says the server was started with one model, the server is not in router mode and has nothing to manage. Restart it without `-m`.

Quilltap has no list of models to browse. Find a model on huggingface.co (look for ones in GGUF format) and copy its name.

A router lets anyone who can reach it download and load models. Keep it on your own computer, or start it with `--api-key` and store that key on the llama.cpp card.

## Provider options: OpenAI Compatible

Use this provider for vLLM, LM Studio, Together, Fireworks, Groq, DeepInfra, a company gateway, or any server that follows the OpenAI API format. For llama.cpp's `llama-server`, use the **llama.cpp** provider instead: it shows the model's thinking, sends images and reads the server's real context size, none of which this provider does.

- Set **Base URL** to the server's OpenAI-compatible address, for example `http://localhost:1234/v1` for LM Studio.
- The **API Key** is optional. A local server needs none, so leave it on "None — the endpoint needs no key". A hosted service needs a key. Create it first with **+ Add**, then **API key** on the OpenAI Compatible card (or **Add an API key** on the **Add a provider** card if it has none yet), then select it in the profile.
- **Endpoint Options** are sent only when you fill them in. They are **Reasoning Effort** (from **None** to **Extra high**), **Top K**, **Min P**, **Repeat Penalty**, **Presence Penalty**, **Frequency Penalty**, **Seed**, and **Reuse Cached Prompt**, which is for servers that do not reuse already-processed prompt text on their own (`llama-server` does, so most people leave it alone). An endpoint that does not know a setting usually ignores it.
- **Allow tool use** starts unticked. Tick it if your server supports native tool calling. If the endpoint turns out not to, the error is shown.

## If something goes wrong

### Connect says the API key is invalid

Open the provider's card, find the key and click **Test**. Check with the provider that the key is still active, or delete it and add a fresh one from the provider's website.

### The model is not found

The provider may have retired the model. Click **Fetch Models** and choose one from the current list, then click **Update Profile**.

### Fetch Models finds 0 models

The provider could not be reached, refused the key, or has no chat models to offer. Click **Connect** to check the key and address, then click **Fetch Models** again. You can still type the model name yourself.

### The Provider field shows an error and a Retry button

Quilltap could not load the list of installed providers, so the form has nothing to offer in the **Provider** list. This can happen while Quilltap is still starting up or if the server stopped answering for a moment. Click **Retry**. If the error comes back, reload the page, and check that Quilltap is still running.

### Save is refused or the name is rejected

Check for a duplicate profile name. For hosted providers, check that an API key is chosen under the correct provider.

### Replies are slow

The model may be slow, the provider may be busy, or your network may be slow. Try a faster model or another provider. For a local Ollama model, check **Request Timeout (seconds)**, **Thinking Effort** and **Keep Model Loaded**. For a llama.cpp model, check **Reasoning Effort** and **Thinking Budget (tokens)**.

### A notice says a reply may be missing its ending

A provider normally says why a reply stopped: the model was done, or it reached its output limit. The notice appears when a reply from OpenRouter or a llama.cpp server ended and the provider gave no reason. This usually means the connection closed partway, for example at a proxy between you and the server. The reply is saved as it arrived.

The notice appears in the Salon (Quilltap's chat screen), in the Brahma Console, in a conversation with Calliope (the theme editor's assistant), in a help chat, and when a Carina answer is posted. If a character's reply in the Salon breaks off, regenerate it (see [Message Actions](chat-message-actions.md)). Anywhere else, ask your question again. An autonomous room (a chat where characters talk among themselves) shows no notice when a character's turn ends this way.

The notice also appears when a draft ends this way in the [Scenario Builder](scenario-builder.md), in **New Entry from Lore…** in the [Atlas](atlas.md), or in **Import from instructions** in the [Wardrobe](wardrobe.md). The draft is kept as it arrived. If it breaks off, use **Revise**, or run it again from the start: click **Start over** in the Atlas or the Wardrobe, or close the Scenario Builder and open it again. If it was a revision, click **Show the previous draft** to go back to the draft you had before.

If the notice keeps coming back, try another model, or check the server or the proxy in front of it.

The AI Wizard, Summon from Lore and the Character Optimizer do not use such an answer. They report that the provider closed the connection before the model finished, and you can run that part again. A [custom tool](custom-tools.md) that uses `research` does not use one either: it gives its `errorMessage` instead.

### A reply stops partway and ends with "stream ended abruptly"

The provider reported an error after it had started the reply. Quilltap keeps the text that had arrived, without the tool calls that were written in it, and adds the provider's reason in brackets at the end, for example `{{OOC: stream ended abruptly (OpenRouter API error: 502 - Provider returned error)}}`. OOC means "out of character": the line is a note and not part of the story. No fallback is tried, because you have already seen part of the reply. Regenerate the reply to try again (see [Message Actions](chat-message-actions.md)).

One thing can still be left in the text. If the character uses native tool calling and wrote an unfinished block in double square brackets, such as `[[whisper to="Ada"]]`, Quilltap keeps it, because it may be a link. The same is true of a reply that reached its output limit.

With OpenRouter this usually means that the company serving the model failed. If it keeps happening, try another model.

### A character's reply fails, or comes back as garbage, with a Claude or gateway model

Untick **Announce the speaker in multi-character scenes ([Name] prefill)** on that profile. Garbage looks like `<｜begin▁of▁sentence｜>` followed by unrelated text.

### A character's reply says it cannot see my picture

Check that **Supports image attachments (vision input)** is ticked and the model is a vision model. If the provider is DeepSeek, OpenAI Compatible or Ollama, Quilltap describes the picture in words instead, which is expected. On llama.cpp, an error that says image input is not supported means the server was started without a vision projector.

### A character is not using tools

Check that **Allow tool use** is ticked, that the profile does not show **No Tools**, and that the chat's tool settings allow the tool. For a local model, try **Simple JSON** in **Tool format**.

### A tool call failed because it was cut off

The model reached its output limit, the connection closed, or the provider's content filter ended the reply while the model was still writing the call. Quilltap does not run half a call, or any other call in the same reply. It tells the model what happened and lets it try again. If the output limit keeps being reached, raise **Max Tokens** or empty the box to use the provider's own limit.

After a content filter, the model gets only one more try. If the filter stops that one too, Quilltap does not ask it again. In a chat, if the character has written nothing by then and no tool has run for that reply, Quilltap treats it like any other refusal (see [The Concierge](the-concierge.md)). If a tool did run, no other profile is asked, and the reply may end without any words.

There is one exception. DeepSeek, NanoGPT, Z.AI and OpenAI-compatible servers may leave out why a reply ended. If the connection closes after a call that is complete, and the server gave no reason, Quilltap cannot tell that the reply was cut off, and the complete call runs.

### A tool call was rejected because its arguments were not valid JSON

The model finished its reply but made a mistake in the way it wrote the call. Quilltap does not run that call. It tells the model, which can make the call again. Other calls in the same reply still run.

Sometimes not even the name of the tool can be read. The failed call is then listed as `unreadable_call`. This can happen with **Simple JSON**, with a call that a model writes in markup of its own instead of the format it was given, and with Gemini, which reports a garbled call without sending it. If it keeps happening, try another **Tool format** (see the choices under **Allow tool use**) or another model.

### A profile I deleted is still in a chat

Chats and characters that used a deleted profile need another one chosen.

### Common limits

A profile cannot be used if its API key is deleted or switched off, your account is out of credit, the provider is rate limiting you, or the provider has retired the model. Quilltap needs an internet connection to reach hosted providers.

## In-Chat Settings Access

Characters with help tools enabled can read your configured connection profiles during a conversation using the `help_settings` tool with `category: "connections"`. This returns each profile's name, provider, model, and configuration, but never your API keys or credentials. Ask a help-tools-enabled character something like "What connection profiles do I have?" and it will produce the list.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=connection-profiles")`

## Related Pages

- [API Keys](api-keys-settings.md) — store the keys that profiles use
- [Setup Wizard](setup-wizard.md) — set up a key, model and profile in one guided pass
- [Chat Settings](chat-settings.md) — general chat defaults
- [Chat Settings: AI Services](chat-settings-ai-services.md) — which profile runs background work and image descriptions
- [The Courier](the-courier.md) — carrying requests to an outside LLM by hand
- [The Concierge](the-concierge.md) — what happens when a model refuses
