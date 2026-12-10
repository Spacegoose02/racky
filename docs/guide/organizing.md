# Organizing

## Daily notes

**Today** in the sidebar opens one page per day, named by its date. Use it as a journal or a
daily to-do list. The arrows at the top go to the day before and after, and `[[2026-12-07]]`
links to that day from any note. Choose which notebook daily pages go into, and what a new day
starts with, in **Settings > Daily notes**.

![Today's daily note](images/today.png)

## Templates

Tag a note `#template` and it becomes a template. **From template** at the top of a notebook (or
"template" in `Ctrl+K`) makes a new page from it. Placeholders such as `{{date}}`, `{{weekday}}`, `{{title}}` and `{{user}}`
are filled in when the page is made. Good for meeting notes, recipes or bug reports.

## Project boards, tables and calendars

Give pages **properties** in front matter at the top of the note:

```markdown
---
status: Building
priority: High
due: 2026-12-14
---
# My project
```

A notebook full of pages like that can be shown as a **board** (cards in columns by status), a
**table** (one row per page, sortable) or a **calendar** (pages on their date). Open a notebook,
click **+ View** above its notes and pick the kind. Views are saved as tabs, so you can have
several. Drag cards between columns to change their status; **+ Add** makes a new page in that
column. **Properties** sets each property's type and colours. The filter box takes words and
`key=value` (for example `status=Done`, or `-owner=@bob` to leave some out).

![A project board grouped by status](images/database-board.png)

## Spreadsheets

A note can hold a spreadsheet. Pick **Spreadsheet** from the `/` menu, or write a `sheet` block:

````markdown
```sheet
Item, Cost, Months, Per month
UPS, 189, 60, =ROUND(B2/C2, 2)
Domain, 12, 12, =B3/C3
Total, =SUM(B2:B3), , =SUM(D2:D3)
```
````

Click a cell to edit it; formulas start with `=` and work like Excel (`SUM`, `AVERAGE`, `IF`,
`ROUND`, `SUMIF`, `CONCAT` and about 30 more). Buttons add and remove rows and columns, and you can paste
cells straight from Excel or Google Sheets. **Sort ↑** and **Sort ↓** sort the rows by the selected
cell's column (the header row stays on top). **B**, *I*, **Align** and **Number format** (currency,
percent, decimals) style the selected cell, or its whole column when **Column** is ticked. In the file it stays plain text, so it exports and
syncs like any note.

![A spreadsheet in a note, with the sort and format buttons](images/spreadsheet.png)

More on sheets, callouts, columns and the `/` menu: [writing.md](../writing.md).

Next: [Sharing and doc sites](sharing-and-sites.md).
