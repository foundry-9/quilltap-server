---
url: /settings?section=delete-all-data
---

# Deleting Your Data

> **[Open this page in Quilltap](/settings?section=delete-all-data)**

**Delete All Data** erases the content of your Quilltap instance in one step: characters, chats, memories, files and more. Use it when you want to start over with an empty Quilltap, or to remove your data before you uninstall or pass on the computer. It cannot be undone, and Quilltap has no recycle bin for it, so read this page before you use it.

To find it, go to **Settings** and open the **Security** group. The **Delete All Data** card is under the **Advanced** divider at the bottom of the group.

## Before you delete

If there is any chance you will want something back, save it first.

1. Make a full backup. Go to the **Data & Maintenance** group and use the **Backup & Restore** card. Keep the downloaded `.zip` somewhere outside Quilltap's data folder. Delete All Data also removes any `.zip` files in your Quilltap file library, such as backups kept there.
2. Export anything you want to share or reuse on its own, such as a favorite character, with **Import / Export**.
3. Write down anything only you know, such as the API keys that you will need to enter again. API keys are deleted and are not in backups.

## What is deleted

Delete All Data removes:

- All chats and messages, and chat settings.
- All characters, including their vaults (the document store Quilltap keeps for each character), images and memories.
- All memories.
- All uploaded files, images and folders.
- Projects, tags, groups, and your own prompt templates and roleplay templates.
- Connection, image and embedding profiles, and the API keys stored in them.
- Your document stores in the Scriptorium and their contents. A store that points at a folder on your disk (a filesystem or Obsidian store) is removed from Quilltap, but the files in that folder are not touched.
- The LLM request logs and the Log (entries characters wrote with their log tool), annotations, and text replacement rules.
- Backup `.zip` files kept in Quilltap's file library.
- Open terminals, which are closed.
- Every task in the Tasks Queue, waiting or finished. Tasks that are running get a few seconds to finish first, and no task runs while your data is being deleted.

Archived-character bundles are the one thing you can choose to keep. See the section on archived characters below.

## What is not deleted

- The encryption key file (`quilltap.dbkey`) and your passphrase, so the instance still opens the same way.
- Installed plugins and instance-wide settings.
- The three built-in document stores: **Quilltap General**, **Quilltap Uploads** and **Lantern Backgrounds**. Everything in them is deleted, and Quilltap makes them again at once, empty.
- Backups you downloaded to your own computer.
- Quilltap itself. The program stays installed.

This is a data wipe. It does not remove your instance or its folders, and it does not uninstall Quilltap. To remove those, delete the data directory yourself. The Data Directory page lists where it is.

## How to delete everything

1. Go to **Settings** and open the **Security** group.
2. Scroll to the **Advanced** divider and find the **Delete All Data** card.
3. Click **Delete All Data**. A dialog opens and shows what will be deleted, with counts for characters, chats, projects, tags, files, memories and API keys, and a total. Damaged items that Quilltap cannot show elsewhere are counted and deleted too. If the dialog says that a database could not be opened, what is in it is not in the counts and will not be deleted. To delete that as well, click **Cancel** and restart Quilltap first.
4. If archived-character bundles exist, a checkbox offers to keep them. It is ticked by default.
5. Click **Continue**. The button is disabled if there is nothing to delete.
6. Type `DELETE` in the box. Typing is converted to capitals. The red **Delete everything** button stays disabled until the box reads `DELETE`.
7. Click **Delete everything**. Keep the browser tab open while Quilltap works. A large instance can take several minutes.
8. When the dialog says **Deletion Complete**, read what it says below. If something went wrong, it says what, and that some of your data may still be there. Then click **Done**. The page reloads so nothing on screen shows data that is gone. Other browser windows that have Quilltap open empty their lists by themselves. A chat still open in one of them says that it could not be refreshed; close its tab.

Click **Cancel** (or **Back** on the second step) to stop. Nothing is deleted until you click **Delete everything**.

## Keeping archived-character bundles

When a character is archived, Quilltap packs its mail, photos, memories and other items into an encrypted `.qtap` bundle and stores it. The dialog offers **Leave the archived-character bundles on the shelf**, with the number of files, and it is ticked by default.

Only the bundle files survive. The archived character's record is deleted along with everything else, so you cannot wake a kept bundle with Rehydrate. It is a loose bundle that you can import with the normal character import. Each bundle is sealed with your passphrase, not with anything in the deleted databases, so it still opens after the wipe. Untick the box to delete the bundles too.

## After the deletion

You are left with an empty Quilltap. You can start fresh, importing characters and chats you exported, or restore a backup with **Restore from Backup**. Your API keys are gone, so add them again in new connection profiles before you chat.

If you deleted by accident, the only way back is a backup or export file that you still have. Without one, the data cannot be recovered. Physical database copies in the `data/backups/` folder may still exist, since this tool does not clear them. See the Database Protection page for restoring from them.

## If something goes wrong

**The Continue button is greyed out.**
Quilltap found nothing to delete, or the preview is still loading. If the preview failed to load, the dialog shows an error. Close it and try again.

**Delete everything is greyed out.**
The box must read exactly `DELETE`.

**The deletion failed.**
The dialog shows an error and returns to the confirmation step, and Quilltap logs the details. Quilltap deletes the contents of its databases in one step, so if any part cannot be deleted, all of it is still there. Try again. If it keeps failing, restart Quilltap and check the log in the instance's `logs` folder.

**The dialog says a database could not be opened.**
Quilltap keeps your data in three database files, and one of them could not be opened when Quilltap started. If you see this before the deletion, nothing has been deleted yet: click **Cancel**, restart Quilltap and start again. If you see it afterwards, everything in the other files has been deleted, but what is in that one is still there. Restart Quilltap and use Delete All Data again. If the message comes back, see [Database Protection](database-protection.md).

**The dialog says archived-character bundles could not be deleted.**
Everything else has been deleted. The bundles are files in the instance's `files` folder, and the computer did not let Quilltap remove them. Check that no other program is using that folder, then use Delete All Data again with the box unticked.

**The dialog says the built-in document stores could not all be made.**
Your data has been deleted, but Quilltap could not make one or more of its own stores again. Until it does, uploads and general scenarios may not work. Restart Quilltap, which tries again. If they are still missing, check the log.

**The message says a background task could not be stopped.**
Nothing has been deleted. Wait a minute and try again. If the message comes back, restart Quilltap and try once more.

**I only want to remove some things.**
Delete individual chats, characters or files from their own screens, or use **Replace Existing Data** in a restore if you want to swap everything for a backup. Delete All Data is for starting from nothing.

**I deleted my data but my passphrase is still required.**
The key file and passphrase are not part of the wipe. Change or remove the passphrase on the **Encryption Passphrase** card.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=delete-all-data")`

## Related Pages

- [Backup & Restore](system-backup-restore.md) — make a backup before deleting, or restore afterward
- [Import & Export Data](system-import-export.md) — save individual items first
- [Database Protection](database-protection.md) — the key file, the passphrase and automatic database copies
- [Data Directory](data-directory.md) — where Quilltap keeps its files on disk
- [System Tools](system-tools.md) — overview of the maintenance tools
