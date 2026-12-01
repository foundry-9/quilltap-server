---
url: /profile
---

# Account Information

> **[Open this page in Quilltap](/profile)**

The **Account Information** card on your Profile page shows four facts about your Quilltap account. All of them are read-only. You cannot edit them, because Quilltap sets them for you. Open the **Profile** menu and choose **Profile**, then look at the second card down.

Quilltap has one user per installation and no login, so this card is mostly useful for reference and for support questions.

## The four fields

### User ID

A long string of letters, numbers and dashes that identifies your account inside Quilltap. It is created when the account is set up and never changes. Click the copy button beside it to copy it to the clipboard. A check mark appears briefly to confirm.

You may need it when you report a problem or search the logs for something your account did. It is an internal identifier, not a password, so sharing it with a person helping you is safe.

### Username

The account's internal name. In a standard installation it is `localUser`. It is not used to sign you in, because there is no sign-in. It cannot be changed. If you want a different name to appear, change your **Display Name** in the **Profile Settings** card (see [Profile Settings](profile-settings.md)).

### Account Created

The date and time the account was created, shown in your own time zone and date format. This is when you first started this Quilltap instance, or when the data was set up. It never changes.

### Last Updated

The date and time your profile was last changed. Saving a new display name, email address or avatar updates it. If it is old, you have not edited your profile for a while. If it shows "Never", the account has no recorded update time.

## Common questions

**Can I change my username?**
No. Change your Display Name instead.

**Can I change the User ID or the creation date?**
No. They are set by Quilltap.

**Why is there no password or sign-in here?**
Quilltap is a single-user application. Anyone who can open it in a browser, or who uses the desktop app on your computer, is treated as you. If you reach Quilltap over a network, see [Network Access](network-access.md) for how to control who can connect.

**Is the User ID secret?**
It is not a credential. It is safe to share with someone who is helping you. Do not share API keys, which are a different thing.

**Where is my data stored?**
In the data directory, shown in the **Data Directory** card below this one. See [Data Directory](data-directory.md).

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/profile")`

## Related Pages

- [Profile Settings](profile-settings.md) — edit your name, email and avatar
- [Your Profile](profile.md) — overview of the Profile page
- [Choosing a Profile Avatar](profile-avatar.md) — pick, upload or generate a picture
- [Data Directory](data-directory.md) — where your data lives on disk
- [Network Access](network-access.md) — controlling who can reach your instance
