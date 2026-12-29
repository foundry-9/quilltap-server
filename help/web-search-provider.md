---
url: /settings?section=web-search
---

# Web Search Provider

> **[Open this page in Quilltap](/settings?section=web-search)**

The **Search Web** tool lets a character look things up on the internet during a chat. A tool is something a model can call to act or look things up. The search itself runs on a search provider plugin. Serper (Google results) and Brave Search are bundled. If you have API keys for more than one, this setting chooses which one the tool uses. You can choose for the whole instance, for each project, and for each chat.

## Where to find the setting

There are three places, from widest to narrowest. The narrowest choice that is set wins.

1. **Everywhere.** Open **Settings**, choose **Games & Tools**, and open the **Web Search Provider** card. The default is **Automatic (the first one with a key)**.
2. **A project.** On the project's page, open the **Model Behavior** card and find **Web Search Provider**. The default is **Inherit from global setting**.
3. **A chat.** In the Salon (Quilltap's chat screen), open the right-hand sidebar, open the **Visibility** section, and find **Web Search**. The default is **Inherit**. The **Inherit** choice names the provider the chat would get and where the choice comes from, for example **Inherit (Brave, from project Harbour Lights)**, **Inherit (Serper, from Settings)** or **Inherit (automatic, default)**. If that provider cannot run when a search happens, the next one is tried as usual.

A choice saves as soon as you pick it. It takes effect on the next search.

Each list shows only the providers that can run: the ones with an active API key, plus any that need no key. To add a key, open **Settings**, choose **Connections**, and open the **Providers** card. See [API Keys](api-keys-settings.md).

## Which provider a search uses

For each search, Quilltap builds a list and tries it in order:

1. The chat's choice.
2. The project's choice, if the chat is in a project.
3. The choice on the **Web Search Provider** card.
4. Every other provider that can run, in the order the plugins were loaded.

The first search that succeeds is the one the character sees. If a provider fails, Quilltap tries the next one on the list. A provider fails when its key is rejected, it runs out of credit, it does not answer within 30 seconds, or it returns an error. If every provider fails, the character gets an error message that names each provider tried and what went wrong.

A choice that cannot run is skipped. This happens when its API key was deleted or turned off, or when its plugin was turned off or uninstalled. The list then shows the choice as "passed over" so you can see why it is not being used.

When nothing is chosen anywhere, Quilltap uses the first provider that can run. That was the only behavior before this setting existed.

Each result reaches the character as a title, a web address and a short summary, with the page's publish date when the provider gives one. A full date appears in your computer's date format. A provider sometimes gives a relative date or other text instead, such as "2 days ago", and that appears as written. Serper and Brave both follow this rule.

Searches made outside a Salon chat, such as in the Brahma Console or the Scenario Builder, have no chat or project choice to read. They use the **Web Search Provider** card's choice, then the automatic order.

## Native web search is separate

Some connection profiles (a saved choice of provider, model and options) have **Use provider native web search** turned on. With it, the model searches through its own provider, such as OpenAI or Anthropic, and no search plugin is involved. This setting does not affect native search. It covers only the **Search Web** tool.

## If something goes wrong

**The list has only Automatic or Inherit.** No search provider has an active API key. Add a key on the **Providers** card. If the card says no search provider plugin is installed, check the **Plugins** card under **Data & Maintenance**.

**A search used a different provider than the one I chose.** The chosen provider was skipped or failed. Check that its key is still active and has credit. The Quilltap log names each provider that failed and why.

**A search takes 30 seconds and then fails.** The search provider accepted the request but did not answer. Quilltap stops waiting after 30 seconds, reports the search as failed and tries the next provider on the list. Check the provider's status page.

**The character says web search is not configured.** No provider can run. The **Search Web** tool is only offered when at least one provider has a key, and when the connection profile has **Allow web search tool** turned on. See [Connection Profiles](connection-profiles.md).

**A list says that the list of providers could not be loaded.** Quilltap could not read its settings, so it cannot tell which providers can run. Your saved choice has not changed. Reload the page to try again.

**The card says the saved value was damaged.** Until it is saved again, the setting counts as **Automatic**. Click **Save as shown**, or choose a provider.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=web-search")`

## Related Pages

- [API Keys](api-keys-settings.md) — keys for providers and search plugins
- [Plugins](plugins.md) — installing and turning on search plugins
- [Configuring Chat Tools](tools-settings.md) — turning the Search Web tool on and off
- [Project Settings](project-settings.md) — the project's Model Behavior card
- [Chats](chats.md) — the chat sidebar
