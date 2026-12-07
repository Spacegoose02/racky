# Finding things

## Search

Press `/` anywhere, type and press Enter. Racky searches the text of every note you can read,
and also the words inside attached PDFs and images (when the server has the tools for it) and
voice-note transcripts. Matches are highlighted.

![Search results for "unraid"](images/search.png)

Narrow a search by adding filters to the words:

| Filter | Finds |
|---|---|
| `#recipes` | notes with that tag (`-#recipes` leaves them out) |
| `notebook:work` | notes in one notebook |
| `"exact phrase"` | that phrase; `-word` leaves out notes with the word |
| `is:pinned`, `is:shared`, `is:mine`, `is:public` | pinned, shared, your own, or public notes |
| `has:image`, `has:attachment`, `has:link`, `has:task`, `has:open-task` | notes with those things in them |
| `updated:7d`, `created:2026-11-01`, `before:2026-01-01` | by date |
| `type:memo` | only memos (or `note`, `guide`) |
| `status=Done` | notes whose `status` property is Done |
| `sort:updated`, `sort:title` | change the order |
| `in:trash` | search the trash |

The funnel icon builds these for you. **Save search** keeps a search in the sidebar so you can
run it again with one click.

## The command palette (Ctrl+K)

`Ctrl+K` opens a box that finds any page, notebook or tag as you type, and runs commands
(new note, today's note, switch theme, …). Enter opens the highlighted item. If you type a
question, it offers to **Ask** it.

![The command palette](images/command-palette.png)

## Tags

Every `#tag` you write appears under **Tags** in the sidebar with a count. Click one to see its
notes. Nested tags like `#home/garden` show under their parent.

## Links, the knowledge base and the graph

Link pages with `[[Page title]]`. A link to a page that doesn't exist yet is shown dashed;
click it to write that page. Each page lists the pages linking to it.

**Knowledge base** in the sidebar gives an overview of your linked pages, and the **Graph** shows
them as dots and lines. Drag to move around, scroll to zoom, click a dot to open the page. You
can limit it to one notebook or highlight pages by name.

![The graph of linked pages](images/graph.png)

## Ask your notes

**Ask** answers a question in plain words using your own notes, with numbered links to the notes
it used. It only reads notes you can see, never encrypted notebooks.

It needs a language model first. An admin picks one in **Settings > AI**: Claude (with an
Anthropic API key) or a model running on your own machine such as Ollama or LM Studio. Until
then the page says so:

![The Ask page before an AI model is set up](images/ask.png)

Details are in [ai.md](../ai.md).

Next: [Organizing](organizing.md).
