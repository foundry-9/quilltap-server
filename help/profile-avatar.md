---
url: /profile
---

# Choosing a Profile Avatar

> **[Open this page in Quilltap](/profile)**

Your profile avatar is the picture shown beside your name on the Profile page. You choose it from the pictures in **My Photos** (your own photo collection), and you can add a new image (by uploading a file, importing from a web address, or generating one with AI) while you are choosing.

## Choose an avatar

1. Open the **Profile** menu and choose **Profile**.
2. In the **Profile Settings** card, click the pencil button on your picture, or click **Change avatar**.
3. The **Select Avatar** window opens and shows the pictures in My Photos. Click the picture you want.

The window closes, your avatar changes, and a message says "Avatar updated successfully". You do not need to click **Save Changes** for an avatar.

Click **Cancel** to close the window without changing anything.

## Remove your avatar

Open the **Select Avatar** window and click **Clear Avatar** at the bottom left. It appears only when you have an avatar. The picture is removed and the default user icon returns.

## Add a new image

If the picture you want is not there, click **Import Image** at the top of the window. The **Import Image** dialog has three tabs:

- **Upload File**: choose an image file from your computer. JPEG, PNG, GIF, WebP, AVIF and SVG files up to 10 MB are accepted. Click **Upload**.
- **Import from URL**: paste the web address of an image, then click **Import**. The address must lead to the picture itself, not to a web page that shows it. The same file types and size limit apply.
- **Generate with AI**: have an image provider draw a picture from a description. This calls your image provider and may cost money. You need an image generation profile first (see [Image Generation Profiles](image-generation-profiles.md)). The **Image Profile** list shows your image generation profiles, each with its model, and starts on your default one, marked **[Default]**. Your connection profiles (the ones used for chatting) are not listed, because their models write text and cannot draw. If you have no image generation profile, the tab says so and points you to the **Providers** card in Settings, where you can create one. Avatars are always generated in portrait orientation, whatever shape the provider calls portrait, so the size choice is replaced with a note saying so. The tab may also offer **Quality** and **Style**; these appear only when the provider's plugin lists them for the profile's model, and **Default** (or **(model default)**) leaves the image profile's own setting in place.

If Quilltap cannot use an uploaded or imported picture, the dialog stays open and tells you why: for example, the file is not an accepted type, it is too large, or the web address did not answer.

When the image has been added, Quilltap files it in My Photos and shows it in the window. Click it to make it your avatar.

## Find and manage pictures in the window

The window is the same picture browser as the My Photos page. **List** and **Pictures** switch between rows and tiles, the search box searches your photos by meaning, and **Load more** shows the next batch. Each picture has a **⋮** menu for downloading, moving or deleting it. Deleting is permanent, and if the picture is used somewhere else, Quilltap lists those uses and asks again before it deletes. See [Your Photo Gallery](photo-gallery.md).

## How the avatar is displayed

Avatars are shown in a circle and cropped to fit, so a square picture with the face in the middle works best. A very wide or very tall picture may lose its edges. On the Profile page the avatar is 96 pixels across, and Quilltap scales the image for you.

The avatar is shown on the Profile page and on the profile button at the bottom of the navigation rail. It is stored on your own computer along with the rest of your data, and is not shared with anyone.

## If something goes wrong

**The window shows no pictures.** My Photos is empty. Click **Import Image** and add one, or save a picture from a chat to an album (see [Your Photo Gallery](photo-gallery.md)).

**A picture I want is not in the window.** The window shows My Photos only. A picture in a character's album is not listed there. Save it to My Photos first, from the chat it appeared in or from the enlarged view of the character's album.

**I picked a picture but my avatar did not change.** If the old picture still shows, reload the page.

**The profile button shows the default user icon, but you chose an avatar.** Quilltap could not load the picture, usually because the image file is no longer stored in this instance. The button shows the default icon instead of a broken image. Open the **Select Avatar** window and choose the picture again, or upload it again if it is gone.

**The avatar looks cropped.** The circle crops the picture. Choose a square picture, or crop it before uploading.

**Generate with AI fails.** Check that you have an image generation profile and a working API key for it. See [Image Generation Profiles](image-generation-profiles.md).

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/profile")`

## Related Pages

- [Profile Settings](profile-settings.md) — edit your name and email
- [Account Information](account-information.md) — the read-only account details
- [Your Profile](profile.md) — overview of the Profile page
- [Your Photo Gallery](photo-gallery.md) — My Photos, where the avatar window looks
- [Image Generation Profiles](image-generation-profiles.md) — setting up AI image generation
