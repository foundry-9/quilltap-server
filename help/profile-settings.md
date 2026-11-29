---
url: /profile
---

# Profile Settings

> **[Open this page in Quilltap](/profile)**

The **Profile Settings** card at the top of your Profile page lets you change your display name, your email address and your profile picture. Open **Profile** (your profile picture in the navigation rail) and choose **Profile** to reach it.

## Display Name

The display name is the name Quilltap stores for you. It is shown next to your avatar on the Profile page. Quilltap also uses it as a fallback in places that need a name for you, such as the greeting on the Home page.

By default it is "Local User" unless the installation was set up with another name.

To change it:

1. Open the Profile page.
2. Click the **Display Name** field and type a name. The field accepts up to 100 characters.
3. Click **Save Changes**.

The name does not have to be your real name. Spaces, punctuation and emoji are allowed.

## Email Address

The email address is stored with your profile. Quilltap does not use it to sign you in, because there is no sign-in. The field notes that it may be used for account recovery. Under the default setup it is a placeholder (`user@localhost.localdomain`), and nothing in Quilltap sends email to it.

To change it:

1. Click the **Email Address** field and type an address.
2. Click **Save Changes**.

The address must look like a valid email address. Quilltap also refuses an address that is already used by another account on the instance, with the message "Email already in use".

## Profile avatar

Your avatar is the picture beside your name at the top of the card. To change it:

1. Click the pencil button on the picture, or click **Change avatar** under your name.
2. The **Select Avatar** window opens. Click a picture, then click **Set as Avatar**.

The new avatar is saved immediately and a message confirms it. There is no need to click **Save Changes**. The full steps, including uploading and generating a new picture, are on [Choosing a Profile Avatar](profile-avatar.md).

To remove your avatar, open the same window and click **Clear Avatar**. The default user icon returns.

## Saving

**Save Changes** is greyed out until you edit the name or the email. While it is saving it reads "Saving...". When it succeeds, a message says "Profile updated successfully". When it fails, an error message appears and your edits stay in the fields so you can fix them.

Name and email are saved together with one click, so you can edit both first. To discard edits you have not saved, reload the page.

## If something goes wrong

**Save Changes is greyed out.** You have not changed the name or the email yet.

**An error appears when I save.** The most common cause is an email that is not a valid address, or one that another account already uses. Correct it and try again. If you cleared the name or the email box, enter a value instead: Quilltap rejects an empty name or email, so you cannot blank either one.

**My avatar did not change.** You must click **Set as Avatar** in the window. Just clicking a picture only highlights it. If the old picture stays on screen, reload the page.

**The avatar window shows no images.** Your image library is empty. Use **Import Image** in that window to add one. See [Choosing a Profile Avatar](profile-avatar.md).

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/profile")`

## Related Pages

- [Your Profile](profile.md) — overview of the Profile page
- [Choosing a Profile Avatar](profile-avatar.md) — pick, upload or generate a picture
- [Account Information](account-information.md) — the read-only account details
