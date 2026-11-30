# Capture: clipper, email and voice notes

Everything captured lands in one notebook: **Settings > Capture > Captured notes go to**. Leave it on "Inbox" and Racky makes
a private notebook called Inbox the first time something arrives.

## Web clipper

Two ways, both in Settings > Capture.

**Bookmarklet.** Drag "📎 Clip to Racky" to the bookmarks bar. On any page, click it: a small Racky window opens with
"Whole page", "Selection" (when you selected something) or "Link only", a note, a notebook and tags. The page's HTML is
handed to that window with `postMessage`, so it works for long pages. You must be signed in to Racky in that browser.
Some sites block bookmarklets with a strict Content-Security-Policy; use the extension there.

**Browser extension** (Chrome, Edge, Brave, Firefox). Download `racky-clipper.zip` from Settings (served at
`/racky-clipper.zip`), unzip it, and load it:
- Chrome / Edge / Brave: `chrome://extensions`, turn on Developer mode, "Load unpacked", pick the folder.
- Firefox: `about:debugging`, "This Firefox", "Load Temporary Add-on", pick `manifest.json` (Firefox drops it on restart
  until it is signed by Mozilla).

In the extension's options, enter the Racky address and an API token with write access ("Make a token for it" in
Settings). The extension asks for permission to reach only that address. Then use the toolbar button (Alt+Shift+R) or
right-click a page, selection, link or picture.

What a clip looks like:

```markdown
---
source: "https://example.com/post"
clipped: "2026-11-30"
type: "clip"
---
# The page title

Your note, if you wrote one.

The readable part of the page as markdown (menus, headers, footers, scripts and forms are dropped).

#tags-you-picked
```

`source`, `clipped` and `type` are properties, so a database view of the Inbox can show and sort them.
Pictures stay on the original site (they are linked, not copied).

## Email to Racky

Racky doesn't run a mail server. It gives you a secret web address (Settings > Capture > New email address) and a mail
service posts each email to it. The address is shown once; the ↻ button makes a new one (the old one stops working).

- The subject becomes the title; the HTML or text body becomes the note; files and inline pictures become attachments.
- A subject that starts with `[notebook-address]` (e.g. `[receipts] Lunch`) files the note in that notebook if you can
  write there. Otherwise it goes to the address's notebook, or the captured-notes notebook.
- "Only accept mail from" takes addresses (`me@example.com`) or domains (`@example.com`). It's on by default with your
  account's email. From addresses can be faked, so the secret address is the real protection: keep it private.

### Cloudflare Email Routing (free, needs a domain on Cloudflare)

1. Workers & Pages > Create > Worker. Paste this (Settings shows it with your address filled in):

   ```js
   export default {
     async email(message) {
       const res = await fetch("https://notes.example.com/api/capture/email/rkm_...", {
         method: "POST",
         headers: { "content-type": "message/rfc822" },
         body: message.raw,
       });
       if (!res.ok) message.setReject("Racky refused it: " + res.status);
     },
   };
   ```
2. Email > Email Routing > Routing rules: send `notes@yourdomain` to that worker.

### Mailgun, Postmark, SendGrid

Set the service's inbound webhook to the secret address. Racky reads Mailgun's form fields, Postmark's inbound JSON,
SendGrid Inbound Parse (either mode), raw MIME (`message/rfc822`), and plain JSON
`{ "from", "subject", "text", "html", "attachments": [{ "filename", "contentType", "content" (base64) }] }`.
Limit: 30 MB per email, 50 files.

### Behind Tinyauth

Mail services can't sign in, so Nginx Proxy Manager must let `/api/capture/` reach Racky without Tinyauth (like
Bearer-token API calls). Only the email endpoint lives there, and it needs the secret.

## Chat apps

Messages become memos in the captured-notes notebook (or the one set on that connection). Photos and files are attached,
voice messages are attached and written out when speech-to-text is on, and a message that starts with
`[notebook-address]` is filed in that notebook. Each note ends with a line saying where it came from.

### Dendrop (and any chat app or script)

Settings > Capture > Chat apps > **New chat address** makes a secret address (`/api/capture/chat/rkc_...`, shown once).
In Dendrop, paste it into Settings > Racky; then hover a message and press **Save to Racky**. Because the button runs
in the Dendrop app, it works in DMs and encrypted chats and brings the message's files.

Anything else can post to the same address:

```bash
curl -X POST https://notes.example.com/api/capture/chat/rkc_... \
  -H "content-type: application/json" \
  -d '{"text": "Hello", "author": "me", "channel": "general", "url": "https://chat.example.com/m/1",
       "attachments": [{"filename": "a.txt", "contentType": "text/plain", "content": "aGVsbG8="}]}'
```

Attachments can also be `{ "url": "https://..." }` (Racky downloads it, 25 MB max). Mattermost and Slack outgoing
webhooks (form fields `text`, `user_name`, `channel_name`) and plain text bodies work too. The answer is
`{ ok, id, title, url, text }`; chat apps that show a webhook's reply show `text`. Browsers may call it from another
site (it answers CORS), since the secret in the address is the only key.

### Telegram

1. Message [@BotFather](https://t.me/BotFather), send `/newbot`, and copy the token.
2. Paste it in Settings > Capture > Telegram and press Connect.
3. Open the link Racky shows (or send the bot `/start <code>`). The first chat to send the code is the only one the bot
   listens to; ↻ unlinks it and makes a new code.

Racky long-polls Telegram, so this works even when Racky can't be reached from the internet. Bots can't download files
over 20 MB.

### Discord

1. In the [Developer Portal](https://discord.com/developers/applications) create an application. Copy the Application ID
   and Public Key; under Bot, copy the token. Under Installation, install it to your account (or a server) with
   `applications.commands`.
2. Paste the three in Settings > Capture > Discord. Racky registers `/note`, `/racky-link` and the message action
   "Save to Racky", and shows an Interactions Endpoint URL.
3. Paste that URL in the Developer Portal (General Information) and save. Discord checks it right away, so Racky must
   be reachable from the internet with `/api/capture/` let through Tinyauth.
4. In Discord, run `/racky-link code:<code>` once. Only linked accounts can save.

Then `/note text:... file:...` saves a note, and right-click a message > Apps > **Save to Racky** saves that message
with its files and a link back to it. Racky answers privately with a link to the note.

## Voice notes

The 🎙 button in the memo box and the note editor records from the microphone. Click it again to stop. The recording
is saved as an attachment (`voice-<date>-<time>.weba`, or `.m4a` on Safari) and shown as an audio player.

**Speech to text.** An admin sets a transcription service in Settings > Capture > Speech-to-text. Any service with an
OpenAI-compatible `POST /audio/transcriptions` works:

| Service | Address | Model |
|---|---|---|
| OpenAI | `https://api.openai.com/v1` | `whisper-1` or `gpt-4o-mini-transcribe` |
| Groq | `https://api.groq.com/openai/v1` | `whisper-large-v3-turbo` |
| Speaches / faster-whisper-server on your own machine (recordings stay at home) | `http://<host>:8000/v1` | e.g. `Systran/faster-whisper-small` |

With it on, the words appear under the recording, and every audio file (including old ones) gets a transcript that
search finds. Files over 25 MB aren't transcribed. The API key is stored on the server and never sent back to browsers.
Env vars `RACKY_TRANSCRIBE_URL`, `RACKY_TRANSCRIBE_KEY`, `RACKY_TRANSCRIBE_MODEL`, `RACKY_TRANSCRIBE_LANGUAGE` are used when
Settings is empty.

## API

See docs/API.md, "Capture".
