# End-to-end encrypted notebooks

A notebook can be made end-to-end encrypted when it is created (New notebook > **End-to-end encrypted**).
Its notes are encrypted in your browser or the Racky app before they are sent, so the server, its database
backups and AI agents only ever hold scrambled text.

## How it works

- Your passphrase and a random salt go through PBKDF2-SHA256 (600,000 rounds) to make an AES-GCM 256-bit key.
  This happens on your device; the passphrase and the key never reach the server.
- Each note's text and title are encrypted with that key and a fresh random IV, and stored as
  `racky-e2e:v1:<notebook id>:<base64>`. The notebook id is bound in as additional data, so text can't be moved
  between notebooks unnoticed.
- The server keeps the salt, the round count and a known text encrypted with the key, so a wrong passphrase is
  caught at once. It refuses plain text for encrypted notebooks, so nothing is ever stored readable by mistake.
- Unlocking keeps the key in memory for that tab. **Remember on this device** keeps it in the browser's local
  storage instead (anyone who can use that browser profile can then read the notebook). The lock button forgets it.

## What doesn't work in encrypted notebooks

Search (the server can't read the notes), comments, public pages, doc sites, share links, templates,
database views, tags and [[links]] across notes, and MCP access for AI agents. Notes can't be moved in or out.
Version history works (old versions are encrypted too).

## Files

Pictures and files added in the note editor are encrypted in your browser too, each with its own random key
(AES-GCM 256). The server stores only the scrambled bytes, named `encrypted`, with no type, and refuses files that
weren't encrypted first. The file's key and type are kept in the note's link, after the `#`
(`/api/attachments/<id>#e2e=<key>&t=image/png`): the note text is encrypted with the notebook key, and the part
after `#` is never sent to the server. Racky decrypts them when it shows or downloads them.
Save the note before adding files (the quick capture box can't add files to an encrypted notebook).
The server can still see how big each file is and when it was added.

## Sharing

Share the notebook with people as usual, then give them the passphrase another way. Everyone uses the same key.

## If you forget the passphrase

Nobody can recover the notes: not you, not the server admin, not a backup. There is no reset. Write the
passphrase down somewhere safe.

## Changing the passphrase

The owner can change it in the notebook's settings (**Change passphrase**). The browser fetches every note,
trashed note and old version (still encrypted), decrypts them with the current key, encrypts them again with a key
from the new passphrase and a new salt, and sends it all back. The server swaps everything in one transaction,
or nothing if a note was edited meanwhile (the browser then tries again).

Afterwards the old passphrase no longer opens the notebook. (A database backup from before the change still
holds the old text under the old passphrase.) Devices that remembered the old key notice and ask for the new passphrase. Tell the people you share the
notebook with. Files aren't re-encrypted: their keys live in the note links, which are.
