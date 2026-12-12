---
url: /profile
---

# Your Profile

> **[Open this page in Quilltap](/profile)**

The Profile page holds your personal details: the name and email stored for you, your profile picture, some read-only facts about your account, and the location of Quilltap's data folder on disk. Quilltap is built for one person per installation, so there is no login, no password and no sign-up. The profile describes you, the person using this instance.

## How to open it

Open **Profile** (your profile picture at the bottom of the navigation rail) and choose **Profile**. The page also opens at `/profile`.

## What is on the page

The page has three cards, from top to bottom.

### Profile Settings (you can edit this)

- **Display Name**: the name stored for you.
- **Email Address**: the email address stored for you.
- **Avatar**: your profile picture. Click the pencil button on it, or **Change avatar**, to pick one.
- **Save Changes**: saves the name and email. The avatar is saved as soon as you choose it.

See [Profile Settings](profile-settings.md) for the details.

### Account Information (read-only)

- **User ID**, with a copy button
- **Username**
- **Account Created**
- **Last Updated**

See [Account Information](account-information.md).

### Data Directory

This card shows where Quilltap keeps your data, files and logs on disk:

- **Location**: the full folder path, with a copy button.
- **Configuration**: how that path was chosen, such as an environment variable or the default for your operating system.
- **Platform**: macOS, Windows, Linux or Docker.
- **Open in File Browser**: opens the folder in Finder, File Explorer or your file manager. This button is not available in Docker, because the folder is on the host machine, not inside the container. In that case the card explains how to find it from the host, using the folder you mounted when you started the container.

If the card cannot load, it says "Unable to load data directory information".

To learn what is inside the folder and how to move or back it up, see [Data Directory](data-directory.md).

## Why bother filling it in?

Quilltap uses your display name as a fallback name for you in a few places. For example, the Home page greets you by it, and a chat exported as Markdown uses it for your messages when no other name applies. Characters you play in a chat (some apps call these personas) have their own names, so changing your display name does not rename them.

## If something goes wrong

**The page shows an error such as "Failed to load profile".** Click **Return to Home** and try again. If it keeps happening, check the log files in the data directory (see [Data Directory](data-directory.md)).

**Open in File Browser does nothing, or is missing.** It is missing in Docker. On other systems, the folder opens on the machine where Quilltap runs, which may not be the computer in front of you if you reach Quilltap over a network.

**I want to change my username.** You cannot. See [Account Information](account-information.md).

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/profile")`

## Related Pages

- [Profile Settings](profile-settings.md) — edit your name, email and avatar
- [Choosing a Profile Avatar](profile-avatar.md) — pick, upload or generate a picture
- [Account Information](account-information.md) — the read-only account details
- [Data Directory](data-directory.md) — where your data lives on disk
