# First steps

## Sign in

Open Racky's address and sign in with your username and password. If your server uses
Tinyauth single sign-on you go straight in. **Use an API token instead** is for when you only
have a token (for example on a server with no passwords).

![The sign-in page](images/sign-in.png)

## Find your way around

![The All notes stream with the sidebar](images/stream.png)

The sidebar on the left is the map of Racky:

| Item | What's there |
|---|---|
| **Search** | Full-text search of every note you can read. Press `/` to jump to it |
| **All notes** | Everything, newest first, grouped by day. Pinned notes stay on top |
| **Inbox** | Comments, replies and @mentions aimed at you |
| **Today** | Today's daily note (one page per day) |
| **Pinned** | Notes you pinned |
| **Ask** | Ask a question and get an answer built from your notes (needs an AI model set up) |
| **Docs sites** | Notebooks that are documentation sites, often synced from a GitHub repo |
| **Knowledge base** | How your pages link together, with a graph |
| **Trash** | Deleted notes and notebooks. Restore them from here |
| **Settings** | Theme, account, tokens, integrations and admin tools |
| **Notebooks** | Your everyday notebooks. Click one to open it; the `+` makes a new one |
| **Guides** | Reference notebooks, such as docs pulled in from GitHub. Click the heading to fold it away |
| **Shared with me** | Notebooks and notes other people shared with you |
| **Tags** | Every `#tag` you've used, with a count |

Every account starts with its own notebook. Make more with the `+` next to **Notebooks**.

Notebooks synced from a GitHub or Forgejo repo go under **Guides** by themselves, so they don't bury
the notebooks you write in. Hover over any notebook in the sidebar and click `···` to **pin it to
the top** or **move it** between Notebooks and Guides. This only changes your own sidebar.

## Write your first memo

The box at the top of **All notes** (or of any notebook) is for quick capture. Type anything,
pick the notebook from the dropdown and press **Save** or `Ctrl+Enter`.

![Typing a memo with a tag and a to-do list](images/composer.png)

- Write in markdown: `**bold**`, `- [ ] a to-do`, `# Heading`, links, tables, code.
- Add `#tags` anywhere. They show in the sidebar; `#home/garden` makes a nested tag.
- Paste a screenshot with `Ctrl+V`, drag files in, or use the paperclip. Files up to 1 GB.
- The microphone records a voice note (transcribed if your admin set up speech-to-text).
- The pin keeps the memo at the top.
- Unsent text is kept as a draft, even if you reload the page.

Saved memos appear in the stream. Tick their to-do boxes right there.

## Keyboard shortcuts

| Keys | Does |
|---|---|
| `/` | Jump to search |
| `c` | Focus the memo box |
| `n` | New note (goes to All notes and focuses the memo box) |
| `Ctrl+K` | Command palette: go to any note, notebook, tag or command |
| `Ctrl+Enter` | Save the memo |
| `Ctrl+S` | Save in the note editor (it also saves by itself) |

## On a phone

The web app works on a phone: the sidebar slides out from the ☰ button. For offline use, install
the [Android app](apps-and-capture.md#desktop-and-android-apps), or install Racky from the browser
menu (**Install** or **Add to Home screen**), which keeps an offline copy too
(see [Offline in the browser](apps-and-capture.md#offline-in-the-browser)).

![Racky on a phone](images/phone.png)

Next: [Notes, pages and notebooks](notes-and-notebooks.md).
