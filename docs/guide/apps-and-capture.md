# Apps and capture

## Desktop and Android apps

The Windows, Linux and Android apps are Racky in a small native window that keeps a copy of
your notes on the device, so you can read, search and write while offline.

1. Install the app (Windows `.exe`/`.msi`, Linux AppImage/`.deb`, Android `.apk`) from the
   project's releases, or build it yourself as described in [apps.md](../apps.md).
2. Start it and enter your server's address, for example `https://notes.example.com`.
   (Android only accepts `https://` addresses.)
3. Sign in with your Racky password. The app gets its own API token, listed in **Settings** as
   "App: Racky app on Windows"; revoke it there to sign a lost device out. If your server only
   uses Tinyauth, make an API token in Settings and paste it instead.

The sidebar shows **Synced**, **Offline**, or how many changes are waiting. Notes sync every
minute, when the network comes back and when the app comes to the front. If two devices change
the same note while apart, the last one to reach the server wins and the other version stays
in the note's history.

Desktop extras: closing the window keeps Racky in the tray, **Ctrl+Alt+N** opens a quick note
from anywhere, and the window remembers its size and place. On Android, **Share to Racky** from
any app drops the text or link into a new memo.

## Offline in the browser

The web app can keep an offline copy too. It's off by default, because the copy stays in that
browser. Turn it on for a device you own in **Settings > This device** ("Keep an offline copy
of my notes in this browser"). It's on automatically when you install Racky as an app from the
browser menu (**Install** on desktop, **Add to Home screen** on a phone). Signing out removes
the copy.

## Capture from anywhere

Everything captured goes into one notebook, chosen in **Settings > Capture** (by default a
private notebook called Inbox).

- **Web clipper.** Drag the "Clip to Racky" bookmarklet from Settings to your bookmarks bar, or
  install the browser extension (download `racky-clipper.zip` from Settings). It saves the whole
  page, a selection or just the link, as clean markdown.
- **Email.** Settings gives you a secret address; anything sent to it becomes a note, with
  attachments. It needs an email service such as Cloudflare Email Routing or Mailgun.
- **Voice notes.** The microphone in the memo box or editor records audio. If an admin set up
  speech-to-text, the transcript is added to the note and is searchable.
- **Chat.** Telegram and Discord bots, and a webhook for any other app or script.

Setup steps for each are in [capture.md](../capture.md).

## AI agents (MCP)

AI agents such as Claude can read and write your notes through Racky's MCP server at `/mcp`.
**Settings > Connect AI agents (MCP)** shows the exact setup with a token. Use a read-only token
if the agent should only read. See [mcp.md](../mcp.md).

Next: [Settings, backups and admin](admin.md).
