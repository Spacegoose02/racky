# Writing in Racky

Notes are plain markdown. Everything below is still markdown in the file, so exports, agents (MCP)
and other editors keep working.

## The / menu

Type `/` at the start of a line in the note editor or the memo box. Keep typing to filter, use the
arrow keys and Enter. It inserts headings, lists, to-dos, quotes, callouts, toggles, columns, tables,
code, diagrams (Mermaid), math, a divider, an embed, a page link, today's date, the time, a mention or
a tag. "Image or file" opens the file picker.

## Callouts and toggles

```markdown
> [!tip] Title
> Body text.

> [!warning]- Folded: click the title to open it
> Hidden until opened.

> [!danger]+ Folded, but open to start with
> ...

> [!toggle]- A plain fold-out
> ...
```

Types: note, info, tip, success, question, warning, danger, bug, example, quote. Obsidian and GitHub
names work too (important, caution, faq, abstract, error…).

## Columns

```markdown
> [!columns]
> Left side
>
> ---
>
> Right side
```

Each `---` starts a new column. On a narrow screen they stack.

## Embeds

A link on a line by itself becomes a player for YouTube (privacy-enhanced), Vimeo, Loom, Spotify
and Figma. Printed and exported notes show the link instead.

## Keys

| Keys | What it does |
|---|---|
| Ctrl+B, Ctrl+I, Ctrl+E | Bold, italic, inline code around the selection (again to remove) |
| Alt+↑, Alt+↓ | Move the line (or selected lines) up or down |
| Ctrl+Shift+D | Duplicate the line |
| Enter in a list or quote | Continues it; Enter on an empty item ends the list |
| Tab | Indent |
| `[[` | Link to a page |
| `@` | Mention someone |
| `:smile` | Emoji |
| Ctrl+K | Command palette |

## Editing together

When someone else opens a page you're writing, their initial shows up next to **Live** at the top, and you see
each other's typing as it happens. Two people can type in the same page at once and both keep their words. The page
saves itself a moment after typing stops, as one history entry marked "live". Changes made through the API, MCP or
the apps show up in open pages too. People who can only read a page see it change as others write.

If the connection drops, keep typing: Racky shows **Reconnecting…** and sends your words when it's back. After 15
seconds without a connection it saves the normal way and tries live editing again later. Encrypted notebooks don't do
live editing, because the server can't read them.

Behind Nginx Proxy Manager, turn on **Websockets Support** for the Racky host.

## Properties and database views

Put properties at the very top of a page, between two `---` lines:

```
---
status: Doing
due: 2026-12-03
labels: [web, design]
---
# Website redesign
```

The page shows them as a small table. On a notebook's page, **+ View** adds a **Table** (edit values in place,
click a heading to sort), a **Board** (one column per value of a property such as `status`; drag cards between
columns) or a **Calendar** (by a date property; drag pages to another day). **Properties** sets each one's type and,
for select properties, the choices and their order. Filter a view with words or `status=Done`, `-owner=@bob`.
Search understands the same `key=value` filters.
