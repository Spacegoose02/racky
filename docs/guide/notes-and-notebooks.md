# Notes, pages and notebooks

## Notebooks

A notebook is a folder of notes with its own sharing settings. Click one in the sidebar to see
its notes, its page tree and the memo box for that notebook. The ⚙ next to its title opens
**Notebook settings**: title, description, people it's shared with, share links, import and
export, its doc site and its activity log.

- **Import**: Markdown files, a zip of them, or an Obsidian vault (wiki links keep working).
  OneNote has its own importer in Settings.
- **Import from a link**: paste a GitHub link (a single `.md` file, a folder like
  `github.com/you/repo/tree/main/docs`, or a whole repo), the same from a Forgejo or Gitea server,
  or a public page, notebook or share link from another Racky. The pictures come along, and
  importing the same link again updates the notes instead of making copies. For a private repo,
  add a token; it's used for that import only. A new notebook can start from a link too.
- **Export zip**: every note as a Markdown file plus its attachments. Your notes are never locked in.

## The note editor

Click any note (or the pencil on a memo) to open the editor.

![The note editor in split view, with the details panel](images/note-editor.png)

- **Write / Split / Preview** at the top switch between the markdown text, both side by side,
  and the finished page.
- It saves by itself as you type. People who have the same note open edit it together live,
  so nobody's changes get lost. You see where the others are: each person's cursor and
  selection shows in their own colour, with their name.
- The toolbar adds emoji, attaches files, records a voice note, exports (print or PDF, Word,
  Markdown), opens **comments** (select text first to comment on it) and **history**.
- **History** keeps earlier versions. Open it to compare and restore an older one. Quick edits
  by the same person within a few minutes count as one version (every write by an AI agent or
  script is kept), and history older than 30 days
  is thinned to one version per day (the newest 50 of each note are always kept).
- The **details** panel (the `···` button) sets the notebook, type, visibility, the parent page
  ("Inside page"), the address used in links, and pinning. It also shows links to and from the
  page and who it's shared with.

### Memos, notes and guides

Every entry has a type, set in the details panel:

- **Memo**: a short thought, shown in full in the stream.
- **Note**: a page with a title. Long ones show as a short summary in the stream until you
  click **Show more**.
- **Guide**: a page meant for reading, typically in a public doc site.

### Pages inside pages

Any note can sit inside another: pick the parent in **Inside page**, or use **Add a sub-page**.
The sidebar then shows the notebook as a tree, with breadcrumbs at the top of each page.

## Writing

Notes are plain markdown, so they stay readable anywhere. On top of the usual markdown, Racky
understands:

- **The `/` menu.** Type `/` at the start of a line for headings, to-dos, tables, callouts,
  toggles, columns, code, Mermaid diagrams, math, embeds, page links, dates and more.
- **Links between pages.** `[[Page title]]` links to another page; type `[[` for suggestions.
  Pages that link to the one you're reading show up in its details.
- **Callouts.** `> [!tip] Title` makes a coloured box; `> [!warning]-` makes one that is folded.
- **Front matter properties.** A block between `---` lines at the top (`status: Shipped`)
  becomes properties, shown above the page and used by board and table views.
- **Mentions.** `@name` notifies that person in their Inbox.
- **Spreadsheets** in a note: see [Organizing](organizing.md#spreadsheets).

The full list with examples is in [writing.md](../writing.md).

## Deleting and restoring

Deleting a note moves it to the **Trash**, from where you can restore it. After 30 days in the
trash a note is deleted for good, with its attached files (an admin can change this with
`RACKY_TRASH_DAYS`). Deletions also reach your other devices.

A deleted notebook is in the **Trash** too, above the notes. **Restore notebook** brings it back
with every note that was deleted along with it. The same 30 days apply.

## Attachments

Pictures, video, audio and PDFs open right in the browser. Any other file (a zip, a Word file, a
script) downloads instead of opening, which keeps a shared file from running in Racky's page.

Next: [Finding things](finding-things.md).
