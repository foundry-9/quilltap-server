---
url: /settings?group=data-maintenance
---

# Reading Chats, Characters and Settings from the Command Line

> **[Open this page in Quilltap](/settings?group=data-maintenance)**

The `quilltap` command-line tool can read what an instance (one Quilltap workspace folder) holds without opening the app: your chats and their messages, your characters, the instance's settings, its queue of background jobs, and its connection profiles. Use these commands to find the chat where something was said, to copy a conversation into a file, to see why a background job failed, or to give a script or an AI agent a way to look things up.

All of them only read. They open the instance's databases read-only, so they work whether the Quilltap server is running or not, and they never change anything. The one exception is `chats export --out`, which writes a file of your choosing.

Name the instance with `--instance <name>` or `--data-dir <path>`, as with every `quilltap` command. Add `--json` to get the result as JSON. [Using the Command Line in Scripts](cli-scripting.md) explains the JSON envelope, the exit statuses and how long lists are cut into pages.

## Listing chats

```text
quilltap chats ls [words from the title] [--character <name>] [--project <name>] [--type <type>] [--since <time>]
```

`chats ls` lists chats with the most recent conversation first. Each row shows when the last message was posted, the chat's id, its type, how many messages it has, its title, its participants and its project.

| Flag | What it does |
| --- | --- |
| `--character <name>` | Only chats this character takes part in. A name, part of a name, an alias or an id. |
| `--project <name>` | Only chats in this project (Prospero, Quilltap's projects). |
| `--type <type>` | Only chats of one type: `salon` (an ordinary chat), `help`, `autonomous` (a private room where characters talk among themselves), `brahma` (the Console) or `calliope` (the theme assistant). |
| `--since <time>` | Only chats with a message at or after this time. |
| `--limit`, `--offset`, `--all` | Show more or fewer rows. The default is 50. |

A time is a date such as `2026-03-01`, a date and time such as `2026-03-01T14:30`, the words `today`, `yesterday` or `now`, or a span back from now such as `30m`, `12h`, `7d` or `2w`.

Names match in any letter case, including letters with accents: `émile` finds a character named Émile.

```bash
quilltap chats ls --character Lorian --since 7d --instance Sandbox
```

## Reading a chat

```text
quilltap chats show <chat> [--staff | --all-rows] [--all-swipes] [--limit N]
```

Name the chat by its id or by part of its title. If more than one chat matches, the command lists them and stops with exit status 4; use more of the title or the id.

`chats show` prints the chat's participants, the connection profile each character uses (the model settings it talks through), and its 20 most recent messages, oldest first. Each message shows when it was posted, who spoke, and what kind of message it is. In the table, long messages are cut at 120 characters; add `--full` to see them whole.

- `--limit N` shows N messages instead of 20. `--offset N` skips the N newest first, so `--limit 20 --offset 20` shows the 20 before those.
- `--limit 0` shows only the chat's participants and profiles.
- `--all` shows every message.

```bash
quilltap chats show "Sunday Coffee" --limit 50 --instance Sandbox
```

## Which messages are shown

A chat holds more than the conversation. The Staff (Quilltap's built-in helpers, such as the Host and the Librarian) post notes, models call tools whose results are stored, and Quilltap records bookkeeping events such as memory extraction and title updates.

By default, `chats show`, `chats grep` and `chats export` use only what the characters and you said. These are the same messages the Salon's search box covers. Two flags widen it:

- `--staff` adds the Staff's messages and announcements.
- `--all-rows` adds every row: Staff messages, tool results, system lines and bookkeeping events.

When you regenerate a reply, Quilltap keeps every version (each "swipe"). Like the Salon, these commands show only the newest version of each reply. Add `--all-swipes` to see every stored version.

Each message has a `kind`: `message` (said by a character or by you), `staff`, `tool` or `event`. The speaker is the character's name, the Staff member's or announcer's name, or `user` for a message of yours that has no character.

## Searching every chat

```text
quilltap chats grep <words> [--chat <chat>] [--character <name>] [--project <name>] [--since <time>] [--until <time>] [--staff | --all-rows] [--all-swipes] [--by-chat]
```

`chats grep` finds the messages that contain the words, newest first, and shows the chat, the speaker and a short snippet around the match.

It searches the way the Salon's search box does. Whole words match, and so does the start of a word: `walk` finds "walking" and "walked" but not "sidewalk". Accents and letter case do not matter: `cafe` finds "café". Several words must appear together, in that order.

Two kinds of search read the stored text directly instead of the search index: a search with `--staff` or `--all-rows` (the index holds only what was said), and a search with no word of two or more letters. These match any part of a word, take longer on a large instance, and add a `SCAN` warning that says how many messages were read.

- `--by-chat` shows one row per chat with its number of matches, which is the quickest way to find the chat where something was said.
- `--chat`, `--character` and `--project` search only those chats. `--since` and `--until` search only messages posted in that window.

```bash
quilltap chats grep "brass key" --by-chat --instance Sandbox
quilltap chats grep lantern --character Riya --since yesterday --instance Sandbox
```

## Exporting a chat

```text
quilltap chats export <chat> [--format md|txt|json] [--out <file>] [--staff | --all-rows] [--all-swipes]
```

`chats export` prints the whole chat, oldest message first, and never shortens a message. The default format is Markdown, with one section per message headed by the speaker and the time. `--format txt` prints one line per message, and `--format json` prints the same data `chats show --json` gives, for every message.

`--out <file>` writes the export to that file instead, replacing a file that is already there. Because it writes a file, `--read-only` refuses it.

```bash
quilltap chats export "Sunday Coffee" --format txt --out coffee.txt --instance Sandbox
```

`--format md` is a plain dump: every message the level flags above include, each under its speaker and the time it was saved. It is not the same file as the **Export Markdown** button in the Salon (Quilltap's chat screen), and the two will differ for the same chat. The Salon's export is meant for reading. It picks which Staff lines to keep, shows only the reply variant (swipe) the Salon displays, and stamps each message with the chat's story time when the chat keeps one. Use the Salon's button for a transcript to read or share, and `chats export` for a complete record or for scripts.

## Characters

```text
quilltap characters ls [words] [--archived]
quilltap characters show <name> [--vault]
```

`characters ls` lists characters by name with their aliases, who controls each one (a model, `llm`, or you, `user`), and whether it is archived. Archived characters are left out unless you add `--archived`. The words match part of a name or an alias.

`characters show` prints one character: its aliases, pronouns, who controls it, its default connection profile, its vault (the document store that holds the character's files), how many chats it takes part in and when it last spoke, and how many memories it holds.

`--vault` prints only the name of the character's vault, so you can pass it to the `stores` commands:

```bash
quilltap characters show Lorian --vault --instance Sandbox
quilltap stores ls "Lorian Character Vault" --instance Sandbox
```

A character with no vault stops with exit status 3. `quilltap characters status` checks whether each vault is complete.

## Settings

```text
quilltap settings get [key]
```

`settings get` lists the instance's settings as a key, a value and a source. The source is always `instance_settings`. Settings you have never changed are not listed, because Quilltap uses their defaults. Some settings are grouped under one key: `display` holds the avatar and scrolling switches, `composer` holds the composer switches, and `pascal` holds the dice and custom tool switches.

With a key, it prints only that setting's value, which suits scripts:

```bash
quilltap settings get dataRetention --instance Sandbox
```

To change a setting, use The Foundry (Quilltap's settings page). The command line cannot change settings yet.

## Background jobs

```text
quilltap jobs ls [--status <states>] [--type <type>] [--since <time>]
quilltap jobs show <id>
```

Quilltap does some work in the background: extracting memories, summarizing chats, drawing images, indexing documents. Each piece of work is a job in a queue. `jobs ls` lists jobs, newest first, with their type, state, number of attempts and last error.

Without `--status`, it lists every job that has not completed. A job's state is `PENDING` (waiting), `PROCESSING` (running), `COMPLETED`, `FAILED` (it will be tried again), `DEAD` (it failed too many times and will not be retried), `PAUSED` or `HELD` (waiting for its chat's next turn; only automatic avatar refreshes are held). Give several states separated by commas, or `all`.

```bash
quilltap jobs ls --status DEAD,FAILED --limit 1 --instance Sandbox
```

`jobs show` prints one job in full, including the details it was given. You can type just the first few characters of its id.

## Connection profiles

```text
quilltap profiles ls [--kind chat|image|embedding]
```

A connection profile is a saved choice of provider (the company or program that runs a model), model and settings. `profiles ls` lists the chat, image and embedding profiles with their provider, model, whether each is the default, and whether it has an API key (the password a provider gives you). The key itself is never read or shown.

## If something goes wrong

**"Multiple chats match" or "Multiple characters match" (exit status 4).** The name you gave is part of more than one name. The message lists the matches; use more of the name, or the id.

**"No chat matching" or "No character matching" (exit status 3).** Check the spelling, or list them with `chats ls` or `characters ls --archived`.

**A search finds less than you expected.** By default only what the characters and you said is searched, and words match whole or from their start. Add `--staff` or `--all-rows` to search everything as plain text.

**A search is slow.** `--staff`, `--all-rows` and searches for single letters read every message's text. Narrow them with `--chat`, `--character` or `--since`.

**It reads the wrong instance.** Name it with `--instance` or `--data-dir`. With `--json`, a `DEFAULT_INSTANCE` warning says when no instance was named.

**It asks for a passphrase.** The instance's databases are protected by a passphrase. Type it, pass `--passphrase-file <path>` (a file that holds it), or set `QUILLTAP_DB_PASSPHRASE`.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?group=data-maintenance")`

## Related Pages

- [Using the Command Line in Scripts](cli-scripting.md) — JSON output, exit statuses and pages of results
- [Reading Logs from the Command Line](cli-logs.md) — print the log files, by level and time
- [Memories from the Command Line](cli-memories.md) — read and search what characters remember
- [Document Stores from the Command Line](cli-docs.md) — read a character's vault and other stores
- [Search Bar](search.md) — how the Salon's search box matches words
