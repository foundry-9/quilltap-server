---
url: /profile
---

# Choosing a Profile Avatar

> **[Open this page in Quilltap](/profile)**

Your profile avatar is the picture shown beside your name on the Profile page. You choose it from the images in your Quilltap image library, and you can add a new image (by uploading a file, importing from a web address, or generating one with AI) while you are choosing.

## Choose an avatar

1. Open the **Profile** menu and choose **Profile**.
2. In the **Profile Settings** card, click the pencil button on your picture, or click **Change avatar**.
3. The **Select Avatar** window opens with a grid of your images. Click the picture you want. A check mark appears on it.
4. Click **Set as Avatar**.

The window closes, your avatar changes, and a message says "Avatar updated successfully". You do not need to click **Save Changes** for an avatar.

Click **Cancel** to close the window without changing anything.

## Remove your avatar

Open the **Select Avatar** window and click **Clear Avatar** at the bottom left. The picture is removed and the default user icon returns.

## Add a new image

If the grid is empty or the picture you want is not there, click **Import Image** at the top of the window. The **Import Image** dialog has three tabs:

- **Upload File**: choose an image file from your computer. Any image type your browser calls an image is accepted. Click **Upload**.
- **Import from URL**: paste the web address of an image, then click **Import**.
- **Generate with AI**: have an image provider draw a picture from a description. This calls your image provider and may cost money. You need an image generation profile first (see [Image Generation Profiles](image-generation-profiles.md)). The **Image Profile** list shows your image generation profiles, each with its model, and starts on your default one, marked **[Default]**. Your connection profiles (the ones used for chatting) are not listed, because their models write text and cannot draw. If you have no image generation profile, the tab says so and points you to the **Providers** card in Settings, where you can create one. Avatars are always generated in portrait orientation, whatever shape the provider calls portrait, so the size choice is replaced with a note saying so. The tab may also offer **Quality** and **Style**; these appear only when the provider's plugin lists them for the profile's model, and **Default** (or **(model default)**) leaves the image profile's own setting in place.

When the image has been added, it appears in the grid. Click it and choose **Set as Avatar**.

## Manage images in the window

Hover over a picture to see two buttons:

- **Download image** saves a copy to your computer.
- **Delete image** permanently deletes the picture from Quilltap after you confirm. This is not only for the avatar: if the picture is used anywhere else, it disappears there too. Use it with care.

An image that has gone missing from disk shows a placeholder with an option to clean up the entry.

The grid shows images from your whole library, not only ones you uploaded for this purpose. You can also find and manage them in [Files](files.md).

## How the avatar is displayed

Avatars are shown in a circle and cropped to fit, so a square picture with the face in the middle works best. A very wide or very tall picture may lose its edges. On the Profile page the avatar is 96 pixels across, and Quilltap scales the image for you.

The avatar is shown on the Profile page and on the profile button at the bottom of the navigation rail. It is stored on your own computer along with the rest of your data, and is not shared with anyone.

## If something goes wrong

**The window shows "No images found".** Your library is empty. Click **Import Image** and add one.

**Set as Avatar is greyed out.** You have not selected a picture yet. Click one in the grid.

**I picked a picture but my avatar did not change.** Make sure you clicked **Set as Avatar** and not only the picture. If the old picture still shows, reload the page.

**The avatar looks cropped.** The circle crops the picture. Choose a square picture, or crop it before uploading.

**"Invalid file category" error.** Only files in the image categories can be avatars. Choose a picture from the image grid, not a document.

**Generate with AI fails.** Check that you have an image generation profile and a working API key for it. See [Image Generation Profiles](image-generation-profiles.md).

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/profile")`

## Related Pages

- [Profile Settings](profile-settings.md) — edit your name and email
- [Account Information](account-information.md) — the read-only account details
- [Your Profile](profile.md) — overview of the Profile page
- [Files](files.md) — managing images and files in your library
- [Image Generation Profiles](image-generation-profiles.md) — setting up AI image generation
