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

## Spreadsheets

Pick **Spreadsheet** in the `/` menu, or write a `sheet` block yourself:

````markdown
```sheet
Item, Qty, Price, Total
Apples, 3, 0.50, =B2*C2
Pears, 2, 0.75, =B3*C3
Total, =SUM(B2:B3), , =SUM(D2:D3)
```
````

Each line is a row and commas split the cells. A comma inside brackets, as in `=SUM(A1, B1)`, or inside
"quotes", as in `"Smith, Jo"`, stays in its cell. Columns are A, B, C… and rows 1, 2, 3…, like Excel.

In Preview or Split, the block shows as a grid you can edit:

- Click a cell and start typing, or double-click it to change what's there. Enter goes down, Tab goes right,
  Esc cancels, Delete clears.
- The bar above the grid shows the cell's formula. While you type a formula, click another cell to put its
  address in.
- Paste a block of cells copied from Excel or Google Sheets and it fills the grid from the selected cell.
- **+ Row** and **+ Col** add after the selected cell; **− Row** and **− Col** remove its row or column.

A cell that starts with `=` is a formula. You can use cell references (`A1`, `$B$2`), ranges (`A1:C3`) and whole
columns (`B:B`); `+ - * / ^`, `%`, `&` to join text, and comparisons (`= <> < > <= >=`). Functions:
`SUM AVERAGE (AVG) MIN MAX MEDIAN COUNT COUNTA COUNTBLANK PRODUCT ROUND ROUNDUP ROUNDDOWN INT ABS SQRT POWER MOD
IF IFERROR AND OR NOT SUMIF COUNTIF AVERAGEIF CONCAT LEN UPPER LOWER TRIM LEFT RIGHT TODAY PI`.
Numbers can be written as `1200`, `$1,200` (in quotes, because of the comma) or `40%`. Mistakes show as
`#DIV/0!`, `#REF!`, `#NAME?`, `#VALUE!`, `#CYCLE!` or `#ERROR!` in the cell instead of breaking the note.

**Sort ↑** and **Sort ↓** sort the rows by the selected cell's column. The header row stays on top, and rows at
the bottom whose formulas look at other rows (a total like `=SUM(D2:D4)`) stay at the bottom, as do blank rows.
Rows move whole: a formula that only uses its own row, like `=B2*C2`, is rewritten for where the row lands, so
it keeps working. Numbers come before text and blanks go last, whichever way you sort.

The format buttons (**B**, *I*, alignment, number format, **Clear**) style the selected cell, or its whole column
when **Column** is ticked. Formats are kept as plain lines at the end of the block, after the cells:

````markdown
```sheet
Item, Price, Share
Tea, 3.5, 0.25
@format B currency:€ right
@format C percent:1
@format A1:C1 bold
```
````

A range is a cell (`B2`), a block (`A1:C3`), a column (`B`) or columns (`B:D`). The words are `bold`, `italic`,
`left`, `center`, `right`, `number` (1,234.5), `currency` (or `currency:€`), `percent` (or `percent:1` for one
decimal), `decimals:N` and `plain` (numbers as typed). When several lines cover a cell, later ones win. Number
formats change how values show, not the numbers formulas see. Formats stay with their addresses: adding or
deleting rows and columns doesn't move them (formulas don't shift either).

The note keeps the plain text, so agents and other editors can read and write sheets too. Word export shows the
worked-out values as a table. A sheet inside a quote or callout shows its values but can't be edited in the grid.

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
