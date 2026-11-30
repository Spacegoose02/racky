# Importing from OneNote

Racky imports straight from OneNote through Microsoft Graph. You sign in with your Microsoft
account, tick the notebooks or sections you want, and every page becomes a Racky note. Images and
attached files come along as attachments, to-do tags become task checkboxes, and tables become
markdown tables.

Importing again later updates pages that changed in OneNote (the earlier text stays in the note's
history) and skips pages that didn't change, so you can use it to keep a copy in step while you move over.

## One-time setup (admin)

Microsoft only lets apps read OneNote if they are registered. The registration is free and takes
about five minutes.

1. Open the Microsoft Entra admin center at <https://entra.microsoft.com> and sign in with your
   Microsoft account. A personal outlook.com or hotmail.com account works too.
2. Go to **Applications**, then **App registrations**, then **New registration**.
   - Name: `Racky`
   - Supported account types: **Accounts in any organizational directory and personal Microsoft accounts**
   - Redirect URI: leave empty
   - Click **Register**.
3. On the app's **Authentication** page, set **Allow public client flows** to **Yes** and save.
4. On **API permissions**, click **Add a permission**, then **Microsoft Graph**, then
   **Delegated permissions**. Tick `Notes.Read`, `User.Read` and `offline_access`, then add them.
5. Copy the **Application (client) ID** from the app's **Overview** page.
6. In Racky, go to **Settings**, then **Server settings**, paste the id and save. You can also set
   `RACKY_ONENOTE_CLIENT_ID` in the container instead.

No client secret is needed. Racky uses the device code sign-in, so there is no redirect URL to set
up and it works behind Nginx Proxy Manager and Tinyauth unchanged.

## Importing

1. **Settings**, then **Import from OneNote**, then **Sign in with Microsoft**.
2. Open the link it shows, enter the code and approve. The page updates by itself.
3. Tick notebooks or single sections. Choose where the pages go:
   - **A Racky notebook for each OneNote notebook** (the default) creates a notebook with the same
     name the first time and reuses it on later imports.
   - Or pick one of your existing notebooks.
4. Leave **Tag each page with its section name** on to keep the sections findable (for example
   `#travel`, or `#home-recipes` for a section inside a section group).
5. Click **Import**. Progress shows on the page. You can leave it and come back.

Microsoft limits how many pages can be read per minute, so large notebooks take a while. Racky
waits and retries when Microsoft asks it to slow down.

Each person signs in with their own Microsoft account and imports into their own notebooks.
**Disconnect** removes the stored Microsoft sign-in from Racky.

## What comes over

| OneNote | Racky |
|---|---|
| Page title | Note title (`# Title`) |
| Headings, bold, italic, strikethrough, links | Markdown |
| Bulleted and numbered lists, nested | Markdown lists |
| To-do tags | `- [ ]` / `- [x]` tasks |
| Tables | Markdown tables |
| Pictures | Image attachments, shown inline |
| Attached files (PDFs and so on) | File attachments, linked |
| Text in Consolas or Courier | `inline code` |
| Page creation date | Note creation date |

Ink drawings, page layout (where boxes sit on the page) and audio recordings don't come over.
Other OneNote tags (Important, Question and so on) are dropped.
